import { canonical, type CanonicalObject } from '../../../packages/shared/src/json/canonical';
import {
  computeLegacyRevisionId,
  isEditSettings,
  parseLegacyRevisionId,
  serializeLegacyRevisionIdentity,
  type ImageRepositoryState,
  type ImageRevision,
  type LegacyRevisionId,
  type LegacyRevisionIdComputer,
  type LegacyRevisionIdentityInput,
  type PendingImageMerge,
} from '../../../packages/engine/src/imageVersioning';
import {
  buildRevisionIdentityContent,
  canonicalRevisionIdentity,
  computeRevisionId,
  EDIT_SCHEMA_VERSION,
  parseRevisionId,
  parseSnapshotId,
  REVISION_IDENTITY_VERSION,
  RevisionIdentityCollisionGuard,
  type RevisionId,
  type SnapshotId,
  SnapshotIdentityCollisionGuard,
} from '../../../packages/engine/src/revisionIdentity';
import { IMAGE_EDIT_SEMANTICS_VERSION } from '../../../packages/engine/src/rgbaEdits';
import {
  LEGACY_EDIT_SETTING_KEYS,
  isLegacyEditSettingsV1,
  migrateEditSettingsV1ToV2,
} from '../../../packages/engine/src/verifiedRepositoryMigrationV1ToV2';
import { migrateEditSettingsV2ToV3 } from '../../../packages/engine/src/verifiedRepositoryMigrationV2ToV3';
import { migrateEditSettingsV3ToV4 } from '../../../packages/engine/src/verifiedRepositoryMigrationV3ToV4';
import {
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_EDIT_SETTING_KEYS_V4,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  canonicalVerifiedSnapshotIdentityV4,
  computeVerifiedSnapshotIdV4,
  migrateEditSettingsV4ToV5,
  parseEditSettingsV4,
  verifyVerifiedImageRepositoryStateV4,
  type EditSettingsV4,
  type VerifiedImageRepositoryStateV4,
  type VerifiedImageSnapshotV4,
} from '../../../packages/engine/src/verifiedRepositoryMigrationV4ToV5';
import {
  parseVerifiedBranchName,
  VERIFIED_REPOSITORY_VERSION,
  type VerifiedImageRevision,
  type VerifiedPendingImageMerge,
  type VerifiedRepositoryDependencies,
} from '../../../packages/engine/src/verifiedImageVersioning';
import { validateImageSourceDimensions, type ImageInfo } from './image-canvas';
import { MAX_PROJECT_BYTES, parseProjectFile, type ParsedImageProjectFile } from './project-file';
import {
  assertSourceHash,
  hashSourceBytes,
  preflightSourceDimensions,
  validateDecodedImageDimensions,
  type DecodedSource,
  type SourceHash,
} from './source-integrity';
import {
  verifiedProjectFilename,
  VERIFIED_PROJECT_FORMAT,
  VERIFIED_PROJECT_VERSION,
  type VerifiedImageProjectFile,
  type VerifiedProjectCodecDependencies,
} from './verified-project-file';
import {
  PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
  PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
  migrateVerifiedProjectV6,
} from './verified-project-v6-migration';

export const LEGACY_MIGRATION_REPORT_FORMAT = 'imagevc-migration-report' as const;
export const LEGACY_MIGRATION_REPORT_VERSION = 1 as const;
export const LEGACY_MIGRATION_CONTRACT = 'imagevc-project-v1-to-v7' as const;
export const LEGACY_CROP_DEFAULTING_STATEMENT =
  'Every migrated snapshot, working tree, and pending merge receives the canonical disabled source crop.' as const;
export const LEGACY_RESIZE_DEFAULTING_STATEMENT =
  'Every migrated snapshot, working tree, and pending merge receives the canonical disabled output resize.' as const;

export interface LegacyRevisionMigrationMapping {
  legacyRevisionId: LegacyRevisionId;
  legacyBranch: string;
  verifiedSnapshotId: SnapshotId;
  verifiedRevisionId: RevisionId;
}

export interface LegacyMetadataNormalization {
  field: 'sourceName' | 'revisionMessage' | 'revisionTimestamp';
  legacyRevisionId: LegacyRevisionId | null;
  original: string;
  canonical: string;
}

export interface LegacyPendingRevisionProvenance {
  legacyRevisionId: LegacyRevisionId;
  verifiedRevisionId: RevisionId;
}

export interface LegacyPendingMergeProvenance {
  present: boolean;
  expectedCurrent: LegacyPendingRevisionProvenance | null;
  expectedIncoming: LegacyPendingRevisionProvenance | null;
  expectedBase: LegacyPendingRevisionProvenance | null;
  resolutionKeys: string[];
}

export interface LegacyProjectMigrationReport {
  format: typeof LEGACY_MIGRATION_REPORT_FORMAT;
  version: typeof LEGACY_MIGRATION_REPORT_VERSION;
  migrationContract: typeof LEGACY_MIGRATION_CONTRACT;
  sourceProjectSha256: SourceHash;
  sourceProjectFormat: typeof VERIFIED_PROJECT_FORMAT;
  sourceProjectVersion: 1;
  targetProjectFormat: typeof VERIFIED_PROJECT_FORMAT;
  targetProjectVersion: typeof VERIFIED_PROJECT_VERSION;
  targetEditSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  targetRendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: SourceHash;
  sourceName: {
    original: string;
    canonical: string;
  };
  topologicalLegacyRevisionIds: LegacyRevisionId[];
  revisionMappings: LegacyRevisionMigrationMapping[];
  metadataNormalizations: LegacyMetadataNormalization[];
  pendingMerge: LegacyPendingMergeProvenance;
  cropDefaulting: typeof LEGACY_CROP_DEFAULTING_STATEMENT;
  resizeDefaulting: typeof LEGACY_RESIZE_DEFAULTING_STATEMENT;
  levelsDefaulting: typeof PROJECT_V6_LEVELS_DEFAULTING_STATEMENT;
  channelGainsDefaulting: typeof PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT;
  warnings: string[];
}

export interface LegacyProjectMigrationDependencies extends VerifiedProjectCodecDependencies {
  legacyRevisionIdComputer?: LegacyRevisionIdComputer;
}

export interface LegacyProjectMigrationResult {
  verifiedProject: VerifiedImageProjectFile;
  verifiedProjectText: string;
  verifiedProjectFilename: string;
  report: LegacyProjectMigrationReport;
  reportText: string;
  reportFilename: string;
  legacyRevisionMap: Record<LegacyRevisionId, RevisionId>;
  legacySnapshotMap: Record<LegacyRevisionId, SnapshotId>;
}

