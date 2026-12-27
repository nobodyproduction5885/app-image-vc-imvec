import { canonical, type CanonicalObject } from '../../../packages/shared/src/json/canonical';
import {
  CROP_EDIT_SETTING_KEYS,
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  MAX_VERIFIED_IMAGE_STASHES,
  RESIZE_EDIT_SETTING_KEYS,
  REVISION_IDENTITY_VERSION,
  SCALAR_EDIT_SETTING_KEYS,
  VERIFIED_PROJECT_SCHEMA_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  canonicalVerifiedImageStashName,
  computeVerifiedImageStashId,
  isCropEditSettings,
  isEditSettingValue,
  isResizeEditSettings,
  migrateEditSettingsV4ToV5,
  migrateVerifiedRepositoryV4ToV5,
  parseEditSettingsV4,
  parseRevisionId,
  parseSnapshotId,
  parseVerifiedImageStashId,
  verifyVerifiedImageRepositoryStateV4,
  type EditSettingsV4,
  type ImageVcEditPatchId,
  type ImageVcEditPatchOrigin,
  type PendingImagePatchReview,
  type RevisionId,
  type ScalarEditSettingKey,
  type SnapshotId,
  type VerifiedImageRepositoryStateV4,
  type VerifiedImageStash,
  type VerifiedImageStashId,
  type VerifiedPendingImageMerge,
  type VerifiedRepositoryMigrationV4ToV5Result,
} from './verified-editor-model';
import {
  migrateImageVcEditPatchV4ToV5,
  verifyImageVcEditPatchV4,
  type ImageVcEditPatchMigrationV4ToV5Result,
} from '../../../packages/engine/src/editPatchMigrationV4ToV5';
import { parseVerifiedBranchName } from '../../../packages/engine/src/verifiedImageVersioning';
import type { ImageInfo } from './image-canvas';
import {
  MAX_VERIFIED_PROJECT_BYTES,
  VERIFIED_PROJECT_FORMAT,
  createVerifiedProjectFile,
  parseVerifiedProjectFile,
  serializeVerifiedProjectFile,
  verifiedProjectFilename,
  type ParsedVerifiedImageProjectFile,
  type VerifiedProjectCodecDependencies,
} from './verified-project-file';
import { assertSourceHash, type SourceHash } from './source-integrity';

export const VERIFIED_PROJECT_V6_VERSION = 6 as const;
export const VERIFIED_PROJECT_V6_MIGRATION_REPORT_FORMAT =
  'imagevc-project-migration-report' as const;
export const VERIFIED_PROJECT_V6_MIGRATION_REPORT_VERSION = 1 as const;
export const VERIFIED_PROJECT_V6_MIGRATION_CONTRACT = 'imagevc-project-v6-to-v7' as const;
export const PROJECT_V6_LEVELS_DEFAULTING_STATEMENT =
  'Every schema-4 edit collection receives canonical disabled levels (0, 0, 255, 0, 255).' as const;
export const PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT =
  'Every schema-4 edit collection receives canonical disabled RGB channel gains (0, 100, 100, 100).' as const;
export const PROJECT_V6_CROP_PRESERVATION_STATEMENT =
  'Every schema-4 crop tuple is preserved exactly.' as const;
export const PROJECT_V6_RESIZE_PRESERVATION_STATEMENT =
  'Every schema-4 resize tuple is preserved exactly.' as const;
export const PROJECT_V6_STASH_IDENTITY_STATEMENT =
  'Stash identity version 1 is retained and each ID is recomputed from the migrated references and complete schema-5 edit settings.' as const;

export type ProjectV6PendingPatchOriginDisposition =
  | 'absent'
  | 'none'
  | 'remapped-local'
  | 'preserved-external';

