import { canonical, type CanonicalObject } from '../../../packages/shared/src/json/canonical';
import {
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  ORIENTATION_EDIT_SCHEMA_VERSION,
  ORIENTATION_EDIT_SETTING_KEYS,
  ORIENTATION_IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_PROJECT_SCHEMA_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  isEditSettingValue,
  migrateEditSettingsV2ToV3,
  migrateEditSettingsV3ToV4,
  migrateVerifiedRepositoryV2ToV3,
  migrateVerifiedRepositoryV3ToV4,
  parseRevisionId,
  type EditSettingKey,
  type ScalarEditSettingKey,
  type VerifiedPendingImageMerge,
} from './verified-editor-model';
import { validateImageSourceDimensions, type ImageInfo } from './image-canvas';
import {
  MAX_VERIFIED_PROJECT_BYTES,
  VERIFIED_PROJECT_FORMAT,
  verifiedProjectFilename,
  type ParsedVerifiedImageProjectFile,
  type VerifiedProjectCodecDependencies,
} from './verified-project-file';
import {
  decodeSourceDataUrl,
  preflightSourceDimensions,
  verifySourceHash,
  type DecodedSource,
  type SourceHash,
} from './source-integrity';
import { RESIZE_DEFAULTING_STATEMENT } from './verified-project-v4-migration';
import {
  PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
  PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
  migrateVerifiedProjectV6,
} from './verified-project-v6-migration';

export const VERIFIED_PROJECT_V3_VERSION = 3 as const;
export const VERIFIED_PROJECT_V3_MIGRATION_REPORT_FORMAT =
  'imagevc-project-migration-report' as const;
export const VERIFIED_PROJECT_V3_MIGRATION_REPORT_VERSION = 1 as const;
export const VERIFIED_PROJECT_V3_MIGRATION_CONTRACT = 'imagevc-project-v3-to-v7' as const;
export const CROP_DEFAULTING_STATEMENT =
  'Every schema-2 snapshot, working tree, and pending merge receives the canonical disabled source crop.' as const;

export interface VerifiedProjectV3MigrationReport {
  format: typeof VERIFIED_PROJECT_V3_MIGRATION_REPORT_FORMAT;
  version: typeof VERIFIED_PROJECT_V3_MIGRATION_REPORT_VERSION;
  contract: typeof VERIFIED_PROJECT_V3_MIGRATION_CONTRACT;
  oldProjectVersion: typeof VERIFIED_PROJECT_V3_VERSION;
  newProjectVersion: typeof VERIFIED_PROJECT_SCHEMA_VERSION;
  oldEditSchemaVersion: typeof ORIENTATION_EDIT_SCHEMA_VERSION;
  newEditSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  oldRendererSemanticsVersion: typeof ORIENTATION_IMAGE_EDIT_SEMANTICS_VERSION;
  newRendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: SourceHash;
  oldSnapshotCount: number;
  newSnapshotCount: number;
  oldRevisionCount: number;
  newRevisionCount: number;
  snapshotIdMap: Record<string, string>;
  revisionIdMap: Record<string, string>;
  preservedBranches: Record<string, { oldHead: string; newHead: string }>;
  pendingMergeDisposition: 'absent' | 'preserved';
  cropDefaulting: typeof CROP_DEFAULTING_STATEMENT;
  resizeDefaulting: typeof RESIZE_DEFAULTING_STATEMENT;
  levelsDefaulting: typeof PROJECT_V6_LEVELS_DEFAULTING_STATEMENT;
  channelGainsDefaulting: typeof PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT;
  warnings: string[];
}

export interface VerifiedProjectV3MigrationResult {
  parsedProject: ParsedVerifiedImageProjectFile;
  verifiedProjectText: string;
  report: VerifiedProjectV3MigrationReport;
  reportText: string;
  imageInfo: ImageInfo;
}