interface ValidatedLegacyRevision {
  id: LegacyRevisionId;
  parentId: LegacyRevisionId | null;
  mergeParentId: LegacyRevisionId | null;
  branch: string;
  message: string;
  createdAt: string;
  edits: EditSettingsV4;
}

interface ValidatedLegacyGraph {
  currentBranch: string;
  branches: Record<string, LegacyRevisionId>;
  revisions: Record<LegacyRevisionId, ValidatedLegacyRevision>;
  rootRevisionId: LegacyRevisionId;
  topologicalRevisionIds: LegacyRevisionId[];
}

interface VerifiedConversion {
  repository: VerifiedImageRepositoryStateV4;
  revisionMappings: LegacyRevisionMigrationMapping[];
  legacyRevisionMap: Record<LegacyRevisionId, RevisionId>;
  legacySnapshotMap: Record<LegacyRevisionId, SnapshotId>;
  metadataNormalizations: LegacyMetadataNormalization[];
}

const LEGACY_PROJECT_REQUIRED_FIELDS = [
  'format',
  'version',
  'sourceName',
  'sourceDataUrl',
  'sourceHash',
  'repository',
  'workingEdits',
] as const;
const LEGACY_PROJECT_OPTIONAL_FIELDS = ['pendingMerge'] as const;
const LEGACY_REPOSITORY_FIELDS = ['currentBranch', 'branches', 'revisions'] as const;
const LEGACY_REVISION_REQUIRED_FIELDS = [
  'id',
  'parentId',
  'branch',
  'message',
  'createdAt',
  'edits',
] as const;
const LEGACY_REVISION_OPTIONAL_FIELDS = ['mergeParentId'] as const;
const LEGACY_PENDING_FIELDS = [
  'currentBranch',
  'incomingBranch',
  'expectedCurrentRevisionId',
  'expectedIncomingRevisionId',
  'expectedBaseRevisionId',
  'resolutions',
] as const;
const LEGACY_PENDING_OPTIONAL_GROUP_FIELDS = [
  'cropResolution',
  'resizeResolution',
  'levelsResolution',
  'channelGainsResolution',
] as const;
const LEGACY_RESOLUTION_FIELDS = ['choice', 'value'] as const;
const REPORT_FIELDS = [
  'format',
  'version',
  'migrationContract',
  'sourceProjectSha256',
  'sourceProjectFormat',
  'sourceProjectVersion',
  'targetProjectFormat',
  'targetProjectVersion',
  'targetEditSchemaVersion',
  'targetRendererSemanticsVersion',
  'sourceHash',
  'sourceName',
  'topologicalLegacyRevisionIds',
  'revisionMappings',
  'metadataNormalizations',
  'pendingMerge',
  'cropDefaulting',
  'resizeDefaulting',
  'levelsDefaulting',
  'channelGainsDefaulting',
  'warnings',
] as const;
const REPORT_SOURCE_NAME_FIELDS = ['original', 'canonical'] as const;
const REPORT_MAPPING_FIELDS = [
  'legacyRevisionId',
  'legacyBranch',
  'verifiedSnapshotId',
  'verifiedRevisionId',
] as const;
const REPORT_NORMALIZATION_FIELDS = ['field', 'legacyRevisionId', 'original', 'canonical'] as const;
const REPORT_PENDING_FIELDS = [
  'present',
  'expectedCurrent',
  'expectedIncoming',
  'expectedBase',
  'resolutionKeys',
] as const;
const REPORT_PENDING_REVISION_FIELDS = ['legacyRevisionId', 'verifiedRevisionId'] as const;
const IMAGE_INFO_FIELDS = [
  'originalWidth',
  'originalHeight',
  'workingWidth',
  'workingHeight',
] as const;