export interface VerifiedProjectV6MigrationReport {
  format: typeof VERIFIED_PROJECT_V6_MIGRATION_REPORT_FORMAT;
  version: typeof VERIFIED_PROJECT_V6_MIGRATION_REPORT_VERSION;
  contract: typeof VERIFIED_PROJECT_V6_MIGRATION_CONTRACT;
  oldProjectVersion: typeof VERIFIED_PROJECT_V6_VERSION;
  newProjectVersion: typeof VERIFIED_PROJECT_SCHEMA_VERSION;
  oldEditSchemaVersion: 4;
  newEditSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  oldRendererSemanticsVersion: 'imagevc-rgba-v4';
  newRendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: SourceHash;
  oldSnapshotCount: number;
  newSnapshotCount: number;
  oldRevisionCount: number;
  newRevisionCount: number;
  oldStashCount: number;
  newStashCount: number;
  snapshotIdMap: Record<string, SnapshotId>;
  revisionIdMap: Record<string, RevisionId>;
  stashIdMap: Record<string, VerifiedImageStashId>;
  patchIdMap: Record<string, ImageVcEditPatchId>;
  invertedPatchIdMap: Record<string, ImageVcEditPatchId>;
  preservedBranches: Record<string, { oldHead: RevisionId; newHead: RevisionId }>;
  currentBranch: string;
  pendingMergeDisposition: 'absent' | 'preserved';
  pendingPatchDisposition: 'absent' | 'preserved';
  pendingPatchOriginDisposition: ProjectV6PendingPatchOriginDisposition;
  stashIdentityVersionPreserved: true;
  stashIdentity: typeof PROJECT_V6_STASH_IDENTITY_STATEMENT;
  cropDefaulting: typeof PROJECT_V6_CROP_PRESERVATION_STATEMENT;
  resizeDefaulting: typeof PROJECT_V6_RESIZE_PRESERVATION_STATEMENT;
  levelsDefaulting: typeof PROJECT_V6_LEVELS_DEFAULTING_STATEMENT;
  channelGainsDefaulting: typeof PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT;
  warnings: string[];
}

export interface VerifiedProjectV6MigrationResult {
  parsedProject: ParsedVerifiedImageProjectFile;
  verifiedProjectText: string;
  verifiedProjectBytes: Uint8Array;
  report: VerifiedProjectV6MigrationReport;
  reportText: string;
  reportBytes: Uint8Array;
  imageInfo: ImageInfo;
  snapshotIdMap: Record<string, SnapshotId>;
  revisionIdMap: Record<string, RevisionId>;
  stashIdMap: Record<string, VerifiedImageStashId>;
  patchIdMap: Record<string, ImageVcEditPatchId>;
  invertedPatchIdMap: Record<string, ImageVcEditPatchId>;
  pendingPatchOriginDisposition: ProjectV6PendingPatchOriginDisposition;
  verifiedProjectFilename: string;
  projectFilename: string;
  reportFilename: string;
}

interface VerifiedImageStashV4 {
  stashId: VerifiedImageStashId;
  name: string;
  createdAt: string;
  sourceHash: SourceHash;
  baseBranch: string;
  baseRevisionId: RevisionId;
  baseSnapshotId: SnapshotId;
  baseEdits: EditSettingsV4;
  targetEdits: EditSettingsV4;
}

interface StashMigrationResult {
  stashes: VerifiedImageStash[];
  stashIdMap: Record<string, VerifiedImageStashId>;
}

interface PendingPatchMigrationResult {
  pendingPatch?: PendingImagePatchReview;
  patchIdMap: Record<string, ImageVcEditPatchId>;
  invertedPatchIdMap: Record<string, ImageVcEditPatchId>;
  originDisposition: ProjectV6PendingPatchOriginDisposition;
}

const PROJECT_REQUIRED_FIELDS = [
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
  'stashes',
] as const;
const PROJECT_OPTIONAL_FIELDS = ['pendingMerge', 'pendingPatch'] as const;
const STASH_FIELDS = [
  'stashId',
  'name',
  'createdAt',
  'sourceHash',
  'baseBranch',
  'baseRevisionId',
  'baseSnapshotId',
  'baseEdits',
  'targetEdits',
] as const;
const PENDING_MERGE_FIELDS = [
  'currentBranch',
  'incomingBranch',
  'expectedCurrentRevisionId',
  'expectedIncomingRevisionId',
  'expectedBaseRevisionId',
  'resolutions',
  'cropResolution',
  'resizeResolution',
] as const;
const PENDING_PATCH_FIELDS = [
  'patch',
  'expectedCurrentBranch',
  'expectedCurrentRevisionId',
  'capturedWorkingEdits',
  'scalarResolutions',
  'cropResolution',
  'resizeResolution',
] as const;
const RESOLUTION_FIELDS = ['choice', 'value'] as const;
const CANONICAL_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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
  if (missing.length === 0 && unexpected.length === 0) return;
  throw new Error(
    `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; ` +
      `unexpected: ${unexpected.join(', ') || 'none'}).`,
  );
};

const assertExactFields = (
  value: Record<string, unknown>,
  fields: readonly string[],
  label: string,
): void => assertFields(value, fields, [], label);

const canonicalSourceName = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Project-v6 sourceName must be a string.');
  const normalized = value.trim().normalize('NFC');
  if (!normalized || normalized !== value) {
    throw new Error('Project-v6 sourceName must be non-empty, trimmed, and NFC-normalized.');
  }
  return value;
};

