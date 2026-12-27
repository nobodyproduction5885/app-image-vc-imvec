import { canonical, type CanonicalObject } from '../../../packages/shared/src/json/canonical';
import {
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_PROJECT_SCHEMA_VERSION,
  VERIFIED_REPOSITORY_VERSION,
} from './verified-editor-model';
import {
  MAX_VERIFIED_PROJECT_BYTES,
  VERIFIED_PROJECT_FORMAT,
  verifiedProjectFilename,
  type ParsedVerifiedImageProjectFile,
  type VerifiedProjectCodecDependencies,
} from './verified-project-file';
import type { ImageInfo } from './image-canvas';
import type { SourceHash } from './source-integrity';
import {
  PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
  PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
  migrateVerifiedProjectV6,
} from './verified-project-v6-migration';

export const VERIFIED_PROJECT_V5_VERSION = 5 as const;
export const VERIFIED_PROJECT_V5_MIGRATION_REPORT_FORMAT =
  'imagevc-project-migration-report' as const;
export const VERIFIED_PROJECT_V5_MIGRATION_REPORT_VERSION = 1 as const;
export const VERIFIED_PROJECT_V5_MIGRATION_CONTRACT = 'imagevc-project-v5-to-v7' as const;
export const PROJECT_V5_STASH_DEFAULTING_STATEMENT =
  'Persistent stashes were unavailable in project v5 and are initialized to an empty collection.' as const;
export const PROJECT_V5_PENDING_PATCH_DEFAULTING_STATEMENT =
  'Pending patch review was unavailable in project v5 and is initialized as absent.' as const;

export interface VerifiedProjectV5MigrationReport {
  format: typeof VERIFIED_PROJECT_V5_MIGRATION_REPORT_FORMAT;
  version: typeof VERIFIED_PROJECT_V5_MIGRATION_REPORT_VERSION;
  contract: typeof VERIFIED_PROJECT_V5_MIGRATION_CONTRACT;
  oldProjectVersion: typeof VERIFIED_PROJECT_V5_VERSION;
  newProjectVersion: typeof VERIFIED_PROJECT_SCHEMA_VERSION;
  oldEditSchemaVersion: 4;
  newEditSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  oldRendererSemanticsVersion: 'imagevc-rgba-v4';
  newRendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: SourceHash;
  snapshotCount: number;
  revisionCount: number;
  oldSnapshotCount: number;
  newSnapshotCount: number;
  oldRevisionCount: number;
  newRevisionCount: number;
  branchCount: number;
  currentBranch: string;
  branches: Record<string, string>;
  snapshotIdMap: Record<string, string>;
  revisionIdMap: Record<string, string>;
  repositoryIdentityPreserved: false;
  pendingMergeDisposition: 'absent' | 'preserved';
  stashDefaulting: typeof PROJECT_V5_STASH_DEFAULTING_STATEMENT;
  pendingPatchDefaulting: typeof PROJECT_V5_PENDING_PATCH_DEFAULTING_STATEMENT;
  cropDefaulting: 'Existing source-coordinate crop settings are preserved exactly.';
  resizeDefaulting: 'Existing nearest-center resize settings are preserved exactly.';
  levelsDefaulting: typeof PROJECT_V6_LEVELS_DEFAULTING_STATEMENT;
  channelGainsDefaulting: typeof PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT;
  warnings: string[];
}

export interface VerifiedProjectV5MigrationResult {
  parsedProject: ParsedVerifiedImageProjectFile;
  verifiedProjectText: string;
  report: VerifiedProjectV5MigrationReport;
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
): void => {
  const allowed = new Set([...required, ...optional]);
  const missing = required.filter((field) => !hasOwn(value, field));
  const unexpected = Object.keys(value).filter((field) => !allowed.has(field));
  if (missing.length || unexpected.length) {
    throw new Error(
      `Project-v5 fields are invalid (missing: ${missing.join(', ') || 'none'}; ` +
        `unexpected: ${unexpected.join(', ') || 'none'}).`,
    );
  }
};

const canonicalSourceName = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Project-v5 sourceName must be a string.');
  const normalized = value.trim().normalize('NFC');
  if (!normalized || normalized !== value) {
    throw new Error('Project-v5 sourceName must be non-empty, trimmed, and NFC-normalized.');
  }
  return value;
};