const PROJECT_FIELDS = [
  'format',
  'version',
  'repositoryVersion',
  'identityVersion',
  'editSchemaVersion',
  'rendererSemanticsVersion',
  'sourceName',
  'sourceDataUrl',
  'sourceHash',
  'repository',
  'workingEdits',
] as const;
const OPTIONAL_PROJECT_FIELDS = ['pendingMerge'] as const;
const PENDING_FIELDS = [
  'currentBranch',
  'incomingBranch',
  'expectedCurrentRevisionId',
  'expectedIncomingRevisionId',
  'expectedBaseRevisionId',
  'resolutions',
] as const;
const RESOLUTION_FIELDS = ['choice', 'value'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const assertFields = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void => {
  const allowed = new Set([...required, ...optional]);
  const missing = required.filter((field) => !hasOwn(value, field));
  const unexpected = Object.keys(value).filter((field) => !allowed.has(field));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; unexpected: ${unexpected.join(', ') || 'none'}).`,
    );
  }
};

const canonicalSourceName = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Project-v3 sourceName must be a string.');
  const normalized = value.trim().normalize('NFC');
  if (!normalized || normalized !== value) {
    throw new Error('Project-v3 sourceName must be non-empty, trimmed, and NFC-normalized.');
  }
  return value;
};

const utf8ByteLength = (value: string): number => new TextEncoder().encode(value).byteLength;

const copyDecodedSource = (value: DecodedSource): DecodedSource => ({
  bytes: Uint8Array.from(value.bytes),
  mimeType: value.mimeType,
});
type VerifiedPendingImageMergeV4 = Omit<
  VerifiedPendingImageMerge,
  'levelsResolution' | 'channelGainsResolution'
>;

const migratePendingMerge = (
  value: unknown,
  migration: { revisionIdMap: Record<string, ReturnType<typeof parseRevisionId>> },
): VerifiedPendingImageMergeV4 | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Project-v3 pending merge must be an object.');
  assertFields(value, PENDING_FIELDS, [], 'Project-v3 pending merge');
  if (
    typeof value.currentBranch !== 'string' ||
    typeof value.incomingBranch !== 'string' ||
    typeof value.expectedCurrentRevisionId !== 'string' ||
    typeof value.expectedIncomingRevisionId !== 'string' ||
    typeof value.expectedBaseRevisionId !== 'string' ||
    !isRecord(value.resolutions)
  ) {
    throw new Error('Project-v3 pending merge fields are malformed.');
  }
  const mapRevision = (oldId: string): ReturnType<typeof parseRevisionId> => {
    const mapped = migration.revisionIdMap[parseRevisionId(oldId)];
    if (!mapped) throw new Error('Project-v3 pending merge references an unmapped revision.');
    return mapped;
  };
  const resolutions: VerifiedPendingImageMerge['resolutions'] = {};
  for (const [key, rawResolution] of Object.entries(value.resolutions)) {
    if (!isRecord(rawResolution)) {
      throw new Error(`Project-v3 pending merge resolution for ${key} is malformed.`);
    }
    assertFields(rawResolution, RESOLUTION_FIELDS, [], `Project-v3 resolution for ${key}`);
    if (
      !ORIENTATION_EDIT_SETTING_KEYS.includes(
        key as (typeof ORIENTATION_EDIT_SETTING_KEYS)[number],
      ) ||
      (rawResolution.choice !== 'current' &&
        rawResolution.choice !== 'incoming' &&
        rawResolution.choice !== 'custom') ||
      !isEditSettingValue(key as EditSettingKey, rawResolution.value)
    ) {
      throw new Error(`Project-v3 pending merge resolution for ${key} is unsupported.`);
    }
    resolutions[key as ScalarEditSettingKey] = {
      choice: rawResolution.choice,
      value: rawResolution.value,
    };
  }
  return {
    currentBranch: value.currentBranch,
    incomingBranch: value.incomingBranch,
    expectedCurrentRevisionId: mapRevision(value.expectedCurrentRevisionId),
    expectedIncomingRevisionId: mapRevision(value.expectedIncomingRevisionId),
    expectedBaseRevisionId: mapRevision(value.expectedBaseRevisionId),
    resolutions,
    cropResolution: null,
    resizeResolution: null,
  };
};

export const migrateVerifiedProjectV3 = async (
  text: string,
  dependencies: VerifiedProjectCodecDependencies = {},
): Promise<VerifiedProjectV3MigrationResult> => {
  if (typeof text !== 'string') throw new Error('Project-v3 migration input must be text.');
  if (
    text.length > MAX_VERIFIED_PROJECT_BYTES ||
    utf8ByteLength(text) > MAX_VERIFIED_PROJECT_BYTES
  ) {
    throw new Error('The project-v3 migration input exceeds the supported 64 MiB limit.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('The project-v3 migration input is not valid JSON.', { cause });
  }
  if (!isRecord(value)) throw new Error('The project-v3 wrapper must be an object.');
  assertFields(value, PROJECT_FIELDS, OPTIONAL_PROJECT_FIELDS, 'Project-v3');
  if (
    value.format !== VERIFIED_PROJECT_FORMAT ||
    value.version !== VERIFIED_PROJECT_V3_VERSION ||
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== ORIENTATION_EDIT_SCHEMA_VERSION ||
    value.rendererSemanticsVersion !== ORIENTATION_IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    throw new Error('Project-v3 migration input contract versions are unsupported.');
  }
  const sourceName = canonicalSourceName(value.sourceName);
  if (typeof value.sourceDataUrl !== 'string') {
    throw new Error('Project-v3 sourceDataUrl must be a string.');
  }
  const decodedSource = decodeSourceDataUrl(value.sourceDataUrl);
  preflightSourceDimensions(decodedSource);
  const sourceHash = await verifySourceHash(decodedSource.bytes, value.sourceHash);
  const validateDimensions = dependencies.validateDimensions ?? validateImageSourceDimensions;
  const imageInfo = await validateDimensions(value.sourceDataUrl, copyDecodedSource(decodedSource));

  const repositoryMigration = await migrateVerifiedRepositoryV2ToV3(value.repository, {
    ...(dependencies.digest ? { digest: dependencies.digest } : {}),
  });
  const resizeMigration = await migrateVerifiedRepositoryV3ToV4(repositoryMigration.repository, {
    ...(dependencies.digest ? { digest: dependencies.digest } : {}),
  });
  if (resizeMigration.repository.sourceHash !== sourceHash) {
    throw new Error('Project-v3 repository source hash does not match its source envelope.');
  }
  const workingEdits = migrateEditSettingsV3ToV4(migrateEditSettingsV2ToV3(value.workingEdits));
  const composedMigration = {
    repository: resizeMigration.repository,
    snapshotIdMap: Object.fromEntries(
      Object.entries(repositoryMigration.snapshotIdMap).map(([oldId, cropId]) => [
        oldId,
        resizeMigration.snapshotIdMap[cropId]!,
      ]),
    ),
    revisionIdMap: Object.fromEntries(
      Object.entries(repositoryMigration.revisionIdMap).map(([oldId, cropId]) => [
        oldId,
        resizeMigration.revisionIdMap[cropId]!,
      ]),
    ),
  };
  const pendingMerge = migratePendingMerge(value.pendingMerge, composedMigration);
  const projectV6Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 6,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 4,
    rendererSemanticsVersion: 'imagevc-rgba-v4',
    sourceName,
    sourceDataUrl: value.sourceDataUrl,
    sourceHash,
    repository: resizeMigration.repository,
    workingEdits,
    stashes: [],
    ...(pendingMerge ? { pendingMerge } : {}),
  } as unknown as CanonicalObject);
  const projectV7Migration = await migrateVerifiedProjectV6(projectV6Text, dependencies);
  const parsedProject: ParsedVerifiedImageProjectFile = projectV7Migration.parsedProject;
  const snapshotIdMap = Object.fromEntries(
    Object.entries(composedMigration.snapshotIdMap).map(([oldId, schema4Id]) => [
      oldId,
      projectV7Migration.snapshotIdMap[schema4Id]!,
    ]),
  );
  const revisionIdMap = Object.fromEntries(
    Object.entries(composedMigration.revisionIdMap).map(([oldId, schema4Id]) => [
      oldId,
      projectV7Migration.revisionIdMap[schema4Id]!,
    ]),
  );
  const preservedBranches = Object.fromEntries(
    Object.keys(resizeMigration.repository.branches)
      .sort()
      .map((name) => {
        const oldHead = (value.repository as { branches: Record<string, string> }).branches[name]!;
        return [
          name,
          {
            oldHead,
            newHead: projectV7Migration.revisionIdMap[resizeMigration.repository.branches[name]!]!,
          },
        ];
      }),
  );
  const report: VerifiedProjectV3MigrationReport = {
    format: VERIFIED_PROJECT_V3_MIGRATION_REPORT_FORMAT,
    version: VERIFIED_PROJECT_V3_MIGRATION_REPORT_VERSION,
    contract: VERIFIED_PROJECT_V3_MIGRATION_CONTRACT,
    oldProjectVersion: VERIFIED_PROJECT_V3_VERSION,
    newProjectVersion: VERIFIED_PROJECT_SCHEMA_VERSION,
    oldEditSchemaVersion: ORIENTATION_EDIT_SCHEMA_VERSION,
    newEditSchemaVersion: EDIT_SCHEMA_VERSION,
    oldRendererSemanticsVersion: ORIENTATION_IMAGE_EDIT_SEMANTICS_VERSION,
    newRendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    oldSnapshotCount: Object.keys(repositoryMigration.snapshotIdMap).length,
    newSnapshotCount: Object.keys(parsedProject.repository.snapshots).length,
    oldRevisionCount: Object.keys(repositoryMigration.revisionIdMap).length,
    newRevisionCount: Object.keys(parsedProject.repository.revisions).length,
    snapshotIdMap,
    revisionIdMap,
    preservedBranches,
    pendingMergeDisposition: pendingMerge ? 'preserved' : 'absent',
    cropDefaulting: CROP_DEFAULTING_STATEMENT,
    resizeDefaulting: RESIZE_DEFAULTING_STATEMENT,
    levelsDefaulting: PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
    channelGainsDefaulting: PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
    warnings: [],
  };
  return {
    parsedProject,
    verifiedProjectText: projectV7Migration.verifiedProjectText,
    report,
    reportText: canonical(report as unknown as CanonicalObject),
    imageInfo: { ...imageInfo },
  };
};

export const verifiedProjectV3MigrationReportFilename = (sourceName: string): string =>
  verifiedProjectFilename(sourceName).replace(
    /\.imagevc\.v7\.json$/,
    '.imagevc.v3-to-v7.migration.json',
  );