const canonicalTimestamp = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !CANONICAL_TIMESTAMP_PATTERN.test(value)) {
    throw new Error(`${label} must use canonical UTC format YYYY-MM-DDTHH:mm:ss.sssZ.`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error(`${label} must be a valid canonical UTC timestamp.`);
  }
  return value;
};

const sortedRecord = <TValue>(value: Readonly<Record<string, TValue>>): Record<string, TValue> =>
  Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right)),
  ) as Record<string, TValue>;

const requireMappedRevision = (
  value: unknown,
  revisionIdMap: Readonly<Record<string, RevisionId>>,
  label: string,
): RevisionId => {
  const oldId = parseRevisionId(value);
  if (!hasOwn(revisionIdMap, oldId)) {
    throw new Error(`${label} is absent from the revision migration map: ${oldId}.`);
  }
  return parseRevisionId(revisionIdMap[oldId]);
};

const requireMappedSnapshot = (
  value: unknown,
  snapshotIdMap: Readonly<Record<string, SnapshotId>>,
  label: string,
): SnapshotId => {
  const oldId = parseSnapshotId(value);
  if (!hasOwn(snapshotIdMap, oldId)) {
    throw new Error(`${label} is absent from the snapshot migration map: ${oldId}.`);
  }
  return parseSnapshotId(snapshotIdMap[oldId]);
};

const editSettingsV4Equal = (left: EditSettingsV4, right: EditSettingsV4): boolean =>
  Object.keys(left).length === Object.keys(right).length &&
  Object.entries(left).every(([key, value]) => right[key as keyof EditSettingsV4] === value);

export const classifyProjectV6PatchOriginProvenance = (
  origin: ImageVcEditPatchOrigin,
  legacyRepository: VerifiedImageRepositoryStateV4,
  migration: VerifiedRepositoryMigrationV4ToV5Result,
): Exclude<ProjectV6PendingPatchOriginDisposition, 'absent'> => {
  const revisionId = origin.revisionId;
  const parentRevisionId = origin.parentRevisionId;
  const snapshotId = origin.snapshotId;
  const linkedIds = [revisionId, parentRevisionId, snapshotId].filter(
    (id): id is RevisionId | SnapshotId => id !== null,
  );
  if (linkedIds.length === 0) return 'none';

  const revisionIsLocal = revisionId !== null && hasOwn(legacyRepository.revisions, revisionId);
  const parentIsLocal =
    parentRevisionId !== null && hasOwn(legacyRepository.revisions, parentRevisionId);
  const snapshotIsLocal = snapshotId !== null && hasOwn(legacyRepository.snapshots, snapshotId);
  if (!revisionIsLocal && !parentIsLocal && !snapshotIsLocal) return 'preserved-external';

  if (
    revisionId === null ||
    snapshotId === null ||
    !revisionIsLocal ||
    !snapshotIsLocal ||
    (parentRevisionId !== null && !parentIsLocal)
  ) {
    throw new Error(
      'Project-v6 pending patch origin mixes local repository provenance with external identifiers.',
    );
  }

  const legacyRevision = legacyRepository.revisions[revisionId]!;
  if (legacyRevision.snapshotId !== snapshotId) {
    throw new Error(
      'Project-v6 pending patch origin revision does not reference its declared snapshot.',
    );
  }
  if (parentRevisionId !== null && legacyRevision.parentId !== parentRevisionId) {
    throw new Error(
      'Project-v6 pending patch origin parent does not match the revision primary parent.',
    );
  }
  if (origin.kind === 'stash' && parentRevisionId !== null) {
    throw new Error('Project-v6 stash patch origin must not carry a parent revision.');
  }

  const migratedRevisionId = requireMappedRevision(
    revisionId,
    migration.revisionIdMap,
    'Project-v6 pending patch local origin revision',
  );
  const migratedSnapshotId = requireMappedSnapshot(
    snapshotId,
    migration.snapshotIdMap,
    'Project-v6 pending patch local origin snapshot',
  );
  const migratedRevision = migration.repository.revisions[migratedRevisionId];
  if (!migratedRevision || migratedRevision.snapshotId !== migratedSnapshotId) {
    throw new Error(
      'Project-v6 pending patch local origin maps are incoherent with the migrated repository.',
    );
  }
  if (parentRevisionId !== null) {
    const migratedParentId = requireMappedRevision(
      parentRevisionId,
      migration.revisionIdMap,
      'Project-v6 pending patch local origin parent',
    );
    if (migratedRevision.parentId !== migratedParentId) {
      throw new Error(
        'Project-v6 pending patch local origin parent map is incoherent with the migrated repository.',
      );
    }
  }
  return 'remapped-local';
};

