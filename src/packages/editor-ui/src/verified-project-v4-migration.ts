import { canonical, type CanonicalObject } from '../../../packages/shared/src/json/canonical';
import {
  CROP_EDIT_SCHEMA_VERSION,
  CROP_IMAGE_EDIT_SEMANTICS_VERSION,
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  ORIENTATION_EDIT_SETTING_KEYS,
  REVISION_IDENTITY_VERSION,
  VERIFIED_PROJECT_SCHEMA_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  isCropEditSettings,
  isEditSettingValue,
  migrateEditSettingsV3ToV4,
  migrateVerifiedRepositoryV3ToV4,
  parseRevisionId,
  type EditSettingKey,
  type ScalarEditSettingKey,
  type VerifiedPendingImageMerge,
  type VerifiedRepositoryMigrationV3ToV4Result,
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
import {
  PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
  PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
  migrateVerifiedProjectV6,
} from './verified-project-v6-migration';

export const VERIFIED_PROJECT_V4_VERSION = 4 as const;
export const VERIFIED_PROJECT_V4_MIGRATION_REPORT_FORMAT =
  'imagevc-project-migration-report' as const;
export const VERIFIED_PROJECT_V4_MIGRATION_REPORT_VERSION = 1 as const;
export const VERIFIED_PROJECT_V4_MIGRATION_CONTRACT = 'imagevc-project-v4-to-v7' as const;
export const RESIZE_DEFAULTING_STATEMENT =
  'Every schema-3 snapshot, working tree, and pending merge receives the canonical disabled output resize.' as const;

export interface VerifiedProjectV4MigrationReport {
  format: typeof VERIFIED_PROJECT_V4_MIGRATION_REPORT_FORMAT;
  version: typeof VERIFIED_PROJECT_V4_MIGRATION_REPORT_VERSION;
  contract: typeof VERIFIED_PROJECT_V4_MIGRATION_CONTRACT;
  oldProjectVersion: typeof VERIFIED_PROJECT_V4_VERSION;
  newProjectVersion: typeof VERIFIED_PROJECT_SCHEMA_VERSION;
  oldEditSchemaVersion: typeof CROP_EDIT_SCHEMA_VERSION;
  newEditSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  oldRendererSemanticsVersion: typeof CROP_IMAGE_EDIT_SEMANTICS_VERSION;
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
  cropDisposition: 'preserved';
  cropDefaulting: string;
  resizeDefaulting: typeof RESIZE_DEFAULTING_STATEMENT;
  levelsDefaulting: typeof PROJECT_V6_LEVELS_DEFAULTING_STATEMENT;
  channelGainsDefaulting: typeof PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT;
  warnings: string[];
}

export interface VerifiedProjectV4MigrationResult {
  parsedProject: ParsedVerifiedImageProjectFile;
  verifiedProjectText: string;
  report: VerifiedProjectV4MigrationReport;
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
const PENDING_FIELDS = [
  'currentBranch',
  'incomingBranch',
  'expectedCurrentRevisionId',
  'expectedIncomingRevisionId',
  'expectedBaseRevisionId',
  'resolutions',
  'cropResolution',
] as const;
type VerifiedPendingImageMergeV4 = Omit<
  VerifiedPendingImageMerge,
  'levelsResolution' | 'channelGainsResolution'
>;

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
  if (missing.length || unexpected.length) {
    throw new Error(
      `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; ` +
        `unexpected: ${unexpected.join(', ') || 'none'}).`,
    );
  }
};
const canonicalSourceName = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Project-v4 sourceName must be a string.');
  const normalized = value.trim().normalize('NFC');
  if (!normalized || normalized !== value) {
    throw new Error('Project-v4 sourceName must be non-empty, trimmed, and NFC-normalized.');
  }
  return value;
};
const copyDecodedSource = (value: DecodedSource): DecodedSource => ({
  bytes: Uint8Array.from(value.bytes),
  mimeType: value.mimeType,
});