const textEncoder = new TextEncoder();

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOwn = (record: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const ownValue = <T>(record: Record<string, T>, key: string): T | undefined =>
  hasOwn(record, key) ? record[key] : undefined;

const assertExactFields = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void => {
  const allowed = new Set([...required, ...optional]);
  const missing = required.filter((field) => !hasOwn(value, field));
  const unexpected = Object.keys(value).filter((field) => !allowed.has(field));
  if (missing.length === 0 && unexpected.length === 0) return;

  const detail = [
    missing.length > 0 ? `missing: ${missing.join(', ')}` : '',
    unexpected.length > 0 ? `unexpected: ${unexpected.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  throw new Error(`${label} fields are invalid (${detail}).`);
};

const utf8ByteLength = (value: string): number => textEncoder.encode(value).byteLength;

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const copyDecodedSource = (source: DecodedSource): DecodedSource => ({
  bytes: Uint8Array.from(source.bytes),
  mimeType: source.mimeType,
});

const copyEdits = (edits: EditSettingsV4): EditSettingsV4 => ({
  cropEnabled: edits.cropEnabled,
  cropX: edits.cropX,
  cropY: edits.cropY,
  cropWidth: edits.cropWidth,
  cropHeight: edits.cropHeight,
  resizeEnabled: edits.resizeEnabled,
  resizeWidth: edits.resizeWidth,
  resizeHeight: edits.resizeHeight,
  rotationQuarterTurns: edits.rotationQuarterTurns,
  flipHorizontal: edits.flipHorizontal,
  flipVertical: edits.flipVertical,
  brightness: edits.brightness,
  contrast: edits.contrast,
  saturation: edits.saturation,
  grayscale: edits.grayscale,
  sepia: edits.sepia,
  invert: edits.invert,
  hue: edits.hue,
});

const copyStoredEdits = (value: unknown, label: string): EditSettingsV4 => {
  if (!isRecord(value)) throw new Error(`${label} must be an edit-settings object.`);
  try {
    return parseEditSettingsV4(value);
  } catch {
    if (isEditSettings(value)) {
      if (
        value.levelsEnabled !== 0 ||
        value.inputBlack !== 0 ||
        value.inputWhite !== 255 ||
        value.outputBlack !== 0 ||
        value.outputWhite !== 255 ||
        value.channelGainsEnabled !== 0 ||
        value.redGain !== 100 ||
        value.greenGain !== 100 ||
        value.blueGain !== 100
      ) {
        throw new Error(
          `${label} contain tone settings that cannot be represented by the legacy schema-4 boundary.`,
        );
      }
      return parseEditSettingsV4(
        Object.fromEntries(RESIZE_EDIT_SETTING_KEYS_V4.map((key) => [key, value[key]])),
      );
    }
    try {
      return migrateEditSettingsV3ToV4(value);
    } catch {
      try {
        return migrateEditSettingsV3ToV4(migrateEditSettingsV2ToV3(value));
      } catch {
        assertExactFields(value, LEGACY_EDIT_SETTING_KEYS, [], label);
        if (!isLegacyEditSettingsV1(value)) {
          throw new Error(`${label} are missing or outside the supported schema-1 ranges.`);
        }
        return migrateEditSettingsV3ToV4(
          migrateEditSettingsV2ToV3(migrateEditSettingsV1ToV2(value)),
        );
      }
    }
  }
};

const editsEqual = (left: EditSettingsV4, right: EditSettingsV4): boolean =>
  RESIZE_EDIT_SETTING_KEYS_V4.every((key) => left[key] === right[key]);

const canonicalizeSourceName = (value: unknown): { original: string; canonical: string } => {
  if (typeof value !== 'string') throw new Error('Legacy project sourceName must be a string.');
  const canonicalName = value.trim().normalize('NFC');
  if (canonicalName.length === 0) {
    throw new Error('Legacy project sourceName becomes empty after trim/NFC normalization.');
  }
  return { original: value, canonical: canonicalName };
};

const canonicalizeRevisionMessage = (revision: ValidatedLegacyRevision): string => {
  const canonicalMessage = revision.message.trim().normalize('NFC');
  if (canonicalMessage.length === 0) {
    throw new Error(
      `Legacy revision ${revision.id} message becomes empty after trim/NFC normalization.`,
    );
  }
  return canonicalMessage;
};

const canonicalizeRevisionTimestamp = (revision: ValidatedLegacyRevision): string => {
  const epochMilliseconds = Date.parse(revision.createdAt);
  if (!Number.isFinite(epochMilliseconds)) {
    throw new Error(`Legacy revision ${revision.id} has an invalid timestamp.`);
  }
  try {
    return new Date(epochMilliseconds).toISOString();
  } catch (cause) {
    throw new Error(`Legacy revision ${revision.id} timestamp is outside the supported range.`, {
      cause,
    });
  }
};

const validateRawPendingMerge = (value: unknown): void => {
  if (!isRecord(value)) throw new Error('The legacy pending merge is malformed.');
  assertExactFields(
    value,
    LEGACY_PENDING_FIELDS,
    LEGACY_PENDING_OPTIONAL_GROUP_FIELDS,
    'Legacy pending merge',
  );
  for (const field of LEGACY_PENDING_OPTIONAL_GROUP_FIELDS) {
    if (hasOwn(value, field) && value[field] !== null) {
      throw new Error(
        `The legacy pending merge ${field} must be null because grouped edit decisions cannot be represented by the legacy migration boundary.`,
      );
    }
  }
  if (!isRecord(value.resolutions)) {
    throw new Error('The legacy pending merge resolutions must be a record object.');
  }
  for (const [key, resolution] of Object.entries(value.resolutions)) {
    if (!isRecord(resolution)) {
      throw new Error(`The legacy pending merge resolution for ${key} is malformed.`);
    }
    assertExactFields(
      resolution,
      LEGACY_RESOLUTION_FIELDS,
      [],
      `Legacy pending merge resolution for ${key}`,
    );
  }
};

const validateRawLegacyProjectShape = (value: unknown): void => {
  if (!isRecord(value)) throw new Error('The legacy ImageVC project wrapper must be an object.');
  if (hasOwn(value, 'mergeSourceBranch')) {
    throw new Error('This project uses an unsupported legacy pending-merge representation.');
  }
  assertExactFields(
    value,
    LEGACY_PROJECT_REQUIRED_FIELDS,
    LEGACY_PROJECT_OPTIONAL_FIELDS,
    'Legacy ImageVC project',
  );
  copyStoredEdits(value.workingEdits, 'Legacy project working edit settings');

  if (!isRecord(value.repository)) {
    throw new Error('The legacy project repository must be an object.');
  }
  assertExactFields(value.repository, LEGACY_REPOSITORY_FIELDS, [], 'Legacy project repository');
  if (!isRecord(value.repository.branches) || !isRecord(value.repository.revisions)) {
    throw new Error('Legacy project branch and revision maps must be record objects.');
  }
  for (const [key, revision] of Object.entries(value.repository.revisions)) {
    if (!isRecord(revision)) throw new Error(`Legacy revision ${key} must be an object.`);
    assertExactFields(
      revision,
      LEGACY_REVISION_REQUIRED_FIELDS,
      LEGACY_REVISION_OPTIONAL_FIELDS,
      `Legacy revision ${key}`,
    );
    copyStoredEdits(revision.edits, `Legacy revision ${key} edit settings`);
  }

  if (value.pendingMerge !== undefined) validateRawPendingMerge(value.pendingMerge);
};

const revisionParents = (revision: ValidatedLegacyRevision): LegacyRevisionId[] => {
  const parents: LegacyRevisionId[] = [];
  if (revision.parentId !== null) parents.push(revision.parentId);
  if (revision.mergeParentId !== null) parents.push(revision.mergeParentId);
  return parents;
};

const requireLegacyRevision = (
  revisions: Record<LegacyRevisionId, ValidatedLegacyRevision>,
  id: LegacyRevisionId,
): ValidatedLegacyRevision => {
  const revision = ownValue(revisions, id);
  if (!revision) throw new Error(`Legacy repository is missing revision ${id}.`);
  return revision;
};

const deterministicTopologicalOrder = (
  revisions: Record<LegacyRevisionId, ValidatedLegacyRevision>,
  rootRevisionId: LegacyRevisionId,
): LegacyRevisionId[] => {
  const unresolvedParents = new Map<LegacyRevisionId, number>();
  const children = new Map<LegacyRevisionId, LegacyRevisionId[]>();
  for (const revision of Object.values(revisions)) {
    const parents = revisionParents(revision);
    unresolvedParents.set(revision.id, parents.length);
    for (const parentId of parents) {
      const parentChildren = children.get(parentId) ?? [];
      parentChildren.push(revision.id);
      children.set(parentId, parentChildren);
    }
  }

  const ready: LegacyRevisionId[] = [rootRevisionId];
  const result: LegacyRevisionId[] = [];
  while (ready.length > 0) {
    ready.sort();
    const id = ready.shift();
    if (!id) break;
    result.push(id);
    for (const childId of children.get(id) ?? []) {
      const remaining = (unresolvedParents.get(childId) ?? 0) - 1;
      unresolvedParents.set(childId, remaining);
      if (remaining === 0) ready.push(childId);
    }
  }

  if (result.length !== Object.keys(revisions).length) {
    throw new Error('Legacy revision graph could not be converted in parent-before-child order.');
  }
  return result;
};

const assertLegacyIdentityIntegrity = (
  revisions: Record<LegacyRevisionId, ValidatedLegacyRevision>,
  rootRevisionId: LegacyRevisionId,
  sourceHash: SourceHash,
  computer: LegacyRevisionIdComputer,
): void => {
  const computed: Array<{
    storedId: LegacyRevisionId;
    computedId: LegacyRevisionId;
    canonicalIdentity: string;
  }> = [];
  const collisionContents = new Map<LegacyRevisionId, string>();

  for (const storedId of Object.keys(revisions).map(parseLegacyRevisionId).sort()) {
    const revision = requireLegacyRevision(revisions, storedId);
    const identity: LegacyRevisionIdentityInput = {
      parentId: revision.parentId,
      mergeParentId: revision.mergeParentId,
      branch: revision.branch,
      message: revision.message,
      edits: migrateEditSettingsV4ToV5(revision.edits),
      createdAt: revision.createdAt,
      identitySalt: revision.id === rootRevisionId ? sourceHash : '',
    };
    const canonicalIdentity = serializeLegacyRevisionIdentity(identity);
    let computedId: LegacyRevisionId;
    try {
      computedId = parseLegacyRevisionId(computer(identity));
    } catch (cause) {
      throw new Error(`Failed to recompute legacy revision identity for ${storedId}.`, { cause });
    }

    const previous = collisionContents.get(computedId);
    if (previous !== undefined && previous !== canonicalIdentity) {
      throw new Error(
        `Legacy revision identity collision/content mismatch for computed ID ${computedId}.`,
      );
    }
    collisionContents.set(computedId, canonicalIdentity);
    computed.push({ storedId, computedId, canonicalIdentity });
  }

  for (const identity of computed) {
    if (identity.storedId !== identity.computedId) {
      throw new Error(
        `Legacy revision identity mismatch for ${identity.storedId}: recomputed ${identity.computedId}.`,
      );
    }
  }
};

const validateLegacyGraph = (
  repository: ImageRepositoryState,
  sourceHash: SourceHash,
  computer: LegacyRevisionIdComputer,
): ValidatedLegacyGraph => {
  const currentBranch = parseVerifiedBranchName(repository.currentBranch);
  const revisions = {} as Record<LegacyRevisionId, ValidatedLegacyRevision>;
  for (const [rawId, rawRevision] of Object.entries(repository.revisions)) {
    const id = parseLegacyRevisionId(rawId);
    if (parseLegacyRevisionId(rawRevision.id) !== id) {
      throw new Error(`Legacy revision map key does not match embedded ID: ${rawId}.`);
    }
    const parentId =
      rawRevision.parentId === null ? null : parseLegacyRevisionId(rawRevision.parentId);
    const mergeParentId =
      rawRevision.mergeParentId === undefined
        ? null
        : parseLegacyRevisionId(rawRevision.mergeParentId);
    if (parentId === null && mergeParentId !== null) {
      throw new Error(`Legacy revision ${id} has a merge parent without a primary parent.`);
    }
    revisions[id] = {
      id,
      parentId,
      mergeParentId,
      branch: parseVerifiedBranchName(rawRevision.branch),
      message: rawRevision.message,
      createdAt: rawRevision.createdAt,
      edits: copyStoredEdits(rawRevision.edits, `Legacy revision ${id} edit settings`),
    };
  }

  const branches: Record<string, LegacyRevisionId> = {};
  for (const [rawBranch, rawHead] of Object.entries(repository.branches)) {
    const branch = parseVerifiedBranchName(rawBranch);
    const head = parseLegacyRevisionId(rawHead);
    if (!hasOwn(revisions, head)) {
      throw new Error(`Legacy branch ${branch} references a missing head: ${head}.`);
    }
    branches[branch] = head;
  }
  if (!hasOwn(branches, currentBranch)) {
    throw new Error(`Legacy current branch is absent from the branch map: ${currentBranch}.`);
  }

  for (const revision of Object.values(revisions)) {
    for (const parentId of revisionParents(revision)) {
      if (!hasOwn(revisions, parentId)) {
        throw new Error(`Legacy revision ${revision.id} references a missing parent: ${parentId}.`);
      }
    }
  }

  const rootRevisionIds = Object.values(revisions)
    .filter((revision) => revision.parentId === null && revision.mergeParentId === null)
    .map((revision) => revision.id)
    .sort();
  if (rootRevisionIds.length !== 1) {
    const detail = rootRevisionIds.length > 1 ? ` Roots: ${rootRevisionIds.join(', ')}.` : '';
    throw new Error(
      `Legacy repository must contain exactly one root revision; found ${rootRevisionIds.length}.${detail}`,
    );
  }
  const rootRevisionId = rootRevisionIds[0];
  if (!rootRevisionId) {
    throw new Error('Legacy repository root validation failed unexpectedly.');
  }

  const visiting = new Set<LegacyRevisionId>();
  const visited = new Set<LegacyRevisionId>();
  const visit = (id: LegacyRevisionId): void => {
    if (visiting.has(id)) throw new Error(`Legacy revision graph contains a cycle at ${id}.`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const parentId of revisionParents(requireLegacyRevision(revisions, id))) visit(parentId);
    visiting.delete(id);
    visited.add(id);
  };
  for (const head of Object.values(branches)) visit(head);
  if (visited.size !== Object.keys(revisions).length) {
    throw new Error('Legacy repository contains unreachable or disconnected revisions.');
  }

  assertLegacyIdentityIntegrity(revisions, rootRevisionId, sourceHash, computer);
  return {
    currentBranch,
    branches,
    revisions,
    rootRevisionId,
    topologicalRevisionIds: deterministicTopologicalOrder(revisions, rootRevisionId),
  };
};

const validateImageInfo = (value: unknown): ImageInfo => {
  if (!isRecord(value)) {
    throw new Error('The migration dimension validator returned malformed image information.');
  }
  assertExactFields(value, IMAGE_INFO_FIELDS, [], 'Migration decoded image information');
  if (
    typeof value.originalWidth !== 'number' ||
    typeof value.originalHeight !== 'number' ||
    typeof value.workingWidth !== 'number' ||
    typeof value.workingHeight !== 'number'
  ) {
    throw new Error('Migration decoded image dimensions must be numeric.');
  }
  const original = validateDecodedImageDimensions(value.originalWidth, value.originalHeight);
  const working = validateDecodedImageDimensions(value.workingWidth, value.workingHeight);
  return {
    originalWidth: original.width,
    originalHeight: original.height,
    workingWidth: working.width,
    workingHeight: working.height,
  };
};

const validateLegacySourceDimensions = async (
  project: ParsedImageProjectFile,
  dependencies: LegacyProjectMigrationDependencies,
): Promise<ImageInfo> => {
  preflightSourceDimensions(project.decodedSource);
  const validateDimensions = dependencies.validateDimensions ?? validateImageSourceDimensions;
  try {
    return validateImageInfo(
      await validateDimensions(project.sourceDataUrl, copyDecodedSource(project.decodedSource)),
    );
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'dimension validation failed';
    throw new Error(`Legacy project decoded image dimensions are invalid: ${detail}`, { cause });
  }
};

const repositoryDependencies = (
  dependencies: LegacyProjectMigrationDependencies,
): VerifiedRepositoryDependencies => (dependencies.digest ? { digest: dependencies.digest } : {});

const computeVerifiedSnapshotId = async (
  sourceHash: SourceHash,
  edits: EditSettingsV4,
  dependencies: LegacyProjectMigrationDependencies,
): Promise<SnapshotId> =>
  dependencies.digest
    ? computeVerifiedSnapshotIdV4(sourceHash, edits, dependencies.digest)
    : computeVerifiedSnapshotIdV4(sourceHash, edits);

const computeVerifiedRevisionId = async (
  input: Parameters<typeof computeRevisionId>[0],
  dependencies: LegacyProjectMigrationDependencies,
): Promise<RevisionId> =>
  dependencies.digest ? computeRevisionId(input, dependencies.digest) : computeRevisionId(input);

const convertLegacyGraph = async (
  graph: ValidatedLegacyGraph,
  sourceHash: SourceHash,
  sourceNameNormalization: { original: string; canonical: string },
  dependencies: LegacyProjectMigrationDependencies,
): Promise<VerifiedConversion> => {
  const snapshots: Record<string, VerifiedImageSnapshotV4> = {};
  const revisions: Record<string, VerifiedImageRevision> = {};
  const legacyRevisionMap = {} as Record<LegacyRevisionId, RevisionId>;
  const legacySnapshotMap = {} as Record<LegacyRevisionId, SnapshotId>;
  const mappings: LegacyRevisionMigrationMapping[] = [];
  const metadataNormalizations: LegacyMetadataNormalization[] = [];
  const snapshotGuard = new SnapshotIdentityCollisionGuard();
  const revisionGuard = new RevisionIdentityCollisionGuard();
  const originatingLegacyRevisionByVerifiedId = new Map<RevisionId, LegacyRevisionId>();

  if (sourceNameNormalization.original !== sourceNameNormalization.canonical) {
    metadataNormalizations.push({
      field: 'sourceName',
      legacyRevisionId: null,
      original: sourceNameNormalization.original,
      canonical: sourceNameNormalization.canonical,
    });
  }

  for (const legacyRevisionId of graph.topologicalRevisionIds) {
    const legacyRevision = requireLegacyRevision(graph.revisions, legacyRevisionId);
    const snapshotId = await computeVerifiedSnapshotId(
      sourceHash,
      legacyRevision.edits,
      dependencies,
    );
    snapshotGuard.record(
      snapshotId,
      canonicalVerifiedSnapshotIdentityV4(sourceHash, legacyRevision.edits),
    );
    const existingSnapshot = ownValue(snapshots, snapshotId);
    if (existingSnapshot === undefined) {
      snapshots[snapshotId] = { id: snapshotId, edits: copyEdits(legacyRevision.edits) };
    } else if (!editsEqual(existingSnapshot.edits, legacyRevision.edits)) {
      throw new Error(`Verified snapshot collision/integrity failure for ${snapshotId}.`);
    }

    const message = canonicalizeRevisionMessage(legacyRevision);
    if (message !== legacyRevision.message) {
      metadataNormalizations.push({
        field: 'revisionMessage',
        legacyRevisionId,
        original: legacyRevision.message,
        canonical: message,
      });
    }
    const createdAt = canonicalizeRevisionTimestamp(legacyRevision);
    if (createdAt !== legacyRevision.createdAt) {
      metadataNormalizations.push({
        field: 'revisionTimestamp',
        legacyRevisionId,
        original: legacyRevision.createdAt,
        canonical: createdAt,
      });
    }

    let parentId: RevisionId | null = null;
    if (legacyRevision.parentId !== null) {
      const mappedParent = legacyRevisionMap[legacyRevision.parentId];
      if (!mappedParent) {
        throw new Error(
          `Legacy revision ${legacyRevisionId} was reached before its primary parent was mapped.`,
        );
      }
      parentId = mappedParent;
    }
    let mergeParentId: RevisionId | null = null;
    if (legacyRevision.mergeParentId !== null) {
      const mappedMergeParent = legacyRevisionMap[legacyRevision.mergeParentId];
      if (!mappedMergeParent) {
        throw new Error(
          `Legacy revision ${legacyRevisionId} was reached before its merge parent was mapped.`,
        );
      }
      mergeParentId = mappedMergeParent;
    }

    const revisionIdentity = buildRevisionIdentityContent({
      identityVersion: REVISION_IDENTITY_VERSION,
      snapshotId,
      parentId,
      mergeParentId,
      message,
      createdAt,
    });
    const revisionId = await computeVerifiedRevisionId(revisionIdentity, dependencies);
    const canonicalIdentity = canonicalRevisionIdentity(revisionIdentity);
    revisionGuard.record(revisionId, canonicalIdentity);
    const existingLegacyOrigin = originatingLegacyRevisionByVerifiedId.get(revisionId);
    if (existingLegacyOrigin !== undefined && existingLegacyOrigin !== legacyRevisionId) {
      throw new Error(
        `Legacy revisions ${existingLegacyOrigin} and ${legacyRevisionId} collapse to verified revision ${revisionId} after metadata normalization; migration is ambiguous.`,
      );
    }
    originatingLegacyRevisionByVerifiedId.set(revisionId, legacyRevisionId);

    const existingRevision = ownValue(revisions, revisionId);
    if (existingRevision === undefined) {
      revisions[revisionId] = {
        id: revisionId,
        snapshotId,
        parentId,
        mergeParentId,
        message,
        createdAt,
      };
    } else {
      const existingIdentity = canonicalRevisionIdentity({
        identityVersion: REVISION_IDENTITY_VERSION,
        snapshotId: existingRevision.snapshotId,
        parentId: existingRevision.parentId,
        mergeParentId: existingRevision.mergeParentId,
        message: existingRevision.message,
        createdAt: existingRevision.createdAt,
      });
      if (existingIdentity !== canonicalIdentity) {
        throw new Error(`Verified revision collision/integrity failure for ${revisionId}.`);
      }
    }

    legacyRevisionMap[legacyRevisionId] = revisionId;
    legacySnapshotMap[legacyRevisionId] = snapshotId;
    mappings.push({
      legacyRevisionId,
      legacyBranch: legacyRevision.branch,
      verifiedSnapshotId: snapshotId,
      verifiedRevisionId: revisionId,
    });
  }

  const branches = Object.fromEntries(
    Object.entries(graph.branches)
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([branch, legacyHead]) => {
        const verifiedHead = legacyRevisionMap[legacyHead];
        if (!verifiedHead) throw new Error(`Legacy branch ${branch} was not mapped.`);
        return [branch, verifiedHead];
      }),
  ) as Record<string, RevisionId>;

  const repository = await verifyVerifiedImageRepositoryStateV4(
    {
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      identityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
      sourceHash,
      currentBranch: graph.currentBranch,
      branches,
      snapshots,
      revisions,
    },
    repositoryDependencies(dependencies),
  );

  return {
    repository,
    revisionMappings: mappings,
    legacyRevisionMap,
    legacySnapshotMap,
    metadataNormalizations,
  };
};

const copyResolutionMap = (
  resolutions: PendingImageMerge['resolutions'],
): VerifiedPendingImageMerge['resolutions'] =>
  Object.fromEntries(
    Object.entries(resolutions)
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([key, resolution]) => [
        key,
        resolution ? { choice: resolution.choice, value: resolution.value } : resolution,
      ]),
  ) as VerifiedPendingImageMerge['resolutions'];
type VerifiedPendingImageMergeV4 = Omit<
  VerifiedPendingImageMerge,
  'levelsResolution' | 'channelGainsResolution'
>;

const pendingReference = (
  legacyRevisionId: string,
  legacyRevisionMap: Record<LegacyRevisionId, RevisionId>,
): LegacyPendingRevisionProvenance => {
  const parsedLegacyId = parseLegacyRevisionId(legacyRevisionId);
  const verifiedRevisionId = legacyRevisionMap[parsedLegacyId];
  if (!verifiedRevisionId) {
    throw new Error(`Pending merge references an unmapped legacy revision: ${parsedLegacyId}.`);
  }
  return { legacyRevisionId: parsedLegacyId, verifiedRevisionId };
};

const migratePendingMerge = (
  pendingMerge: PendingImageMerge | undefined,
  _repository: VerifiedImageRepositoryStateV4,
  _workingEdits: EditSettingsV4,
  legacyRevisionMap: Record<LegacyRevisionId, RevisionId>,
): {
  pendingMerge?: VerifiedPendingImageMergeV4;
  provenance: LegacyPendingMergeProvenance;
} => {
  if (!pendingMerge) {
    return {
      provenance: {
        present: false,
        expectedCurrent: null,
        expectedIncoming: null,
        expectedBase: null,
        resolutionKeys: [],
      },
    };
  }

  const expectedCurrent = pendingReference(
    pendingMerge.expectedCurrentRevisionId,
    legacyRevisionMap,
  );
  const expectedIncoming = pendingReference(
    pendingMerge.expectedIncomingRevisionId,
    legacyRevisionMap,
  );
  const expectedBase = pendingReference(pendingMerge.expectedBaseRevisionId, legacyRevisionMap);
  const candidate: VerifiedPendingImageMergeV4 = {
    currentBranch: parseVerifiedBranchName(pendingMerge.currentBranch),
    incomingBranch: parseVerifiedBranchName(pendingMerge.incomingBranch),
    expectedCurrentRevisionId: expectedCurrent.verifiedRevisionId,
    expectedIncomingRevisionId: expectedIncoming.verifiedRevisionId,
    expectedBaseRevisionId: expectedBase.verifiedRevisionId,
    resolutions: copyResolutionMap(pendingMerge.resolutions),
    cropResolution: null,
    resizeResolution: null,
  };
  return {
    pendingMerge: candidate,
    provenance: {
      present: true,
      expectedCurrent,
      expectedIncoming,
      expectedBase,
      resolutionKeys: Object.keys(candidate.resolutions).sort(),
    },
  };
};

const copyPendingRevisionProvenance = (
  value: unknown,
  label: string,
): LegacyPendingRevisionProvenance | null => {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error(`${label} must be an object or null.`);
  assertExactFields(value, REPORT_PENDING_REVISION_FIELDS, [], label);
  return {
    legacyRevisionId: parseLegacyRevisionId(value.legacyRevisionId),
    verifiedRevisionId: parseRevisionId(value.verifiedRevisionId),
  };
};

const copyMigrationReport = (value: unknown): LegacyProjectMigrationReport => {
  if (!isRecord(value)) throw new Error('Legacy migration report must be an object.');
  assertExactFields(value, REPORT_FIELDS, [], 'Legacy migration report');
  if (
    value.format !== LEGACY_MIGRATION_REPORT_FORMAT ||
    value.version !== LEGACY_MIGRATION_REPORT_VERSION ||
    value.migrationContract !== LEGACY_MIGRATION_CONTRACT ||
    value.sourceProjectFormat !== VERIFIED_PROJECT_FORMAT ||
    value.sourceProjectVersion !== 1 ||
    value.targetProjectFormat !== VERIFIED_PROJECT_FORMAT ||
    value.targetProjectVersion !== VERIFIED_PROJECT_VERSION ||
    value.targetEditSchemaVersion !== EDIT_SCHEMA_VERSION ||
    value.targetRendererSemanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION ||
    value.cropDefaulting !== LEGACY_CROP_DEFAULTING_STATEMENT ||
    value.resizeDefaulting !== LEGACY_RESIZE_DEFAULTING_STATEMENT ||
    value.levelsDefaulting !== PROJECT_V6_LEVELS_DEFAULTING_STATEMENT ||
    value.channelGainsDefaulting !== PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT
  ) {
    throw new Error('Legacy migration report contract values are unsupported.');
  }
  const sourceProjectSha256 = assertSourceHash(value.sourceProjectSha256);
  const sourceHash = assertSourceHash(value.sourceHash);

  if (!isRecord(value.sourceName)) throw new Error('Migration report sourceName is malformed.');
  assertExactFields(value.sourceName, REPORT_SOURCE_NAME_FIELDS, [], 'Migration report sourceName');
  if (typeof value.sourceName.original !== 'string') {
    throw new Error('Migration report original source name must be a string.');
  }
  const normalizedSourceName = canonicalizeSourceName(value.sourceName.canonical);
  if (normalizedSourceName.original !== normalizedSourceName.canonical) {
    throw new Error('Migration report canonical source name is not already canonical.');
  }

  if (
    !Array.isArray(value.topologicalLegacyRevisionIds) ||
    !Array.isArray(value.revisionMappings) ||
    !Array.isArray(value.metadataNormalizations) ||
    !Array.isArray(value.warnings) ||
    !isRecord(value.pendingMerge)
  ) {
    throw new Error('Legacy migration report arrays or pending-merge provenance are malformed.');
  }
  const topologicalLegacyRevisionIds = value.topologicalLegacyRevisionIds.map((id) =>
    parseLegacyRevisionId(id),
  );
  if (new Set(topologicalLegacyRevisionIds).size !== topologicalLegacyRevisionIds.length) {
    throw new Error('Migration report topological revision IDs must be unique.');
  }

  const revisionMappings = value.revisionMappings
    .map((mapping, index): LegacyRevisionMigrationMapping => {
      if (!isRecord(mapping)) throw new Error(`Migration report mapping ${index} is malformed.`);
      assertExactFields(mapping, REPORT_MAPPING_FIELDS, [], `Migration report mapping ${index}`);
      return {
        legacyRevisionId: parseLegacyRevisionId(mapping.legacyRevisionId),
        legacyBranch: parseVerifiedBranchName(mapping.legacyBranch),
        verifiedSnapshotId: parseSnapshotId(mapping.verifiedSnapshotId),
        verifiedRevisionId: parseRevisionId(mapping.verifiedRevisionId),
      };
    })
    .sort((left, right) => compareStrings(left.legacyRevisionId, right.legacyRevisionId));
  if (
    new Set(revisionMappings.map((mapping) => mapping.legacyRevisionId)).size !==
    revisionMappings.length
  ) {
    throw new Error('Migration report revision mappings must use unique legacy IDs.');
  }

  const metadataNormalizations = value.metadataNormalizations
    .map((normalization, index): LegacyMetadataNormalization => {
      if (!isRecord(normalization)) {
        throw new Error(`Migration report normalization ${index} is malformed.`);
      }
      assertExactFields(
        normalization,
        REPORT_NORMALIZATION_FIELDS,
        [],
        `Migration report normalization ${index}`,
      );
      if (
        normalization.field !== 'sourceName' &&
        normalization.field !== 'revisionMessage' &&
        normalization.field !== 'revisionTimestamp'
      ) {
        throw new Error(`Migration report normalization ${index} has an unknown field.`);
      }
      const legacyRevisionId =
        normalization.legacyRevisionId === null
          ? null
          : parseLegacyRevisionId(normalization.legacyRevisionId);
      if (
        (normalization.field === 'sourceName' && legacyRevisionId !== null) ||
        (normalization.field !== 'sourceName' && legacyRevisionId === null) ||
        typeof normalization.original !== 'string' ||
        typeof normalization.canonical !== 'string'
      ) {
        throw new Error(`Migration report normalization ${index} is inconsistent.`);
      }
      return {
        field: normalization.field,
        legacyRevisionId,
        original: normalization.original,
        canonical: normalization.canonical,
      };
    })
    .sort(
      (left, right) =>
        compareStrings(left.field, right.field) ||
        compareStrings(left.legacyRevisionId ?? '', right.legacyRevisionId ?? ''),
    );

  assertExactFields(
    value.pendingMerge,
    REPORT_PENDING_FIELDS,
    [],
    'Migration report pending merge',
  );
  if (
    typeof value.pendingMerge.present !== 'boolean' ||
    !Array.isArray(value.pendingMerge.resolutionKeys)
  ) {
    throw new Error('Migration report pending-merge provenance is malformed.');
  }
  const expectedCurrent = copyPendingRevisionProvenance(
    value.pendingMerge.expectedCurrent,
    'Migration report expected current revision',
  );
  const expectedIncoming = copyPendingRevisionProvenance(
    value.pendingMerge.expectedIncoming,
    'Migration report expected incoming revision',
  );
  const expectedBase = copyPendingRevisionProvenance(
    value.pendingMerge.expectedBase,
    'Migration report expected base revision',
  );
  if (
    value.pendingMerge.present !==
    (expectedCurrent !== null && expectedIncoming !== null && expectedBase !== null)
  ) {
    throw new Error('Migration report pending-merge presence does not match its expected IDs.');
  }
  const resolutionKeys = value.pendingMerge.resolutionKeys.map((key) => {
    if (
      typeof key !== 'string' ||
      !RESIZE_EDIT_SETTING_KEYS_V4.some((candidate) => candidate === key)
    ) {
      throw new Error(`Migration report has an unknown pending resolution key: ${String(key)}.`);
    }
    return key;
  });
  if (new Set(resolutionKeys).size !== resolutionKeys.length) {
    throw new Error('Migration report pending resolution keys must be unique.');
  }

  const warnings = value.warnings.map((warning) => {
    if (typeof warning !== 'string') throw new Error('Migration report warnings must be strings.');
    return warning;
  });

  return {
    format: LEGACY_MIGRATION_REPORT_FORMAT,
    version: LEGACY_MIGRATION_REPORT_VERSION,
    migrationContract: LEGACY_MIGRATION_CONTRACT,
    sourceProjectSha256,
    sourceProjectFormat: VERIFIED_PROJECT_FORMAT,
    sourceProjectVersion: 1,
    targetProjectFormat: VERIFIED_PROJECT_FORMAT,
    targetProjectVersion: VERIFIED_PROJECT_VERSION,
    targetEditSchemaVersion: EDIT_SCHEMA_VERSION,
    targetRendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    sourceName: {
      original: value.sourceName.original,
      canonical: normalizedSourceName.canonical,
    },
    topologicalLegacyRevisionIds,
    revisionMappings,
    metadataNormalizations,
    pendingMerge: {
      present: value.pendingMerge.present,
      expectedCurrent,
      expectedIncoming,
      expectedBase,
      resolutionKeys: [...resolutionKeys].sort(),
    },
    cropDefaulting: LEGACY_CROP_DEFAULTING_STATEMENT,
    resizeDefaulting: LEGACY_RESIZE_DEFAULTING_STATEMENT,
    levelsDefaulting: PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
    channelGainsDefaulting: PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
    warnings: [...warnings].sort(),
  };
};

export const serializeLegacyMigrationReport = (report: LegacyProjectMigrationReport): string => {
  const copied = copyMigrationReport(report);
  const serialized = canonical(copied as unknown as CanonicalObject);
  if (serialized.length > MAX_PROJECT_BYTES || utf8ByteLength(serialized) > MAX_PROJECT_BYTES) {
    throw new Error('The ImageVC migration report exceeds the supported 64 MiB limit.');
  }
  return serialized;
};

export const migrationReportFilename = (sourceName: string): string => {
  const normalized = canonicalizeSourceName(sourceName).canonical;
  const stem = normalized.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  return `${stem || 'image'}.imagevc.v1-to-v7.migration.json`;
};

const parseLegacyInput = async (
  sourceText: string,
): Promise<{
  parsedProject: ParsedImageProjectFile;
  sourceProjectSha256: SourceHash;
}> => {
  if (typeof sourceText !== 'string') throw new Error('Legacy project input must be text.');
  if (sourceText.length > MAX_PROJECT_BYTES || utf8ByteLength(sourceText) > MAX_PROJECT_BYTES) {
    throw new Error('The legacy ImageVC project exceeds the supported 64 MiB project-file limit.');
  }
  const sourceProjectSha256 = await hashSourceBytes(textEncoder.encode(sourceText));

  let raw: unknown;
  try {
    raw = JSON.parse(sourceText);
  } catch (cause) {
    throw new Error('The legacy ImageVC project is not valid JSON.', { cause });
  }
  if (!isRecord(raw)) throw new Error('The legacy ImageVC project wrapper must be an object.');
  if (raw.format !== VERIFIED_PROJECT_FORMAT) {
    throw new Error(`Legacy migration does not support project format: ${String(raw.format)}.`);
  }
  if (raw.version !== 1) {
    throw new Error(
      `Legacy migration requires an ImageVC version-1 project; received version ${String(
        raw.version,
      )}.`,
    );
  }
  if (!hasOwn(raw, 'sourceHash') || raw.sourceHash === undefined) {
    throw new Error(
      'Hashless ImageVC version-1 projects are unsupported for deterministic migration; sourceHash is required.',
    );
  }
  validateRawLegacyProjectShape(raw);
  return {
    parsedProject: await parseProjectFile(sourceText),
    sourceProjectSha256,
  };
};

export const migrateLegacyProjectV1 = async (
  sourceText: string,
  dependencies: LegacyProjectMigrationDependencies = {},
): Promise<LegacyProjectMigrationResult> => {
  const { parsedProject, sourceProjectSha256 } = await parseLegacyInput(sourceText);
  await validateLegacySourceDimensions(parsedProject, dependencies);
  const sourceName = canonicalizeSourceName(parsedProject.sourceName);
  const sourceHash = assertSourceHash(parsedProject.sourceHash);
  const graph = validateLegacyGraph(
    parsedProject.repository,
    sourceHash,
    dependencies.legacyRevisionIdComputer ?? computeLegacyRevisionId,
  );
  const conversion = await convertLegacyGraph(graph, sourceHash, sourceName, dependencies);
  const workingEdits = copyStoredEdits(
    parsedProject.workingEdits,
    'Legacy project working edit settings',
  );
  const pending = migratePendingMerge(
    parsedProject.pendingMerge,
    conversion.repository,
    workingEdits,
    conversion.legacyRevisionMap,
  );

  const codecDependencies: VerifiedProjectCodecDependencies = {
    ...(dependencies.digest ? { digest: dependencies.digest } : {}),
    ...(dependencies.validateDimensions
      ? { validateDimensions: dependencies.validateDimensions }
      : {}),
  };
  const projectV6Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 6,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
    sourceName: sourceName.canonical,
    sourceDataUrl: parsedProject.sourceDataUrl,
    sourceHash,
    repository: conversion.repository,
    workingEdits,
    stashes: [],
    ...(pending.pendingMerge ? { pendingMerge: pending.pendingMerge } : {}),
  } as unknown as CanonicalObject);
  const projectV7Migration = await migrateVerifiedProjectV6(projectV6Text, codecDependencies);
  const verifiedProject: VerifiedImageProjectFile = projectV7Migration.parsedProject;
  const verifiedProjectText = projectV7Migration.verifiedProjectText;
  const requireFinalRevisionId = (schema4Id: RevisionId): RevisionId => {
    const mapped = projectV7Migration.revisionIdMap[schema4Id];
    if (!mapped) {
      throw new Error(`Legacy migration is missing the final revision mapping for ${schema4Id}.`);
    }
    return mapped;
  };
  const requireFinalSnapshotId = (schema4Id: SnapshotId): SnapshotId => {
    const mapped = projectV7Migration.snapshotIdMap[schema4Id];
    if (!mapped) {
      throw new Error(`Legacy migration is missing the final snapshot mapping for ${schema4Id}.`);
    }
    return mapped;
  };
  const legacyRevisionMap = Object.fromEntries(
    Object.entries(conversion.legacyRevisionMap).map(([legacyId, schema4Id]) => [
      legacyId,
      requireFinalRevisionId(schema4Id),
    ]),
  ) as Record<LegacyRevisionId, RevisionId>;
  const legacySnapshotMap = Object.fromEntries(
    Object.entries(conversion.legacySnapshotMap).map(([legacyId, schema4Id]) => [
      legacyId,
      requireFinalSnapshotId(schema4Id),
    ]),
  ) as Record<LegacyRevisionId, SnapshotId>;
  const revisionMappings = conversion.revisionMappings.map((mapping) => ({
    ...mapping,
    verifiedRevisionId: requireFinalRevisionId(mapping.verifiedRevisionId),
    verifiedSnapshotId: requireFinalSnapshotId(mapping.verifiedSnapshotId),
  }));
  const mapPendingProvenance = (
    provenance: LegacyPendingRevisionProvenance | null,
  ): LegacyPendingRevisionProvenance | null =>
    provenance
      ? {
          legacyRevisionId: provenance.legacyRevisionId,
          verifiedRevisionId: requireFinalRevisionId(provenance.verifiedRevisionId),
        }
      : null;
  const pendingProvenance: LegacyPendingMergeProvenance = {
    ...pending.provenance,
    expectedCurrent: mapPendingProvenance(pending.provenance.expectedCurrent),
    expectedIncoming: mapPendingProvenance(pending.provenance.expectedIncoming),
    expectedBase: mapPendingProvenance(pending.provenance.expectedBase),
  };

  const report = copyMigrationReport({
    format: LEGACY_MIGRATION_REPORT_FORMAT,
    version: LEGACY_MIGRATION_REPORT_VERSION,
    migrationContract: LEGACY_MIGRATION_CONTRACT,
    sourceProjectSha256,
    sourceProjectFormat: VERIFIED_PROJECT_FORMAT,
    sourceProjectVersion: 1,
    targetProjectFormat: VERIFIED_PROJECT_FORMAT,
    targetProjectVersion: VERIFIED_PROJECT_VERSION,
    targetEditSchemaVersion: EDIT_SCHEMA_VERSION,
    targetRendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    sourceName,
    topologicalLegacyRevisionIds: [...graph.topologicalRevisionIds],
    revisionMappings,
    metadataNormalizations: conversion.metadataNormalizations,
    pendingMerge: pendingProvenance,
    cropDefaulting: LEGACY_CROP_DEFAULTING_STATEMENT,
    resizeDefaulting: LEGACY_RESIZE_DEFAULTING_STATEMENT,
    levelsDefaulting: PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
    channelGainsDefaulting: PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
    warnings: [],
  });
  const reportText = serializeLegacyMigrationReport(report);

  return {
    verifiedProject,
    verifiedProjectText,
    verifiedProjectFilename: verifiedProjectFilename(sourceName.canonical),
    report,
    reportText,
    reportFilename: migrationReportFilename(sourceName.canonical),
    legacyRevisionMap: { ...legacyRevisionMap },
    legacySnapshotMap: { ...legacySnapshotMap },
  };
};