const computeVerifiedImageStashIdV4 = async (
  value: Omit<VerifiedImageStashV4, 'stashId' | 'name'>,
  digest: VerifiedProjectCodecDependencies['digest'],
): Promise<VerifiedImageStashId> =>
  computeVerifiedImageStashId(
    value as unknown as Omit<VerifiedImageStash, 'stashId' | 'name'>,
    digest,
  );

const parseVerifiedImageStashV4 = async (
  value: unknown,
  repository: VerifiedImageRepositoryStateV4,
  sourceHash: SourceHash,
  dependencies: VerifiedProjectCodecDependencies,
): Promise<VerifiedImageStashV4> => {
  if (!isRecord(value)) throw new Error('Project-v6 stash must be an object.');
  assertExactFields(value, STASH_FIELDS, 'Project-v6 stash');
  const stash: VerifiedImageStashV4 = {
    stashId: parseVerifiedImageStashId(value.stashId),
    name: canonicalVerifiedImageStashName(value.name),
    createdAt: canonicalTimestamp(value.createdAt, 'Project-v6 stash timestamp'),
    sourceHash: assertSourceHash(value.sourceHash),
    baseBranch: parseVerifiedBranchName(value.baseBranch),
    baseRevisionId: parseRevisionId(value.baseRevisionId),
    baseSnapshotId: parseSnapshotId(value.baseSnapshotId),
    baseEdits: parseEditSettingsV4(value.baseEdits),
    targetEdits: parseEditSettingsV4(value.targetEdits),
  };
  if (stash.sourceHash !== sourceHash || stash.sourceHash !== repository.sourceHash) {
    throw new Error('Project-v6 stash source hash does not match the project repository.');
  }
  const revision = repository.revisions[stash.baseRevisionId];
  if (!revision) {
    throw new Error(`Project-v6 stash base revision is missing: ${stash.baseRevisionId}.`);
  }
  if (revision.snapshotId !== stash.baseSnapshotId) {
    throw new Error('Project-v6 stash base revision does not reference its base snapshot.');
  }
  const snapshot = repository.snapshots[stash.baseSnapshotId];
  if (!snapshot) {
    throw new Error(`Project-v6 stash base snapshot is missing: ${stash.baseSnapshotId}.`);
  }
  if (!editSettingsV4Equal(snapshot.edits, stash.baseEdits)) {
    throw new Error('Project-v6 stash base edits do not match its repository snapshot.');
  }
  const computed = await computeVerifiedImageStashIdV4(
    {
      createdAt: stash.createdAt,
      sourceHash: stash.sourceHash,
      baseBranch: stash.baseBranch,
      baseRevisionId: stash.baseRevisionId,
      baseSnapshotId: stash.baseSnapshotId,
      baseEdits: stash.baseEdits,
      targetEdits: stash.targetEdits,
    },
    dependencies.digest,
  );
  if (computed !== stash.stashId) {
    throw new Error(
      `Project-v6 stash identity mismatch: expected ${stash.stashId}, recomputed ${computed}.`,
    );
  }
  return stash;
};

const migrateStashes = async (
  value: unknown,
  legacyRepository: VerifiedImageRepositoryStateV4,
  repositoryMigration: VerifiedRepositoryMigrationV4ToV5Result,
  sourceHash: SourceHash,
  dependencies: VerifiedProjectCodecDependencies,
): Promise<StashMigrationResult> => {
  if (!Array.isArray(value)) throw new Error('Project-v6 stashes must be an array.');
  if (value.length > MAX_VERIFIED_IMAGE_STASHES) {
    throw new Error(`Project-v6 exceeds the ${MAX_VERIFIED_IMAGE_STASHES.toString()}-stash limit.`);
  }
  const stashes: VerifiedImageStash[] = [];
  const stashIdMap: Record<string, VerifiedImageStashId> = {};
  const oldIds = new Set<VerifiedImageStashId>();
  const newIds = new Set<VerifiedImageStashId>();
  for (const entry of value) {
    const oldStash = await parseVerifiedImageStashV4(
      entry,
      legacyRepository,
      sourceHash,
      dependencies,
    );
    if (oldIds.has(oldStash.stashId)) {
      throw new Error(`Project-v6 contains duplicate stash ID: ${oldStash.stashId}.`);
    }
    oldIds.add(oldStash.stashId);
    const identity: Omit<VerifiedImageStash, 'stashId' | 'name'> = {
      createdAt: oldStash.createdAt,
      sourceHash: oldStash.sourceHash,
      baseBranch: oldStash.baseBranch,
      baseRevisionId: requireMappedRevision(
        oldStash.baseRevisionId,
        repositoryMigration.revisionIdMap,
        'Project-v6 stash base revision',
      ),
      baseSnapshotId: requireMappedSnapshot(
        oldStash.baseSnapshotId,
        repositoryMigration.snapshotIdMap,
        'Project-v6 stash base snapshot',
      ),
      baseEdits: migrateEditSettingsV4ToV5(oldStash.baseEdits),
      targetEdits: migrateEditSettingsV4ToV5(oldStash.targetEdits),
    };
    const stashId = await computeVerifiedImageStashId(identity, dependencies.digest);
    if (newIds.has(stashId)) {
      throw new Error(`Project-v6 stashes migrate to duplicate current stash ID: ${stashId}.`);
    }
    newIds.add(stashId);
    stashIdMap[oldStash.stashId] = stashId;
    stashes.push({ stashId, name: oldStash.name, ...identity });
  }
  return { stashes, stashIdMap: sortedRecord(stashIdMap) };
};