const migratePendingMerge = (
  value: unknown,
  migration: VerifiedRepositoryMigrationV3ToV4Result,
): VerifiedPendingImageMergeV4 | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Project-v4 pending merge must be an object.');
  assertFields(value, PENDING_FIELDS, [], 'Project-v4 pending merge');
  if (
    typeof value.currentBranch !== 'string' ||
    typeof value.incomingBranch !== 'string' ||
    typeof value.expectedCurrentRevisionId !== 'string' ||
    typeof value.expectedIncomingRevisionId !== 'string' ||
    typeof value.expectedBaseRevisionId !== 'string' ||
    !isRecord(value.resolutions)
  ) {
    throw new Error('Project-v4 pending merge fields are malformed.');
  }
  const mapRevision = (oldId: string): ReturnType<typeof parseRevisionId> => {
    const mapped = migration.revisionIdMap[parseRevisionId(oldId)];
    if (!mapped) throw new Error('Project-v4 pending merge references an unmapped revision.');
    return mapped;
  };
  const resolutions: VerifiedPendingImageMerge['resolutions'] = {};
  for (const [key, resolution] of Object.entries(value.resolutions)) {
    if (!isRecord(resolution)) throw new Error(`Project-v4 resolution for ${key} is malformed.`);
    assertFields(resolution, ['choice', 'value'], [], `Project-v4 resolution for ${key}`);
    if (
      !ORIENTATION_EDIT_SETTING_KEYS.includes(
        key as (typeof ORIENTATION_EDIT_SETTING_KEYS)[number],
      ) ||
      (resolution.choice !== 'current' &&
        resolution.choice !== 'incoming' &&
        resolution.choice !== 'custom') ||
      !isEditSettingValue(key as EditSettingKey, resolution.value)
    ) {
      throw new Error(`Project-v4 resolution for ${key} is unsupported.`);
    }
    resolutions[key as ScalarEditSettingKey] = {
      choice: resolution.choice,
      value: resolution.value,
    };
  }
  let cropResolution: VerifiedPendingImageMerge['cropResolution'] = null;
  if (value.cropResolution !== null) {
    if (!isRecord(value.cropResolution)) {
      throw new Error('Project-v4 crop resolution is malformed.');
    }
    assertFields(value.cropResolution, ['choice', 'value'], [], 'Project-v4 crop resolution');
    if (
      (value.cropResolution.choice !== 'current' &&
        value.cropResolution.choice !== 'incoming' &&
        value.cropResolution.choice !== 'custom') ||
      !isCropEditSettings(value.cropResolution.value)
    ) {
      throw new Error('Project-v4 crop resolution is unsupported.');
    }
    cropResolution = {
      choice: value.cropResolution.choice,
      value: { ...value.cropResolution.value },
    };
  }
  return {
    currentBranch: value.currentBranch,
    incomingBranch: value.incomingBranch,
    expectedCurrentRevisionId: mapRevision(value.expectedCurrentRevisionId),
    expectedIncomingRevisionId: mapRevision(value.expectedIncomingRevisionId),
    expectedBaseRevisionId: mapRevision(value.expectedBaseRevisionId),
    resolutions,
    cropResolution,
    resizeResolution: null,
  };
};