export const migrateVerifiedProjectV5 = async (
  text: string,
  dependencies: VerifiedProjectCodecDependencies = {},
): Promise<VerifiedProjectV5MigrationResult> => {
  if (typeof text !== 'string') throw new Error('Project-v5 migration input must be text.');
  if (
    text.length > MAX_VERIFIED_PROJECT_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_VERIFIED_PROJECT_BYTES
  ) {
    throw new Error('The project-v5 migration input exceeds the supported 64 MiB limit.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('The project-v5 migration input is not valid JSON.', { cause });
  }
  if (!isRecord(value)) throw new Error('The project-v5 wrapper must be an object.');
  assertFields(value, PROJECT_FIELDS, ['pendingMerge']);
  if (
    value.format !== VERIFIED_PROJECT_FORMAT ||
    value.version !== VERIFIED_PROJECT_V5_VERSION ||
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== 4 ||
    value.rendererSemanticsVersion !== 'imagevc-rgba-v4'
  ) {
    throw new Error('Project-v5 migration input contract versions are unsupported.');
  }
  const sourceName = canonicalSourceName(value.sourceName);
  if (typeof value.sourceDataUrl !== 'string') {
    throw new Error('Project-v5 sourceDataUrl must be a string.');
  }

  const projectV6Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 6,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 4,
    rendererSemanticsVersion: 'imagevc-rgba-v4',
    sourceName,
    sourceDataUrl: value.sourceDataUrl,
    sourceHash: value.sourceHash,
    repository: value.repository,
    workingEdits: value.workingEdits,
    stashes: [],
    ...(value.pendingMerge !== undefined ? { pendingMerge: value.pendingMerge } : {}),
  } as CanonicalObject);
  const projectV7Migration = await migrateVerifiedProjectV6(projectV6Text, dependencies);
  const { parsedProject, verifiedProjectText } = projectV7Migration;
  const branches = Object.fromEntries(
    Object.entries(parsedProject.repository.branches)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, head]) => [name, head]),
  );
  const report: VerifiedProjectV5MigrationReport = {
    format: VERIFIED_PROJECT_V5_MIGRATION_REPORT_FORMAT,
    version: VERIFIED_PROJECT_V5_MIGRATION_REPORT_VERSION,
    contract: VERIFIED_PROJECT_V5_MIGRATION_CONTRACT,
    oldProjectVersion: VERIFIED_PROJECT_V5_VERSION,
    newProjectVersion: VERIFIED_PROJECT_SCHEMA_VERSION,
    oldEditSchemaVersion: 4,
    newEditSchemaVersion: EDIT_SCHEMA_VERSION,
    oldRendererSemanticsVersion: 'imagevc-rgba-v4',
    newRendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash: parsedProject.sourceHash,
    snapshotCount: Object.keys(parsedProject.repository.snapshots).length,
    revisionCount: Object.keys(parsedProject.repository.revisions).length,
    oldSnapshotCount: Object.keys(parsedProject.repository.snapshots).length,
    newSnapshotCount: Object.keys(parsedProject.repository.snapshots).length,
    oldRevisionCount: Object.keys(parsedProject.repository.revisions).length,
    newRevisionCount: Object.keys(parsedProject.repository.revisions).length,
    branchCount: Object.keys(branches).length,
    currentBranch: parsedProject.repository.currentBranch,
    branches,
    snapshotIdMap: { ...projectV7Migration.snapshotIdMap },
    revisionIdMap: { ...projectV7Migration.revisionIdMap },
    repositoryIdentityPreserved: false,
    pendingMergeDisposition: parsedProject.pendingMerge ? 'preserved' : 'absent',
    stashDefaulting: PROJECT_V5_STASH_DEFAULTING_STATEMENT,
    pendingPatchDefaulting: PROJECT_V5_PENDING_PATCH_DEFAULTING_STATEMENT,
    cropDefaulting: 'Existing source-coordinate crop settings are preserved exactly.',
    resizeDefaulting: 'Existing nearest-center resize settings are preserved exactly.',
    levelsDefaulting: PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
    channelGainsDefaulting: PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
    warnings: [],
  };
  return {
    parsedProject,
    verifiedProjectText,
    report,
    reportText: canonical(report as unknown as CanonicalObject),
    imageInfo: { ...parsedProject.imageInfo },
  };
};

export const verifiedProjectV5MigrationReportFilename = (sourceName: string): string =>
  verifiedProjectFilename(sourceName).replace(
    /\.imagevc\.v7\.json$/,
    '.imagevc.v5-to-v7.migration.json',
  );