const copyMergeScalarResolutions = (value: unknown): VerifiedPendingImageMerge['resolutions'] => {
  if (!isRecord(value)) throw new Error('Project-v6 pending merge resolutions must be an object.');
  const resolutions: VerifiedPendingImageMerge['resolutions'] = {};
  for (const [rawKey, rawResolution] of Object.entries(value)) {
    if (!SCALAR_EDIT_SETTING_KEYS.includes(rawKey as (typeof SCALAR_EDIT_SETTING_KEYS)[number])) {
      throw new Error(`Project-v6 pending merge resolution key is unsupported: ${rawKey}.`);
    }
    const key = rawKey as ScalarEditSettingKey;
    if (!isRecord(rawResolution)) {
      throw new Error(`Project-v6 pending merge resolution for ${rawKey} must be an object.`);
    }
    assertExactFields(
      rawResolution,
      RESOLUTION_FIELDS,
      `Project-v6 pending merge resolution for ${rawKey}`,
    );
    if (
      (rawResolution.choice !== 'current' &&
        rawResolution.choice !== 'incoming' &&
        rawResolution.choice !== 'custom') ||
      !isEditSettingValue(key, rawResolution.value)
    ) {
      throw new Error(`Project-v6 pending merge resolution for ${rawKey} is invalid.`);
    }
    resolutions[key] = {
      choice: rawResolution.choice,
      value: rawResolution.value,
    };
  }
  return resolutions;
};

const copyMergeCropResolution = (value: unknown): VerifiedPendingImageMerge['cropResolution'] => {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error('Project-v6 pending merge crop resolution is malformed.');
  assertExactFields(value, RESOLUTION_FIELDS, 'Project-v6 pending merge crop resolution');
  if (
    (value.choice !== 'current' && value.choice !== 'incoming' && value.choice !== 'custom') ||
    !isRecord(value.value)
  ) {
    throw new Error('Project-v6 pending merge crop resolution is invalid.');
  }
  assertExactFields(
    value.value,
    CROP_EDIT_SETTING_KEYS,
    'Project-v6 pending merge crop resolution value',
  );
  if (!isCropEditSettings(value.value)) {
    throw new Error('Project-v6 pending merge crop resolution is invalid.');
  }
  return { choice: value.choice, value: { ...value.value } };
};

const copyMergeResizeResolution = (
  value: unknown,
): VerifiedPendingImageMerge['resizeResolution'] => {
  if (value === null) return null;
  if (!isRecord(value)) {
    throw new Error('Project-v6 pending merge resize resolution is malformed.');
  }
  assertExactFields(value, RESOLUTION_FIELDS, 'Project-v6 pending merge resize resolution');
  if (
    (value.choice !== 'current' && value.choice !== 'incoming' && value.choice !== 'custom') ||
    !isRecord(value.value)
  ) {
    throw new Error('Project-v6 pending merge resize resolution is invalid.');
  }
  assertExactFields(
    value.value,
    RESIZE_EDIT_SETTING_KEYS,
    'Project-v6 pending merge resize resolution value',
  );
  if (!isResizeEditSettings(value.value)) {
    throw new Error('Project-v6 pending merge resize resolution is invalid.');
  }
  return { choice: value.choice, value: { ...value.value } };
};