export const migrateVerifiedProjectV4 = async (
  text: string,
  dependencies: VerifiedProjectCodecDependencies = {},
): Promise<VerifiedProjectV4MigrationResult> => {
  if (typeof text !== 'string') throw new Error('Project-v4 migration input must be text.');
  if (
    text.length > MAX_VERIFIED_PROJECT_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_VERIFIED_PROJECT_BYTES
  ) {
    throw new Error('The project-v4 migration input exceeds the supported 64 MiB limit.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('The project-v4 migration input is not valid JSON.', { cause });
  }
  if (!isRecord(value)) throw new Error('The project-v4 wrapper must be an object.');
  assertFields(value, PROJECT_FIELDS, ['pendingMerge'], 'Project-v4');
  if (
    value.format !== VERIFIED_PROJECT_FORMAT ||
    value.version !== VERIFIED_PROJECT_V4_VERSION ||
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== CROP_EDIT_SCHEMA_VERSION ||
    value.rendererSemanticsVersion !== CROP_IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    throw new Error('Project-v4 migration input contract versions are unsupported.');
  }
  const sourceName = canonicalSourceName(value.sourceName);
  if (typeof value.sourceDataUrl !== 'string')
    throw new Error('Project-v4 sourceDataUrl must be a string.');
  const decodedSource = decodeSourceDataUrl(value.sourceDataUrl);
  preflightSourceDimensions(decodedSource);
  const sourceHash = await verifySourceHash(decodedSource.bytes, value.sourceHash);
  const imageInfo = await (dependencies.validateDimensions ?? validateImageSourceDimensions)(
    value.sourceDataUrl,
    copyDecodedSource(decodedSource),
  );
  const repositoryMigration = await migrateVerifiedRepositoryV3ToV4(value.repository, {
    ...(dependencies.digest ? { digest: dependencies.digest } : {}),
  });
  if (repositoryMigration.repository.sourceHash !== sourceHash) {
    throw new Error('Project-v4 repository source hash does not match its source envelope.');
  }
  const workingEdits = migrateEditSettingsV3ToV4(value.workingEdits);
  const pendingMerge = migratePendingMerge(value.pendingMerge, repositoryMigration);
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
    repository: repositoryMigration.repository,
    workingEdits,
    stashes: [],
    ...(pendingMerge ? { pendingMerge } : {}),
  } as unknown as CanonicalObject);
  const projectV7Migration = await migrateVerifiedProjectV6(projectV6Text, dependencies);
  const parsedProject: ParsedVerifiedImageProjectFile = projectV7Migration.parsedProject;
  const snapshotIdMap = Object.fromEntries(
    Object.entries(repositoryMigration.snapshotIdMap).map(([oldId, schema4Id]) => [
      oldId,
      projectV7Migration.snapshotIdMap[schema4Id]!,
    ]),
  );
  const revisionIdMap = Object.fromEntries(
    Object.entries(repositoryMigration.revisionIdMap).map(([oldId, schema4Id]) => [
      oldId,
      projectV7Migration.revisionIdMap[schema4Id]!,
    ]),
  );
  const preservedBranches = Object.fromEntries(
    Object.keys(repositoryMigration.repository.branches)
      .sort()
      .map((name) => [
        name,
        {
          oldHead: (value.repository as { branches: Record<string, string> }).branches[name]!,
          newHead:
            projectV7Migration.revisionIdMap[repositoryMigration.repository.branches[name]!]!,
        },
      ]),
  );
  const report: VerifiedProjectV4MigrationReport = {
    format: VERIFIED_PROJECT_V4_MIGRATION_REPORT_FORMAT,
    version: VERIFIED_PROJECT_V4_MIGRATION_REPORT_VERSION,
    contract: VERIFIED_PROJECT_V4_MIGRATION_CONTRACT,
    oldProjectVersion: VERIFIED_PROJECT_V4_VERSION,
    newProjectVersion: VERIFIED_PROJECT_SCHEMA_VERSION,
    oldEditSchemaVersion: CROP_EDIT_SCHEMA_VERSION,
    newEditSchemaVersion: EDIT_SCHEMA_VERSION,
    oldRendererSemanticsVersion: CROP_IMAGE_EDIT_SEMANTICS_VERSION,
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
    cropDisposition: 'preserved',
    cropDefaulting: 'Existing schema-3 source-coordinate crop settings are preserved exactly.',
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

export const verifiedProjectV4MigrationReportFilename = (sourceName: string): string =>
  verifiedProjectFilename(sourceName).replace(
    /\.imagevc\.v7\.json$/,
    '.imagevc.v4-to-v7.migration.json',
  );