const migratePendingMerge = (
  value: unknown,
  migration: VerifiedRepositoryMigrationV4ToV5Result,
): VerifiedPendingImageMerge | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Project-v6 pending merge must be an object.');
  assertExactFields(value, PENDING_MERGE_FIELDS, 'Project-v6 pending merge');
  return {
    currentBranch: parseVerifiedBranchName(value.currentBranch),
    incomingBranch: parseVerifiedBranchName(value.incomingBranch),
    expectedCurrentRevisionId: requireMappedRevision(
      value.expectedCurrentRevisionId,
      migration.revisionIdMap,
      'Project-v6 pending merge current revision',
    ),
    expectedIncomingRevisionId: requireMappedRevision(
      value.expectedIncomingRevisionId,
      migration.revisionIdMap,
      'Project-v6 pending merge incoming revision',
    ),
    expectedBaseRevisionId: requireMappedRevision(
      value.expectedBaseRevisionId,
      migration.revisionIdMap,
      'Project-v6 pending merge base revision',
    ),
    resolutions: copyMergeScalarResolutions(value.resolutions),
    cropResolution: copyMergeCropResolution(value.cropResolution),
    resizeResolution: copyMergeResizeResolution(value.resizeResolution),
    levelsResolution: null,
    channelGainsResolution: null,
  };
};

const copyPatchScalarResolutions = (
  value: unknown,
): PendingImagePatchReview['scalarResolutions'] => {
  if (!isRecord(value)) throw new Error('Project-v6 pending patch resolutions must be an object.');
  const resolutions: PendingImagePatchReview['scalarResolutions'] = {};
  for (const [rawKey, rawResolution] of Object.entries(value)) {
    if (!SCALAR_EDIT_SETTING_KEYS.includes(rawKey as (typeof SCALAR_EDIT_SETTING_KEYS)[number])) {
      throw new Error(`Project-v6 pending patch resolution key is unsupported: ${rawKey}.`);
    }
    const key = rawKey as ScalarEditSettingKey;
    if (!isRecord(rawResolution)) {
      throw new Error(`Project-v6 pending patch resolution for ${rawKey} must be an object.`);
    }
    assertExactFields(
      rawResolution,
      RESOLUTION_FIELDS,
      `Project-v6 pending patch resolution for ${rawKey}`,
    );
    if (
      (rawResolution.choice !== 'current' &&
        rawResolution.choice !== 'target' &&
        rawResolution.choice !== 'custom') ||
      !isEditSettingValue(key, rawResolution.value)
    ) {
      throw new Error(`Project-v6 pending patch resolution for ${rawKey} is invalid.`);
    }
    resolutions[key] = {
      choice: rawResolution.choice,
      value: rawResolution.value,
    };
  }
  return resolutions;
};

const copyPatchCropResolution = (value: unknown): PendingImagePatchReview['cropResolution'] => {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error('Project-v6 pending patch crop resolution is malformed.');
  assertExactFields(value, RESOLUTION_FIELDS, 'Project-v6 pending patch crop resolution');
  if (
    (value.choice !== 'current' && value.choice !== 'target' && value.choice !== 'custom') ||
    !isRecord(value.value)
  ) {
    throw new Error('Project-v6 pending patch crop resolution is invalid.');
  }
  assertExactFields(
    value.value,
    CROP_EDIT_SETTING_KEYS,
    'Project-v6 pending patch crop resolution value',
  );
  if (!isCropEditSettings(value.value)) {
    throw new Error('Project-v6 pending patch crop resolution is invalid.');
  }
  return { choice: value.choice, value: { ...value.value } };
};

const copyPatchResizeResolution = (value: unknown): PendingImagePatchReview['resizeResolution'] => {
  if (value === null) return null;
  if (!isRecord(value)) {
    throw new Error('Project-v6 pending patch resize resolution is malformed.');
  }
  assertExactFields(value, RESOLUTION_FIELDS, 'Project-v6 pending patch resize resolution');
  if (
    (value.choice !== 'current' && value.choice !== 'target' && value.choice !== 'custom') ||
    !isRecord(value.value)
  ) {
    throw new Error('Project-v6 pending patch resize resolution is invalid.');
  }
  assertExactFields(
    value.value,
    RESIZE_EDIT_SETTING_KEYS,
    'Project-v6 pending patch resize resolution value',
  );
  if (!isResizeEditSettings(value.value)) {
    throw new Error('Project-v6 pending patch resize resolution is invalid.');
  }
  return { choice: value.choice, value: { ...value.value } };
};

const emptyPendingPatchMigration = (): PendingPatchMigrationResult => ({
  patchIdMap: {},
  invertedPatchIdMap: {},
  originDisposition: 'absent',
});

const migratePendingPatch = async (
  value: unknown,
  legacyRepository: VerifiedImageRepositoryStateV4,
  migration: VerifiedRepositoryMigrationV4ToV5Result,
  sourceHash: SourceHash,
  dependencies: VerifiedProjectCodecDependencies,
): Promise<PendingPatchMigrationResult> => {
  if (value === undefined) return emptyPendingPatchMigration();
  if (!isRecord(value)) throw new Error('Project-v6 pending patch review must be an object.');
  assertExactFields(value, PENDING_PATCH_FIELDS, 'Project-v6 pending patch review');
  const legacyPatch = await verifyImageVcEditPatchV4(
    value.patch,
    dependencies.digest ? { digest: dependencies.digest } : {},
  );
  if (legacyPatch.sourceHash !== sourceHash) {
    throw new Error('Project-v6 pending patch source hash does not match the project repository.');
  }
  const originDisposition = classifyProjectV6PatchOriginProvenance(
    legacyPatch.origin,
    legacyRepository,
    migration,
  );
  const patchMigration: ImageVcEditPatchMigrationV4ToV5Result = await migrateImageVcEditPatchV4ToV5(
    legacyPatch,
    {
      ...(dependencies.digest ? { digest: dependencies.digest } : {}),
      ...(originDisposition === 'remapped-local'
        ? {
            originProvenancePolicy: 'remap-strict' as const,
            revisionIdMap: migration.revisionIdMap,
            snapshotIdMap: migration.snapshotIdMap,
          }
        : { originProvenancePolicy: 'preserve' as const }),
    },
  );
  const pendingPatch: PendingImagePatchReview = {
    patch: patchMigration.patch,
    expectedCurrentBranch: parseVerifiedBranchName(value.expectedCurrentBranch),
    expectedCurrentRevisionId: requireMappedRevision(
      value.expectedCurrentRevisionId,
      migration.revisionIdMap,
      'Project-v6 pending patch expected revision',
    ),
    capturedWorkingEdits: migrateEditSettingsV4ToV5(value.capturedWorkingEdits),
    scalarResolutions: copyPatchScalarResolutions(value.scalarResolutions),
    cropResolution: copyPatchCropResolution(value.cropResolution),
    resizeResolution: copyPatchResizeResolution(value.resizeResolution),
    levelsResolution: null,
    channelGainsResolution: null,
  };
  return {
    pendingPatch,
    patchIdMap: sortedRecord(patchMigration.patchIdMap),
    invertedPatchIdMap: sortedRecord(patchMigration.invertedPatchIdMap),
    originDisposition,
  };
};

export const migrateVerifiedProjectV6 = async (
  text: string,
  dependencies: VerifiedProjectCodecDependencies = {},
): Promise<VerifiedProjectV6MigrationResult> => {
  if (typeof text !== 'string') throw new Error('Project-v6 migration input must be text.');
  if (
    text.length > MAX_VERIFIED_PROJECT_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_VERIFIED_PROJECT_BYTES
  ) {
    throw new Error('The project-v6 migration input exceeds the supported 64 MiB limit.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('The project-v6 migration input is not valid JSON.', { cause });
  }
  if (!isRecord(value)) throw new Error('The project-v6 wrapper must be an object.');
  assertFields(value, PROJECT_REQUIRED_FIELDS, PROJECT_OPTIONAL_FIELDS, 'Project-v6');
  if (
    value.format !== VERIFIED_PROJECT_FORMAT ||
    value.version !== VERIFIED_PROJECT_V6_VERSION ||
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== 4 ||
    value.rendererSemanticsVersion !== 'imagevc-rgba-v4'
  ) {
    throw new Error('Project-v6 migration input contract versions are unsupported.');
  }
  if (value.pendingMerge !== undefined && value.pendingPatch !== undefined) {
    throw new Error('Project-v6 cannot contain both a pending branch merge and patch review.');
  }
  const sourceName = canonicalSourceName(value.sourceName);
  if (typeof value.sourceDataUrl !== 'string') {
    throw new Error('Project-v6 sourceDataUrl must be a string.');
  }
  const sourceHash = assertSourceHash(value.sourceHash);
  const repositoryDependencies = dependencies.digest ? { digest: dependencies.digest } : {};
  const legacyRepository = await verifyVerifiedImageRepositoryStateV4(
    value.repository,
    repositoryDependencies,
  );
  const repositoryMigration = await migrateVerifiedRepositoryV4ToV5(
    value.repository,
    repositoryDependencies,
  );
  if (
    legacyRepository.sourceHash !== sourceHash ||
    repositoryMigration.repository.sourceHash !== sourceHash
  ) {
    throw new Error('Project-v6 repository source hash does not match its source envelope.');
  }
  const workingEdits = migrateEditSettingsV4ToV5(value.workingEdits);
  const stashMigration = await migrateStashes(
    value.stashes,
    legacyRepository,
    repositoryMigration,
    sourceHash,
    dependencies,
  );
  const pendingMerge = migratePendingMerge(value.pendingMerge, repositoryMigration);
  const pendingPatchMigration = await migratePendingPatch(
    value.pendingPatch,
    legacyRepository,
    repositoryMigration,
    sourceHash,
    dependencies,
  );
  const project = await createVerifiedProjectFile(
    {
      sourceName,
      sourceDataUrl: value.sourceDataUrl,
      sourceHash,
      repository: repositoryMigration.repository,
      workingEdits,
      stashes: stashMigration.stashes,
      ...(pendingMerge ? { pendingMerge } : {}),
      ...(pendingPatchMigration.pendingPatch
        ? { pendingPatch: pendingPatchMigration.pendingPatch }
        : {}),
    },
    dependencies,
  );
  const verifiedProjectText = serializeVerifiedProjectFile(project);
  const parsedProject = await parseVerifiedProjectFile(verifiedProjectText, dependencies);
  const snapshotIdMap = sortedRecord(repositoryMigration.snapshotIdMap);
  const revisionIdMap = sortedRecord(repositoryMigration.revisionIdMap);
  const stashIdMap = sortedRecord(stashMigration.stashIdMap);
  const patchIdMap = sortedRecord(pendingPatchMigration.patchIdMap);
  const invertedPatchIdMap = sortedRecord(pendingPatchMigration.invertedPatchIdMap);
  const preservedBranches = Object.fromEntries(
    Object.keys(legacyRepository.branches)
      .sort()
      .map((name) => [
        name,
        {
          oldHead: legacyRepository.branches[name]!,
          newHead: repositoryMigration.repository.branches[name]!,
        },
      ]),
  );
  const report: VerifiedProjectV6MigrationReport = {
    format: VERIFIED_PROJECT_V6_MIGRATION_REPORT_FORMAT,
    version: VERIFIED_PROJECT_V6_MIGRATION_REPORT_VERSION,
    contract: VERIFIED_PROJECT_V6_MIGRATION_CONTRACT,
    oldProjectVersion: VERIFIED_PROJECT_V6_VERSION,
    newProjectVersion: VERIFIED_PROJECT_SCHEMA_VERSION,
    oldEditSchemaVersion: 4,
    newEditSchemaVersion: EDIT_SCHEMA_VERSION,
    oldRendererSemanticsVersion: 'imagevc-rgba-v4',
    newRendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    oldSnapshotCount: Object.keys(legacyRepository.snapshots).length,
    newSnapshotCount: Object.keys(repositoryMigration.repository.snapshots).length,
    oldRevisionCount: Object.keys(legacyRepository.revisions).length,
    newRevisionCount: Object.keys(repositoryMigration.repository.revisions).length,
    oldStashCount: Array.isArray(value.stashes) ? value.stashes.length : 0,
    newStashCount: stashMigration.stashes.length,
    snapshotIdMap,
    revisionIdMap,
    stashIdMap,
    patchIdMap,
    invertedPatchIdMap,
    preservedBranches,
    currentBranch: repositoryMigration.repository.currentBranch,
    pendingMergeDisposition: pendingMerge ? 'preserved' : 'absent',
    pendingPatchDisposition: pendingPatchMigration.pendingPatch ? 'preserved' : 'absent',
    pendingPatchOriginDisposition: pendingPatchMigration.originDisposition,
    stashIdentityVersionPreserved: true,
    stashIdentity: PROJECT_V6_STASH_IDENTITY_STATEMENT,
    cropDefaulting: PROJECT_V6_CROP_PRESERVATION_STATEMENT,
    resizeDefaulting: PROJECT_V6_RESIZE_PRESERVATION_STATEMENT,
    levelsDefaulting: PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
    channelGainsDefaulting: PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
    warnings: [],
  };
  const reportText = canonical(report as unknown as CanonicalObject);
  const outputFilename = verifiedProjectFilename(sourceName);
  return {
    parsedProject,
    verifiedProjectText,
    verifiedProjectBytes: new TextEncoder().encode(verifiedProjectText),
    report,
    reportText,
    reportBytes: new TextEncoder().encode(reportText),
    imageInfo: { ...parsedProject.imageInfo },
    snapshotIdMap: { ...snapshotIdMap },
    revisionIdMap: { ...revisionIdMap },
    stashIdMap: { ...stashIdMap },
    patchIdMap: { ...patchIdMap },
    invertedPatchIdMap: { ...invertedPatchIdMap },
    pendingPatchOriginDisposition: pendingPatchMigration.originDisposition,
    verifiedProjectFilename: outputFilename,
    projectFilename: outputFilename,
    reportFilename: verifiedProjectV6MigrationReportFilename(sourceName),
  };
};

export const verifiedProjectV6MigrationReportFilename = (sourceName: string): string =>
  verifiedProjectFilename(sourceName).replace(
    /\.imagevc\.v7\.json$/,
    '.imagevc.v6-to-v7.migration.json',
  );
