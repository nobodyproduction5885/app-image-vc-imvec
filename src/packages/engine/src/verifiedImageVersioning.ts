import {
  DEFAULT_EDITS,
  EDIT_SETTING_KEYS,
  SCALAR_EDIT_SETTING_KEYS,
  copyChannelGainsEditSettings,
  copyCropEditSettings,
  copyLevelsEditSettings,
  copyResizeEditSettings,
  channelGainsEditSettingsEqual,
  cropEditSettingsEqual,
  isChannelGainsEditSettings,
  isCropEditSettings,
  isEditSettings,
  isEditSettingValue,
  isLevelsEditSettings,
  levelsEditSettingsEqual,
  resizeEditSettingsEqual,
  validateResizeEditSettings,
  type CropEditDifference,
  type CropEditSettings,
  type CropImageMergeResolution,
  type ChannelGainsEditDifference,
  type ChannelGainsEditSettings,
  type ChannelGainsImageMergeResolution,
  type EditSettings,
  type ImageMergeResolution,
  type LevelsEditDifference,
  type LevelsEditSettings,
  type LevelsImageMergeResolution,
  type ResizeEditDifference,
  type ResizeEditSettings,
  type ResizeImageMergeResolution,
  type ScalarEditSettingKey,
} from './imageVersioning.js';
import {
  buildRevisionIdentityContent,
  buildSnapshotIdentityContent,
  canonicalRevisionIdentity,
  canonicalSnapshotIdentity,
  computeRevisionId,
  computeSnapshotId,
  EDIT_SCHEMA_VERSION,
  parseRevisionId,
  parseSnapshotId,
  REVISION_IDENTITY_VERSION,
  RevisionIdentityCollisionGuard,
  type RevisionId,
  type Sha256Digest,
  type SnapshotId,
  SnapshotIdentityCollisionGuard,
  verifyRevisionId,
  verifySnapshotId,
} from './revisionIdentity.js';
import { IMAGE_EDIT_SEMANTICS_VERSION } from './rgbaEdits.js';
import { parseHash, type Hash } from './types.js';

export const VERIFIED_REPOSITORY_VERSION = 1 as const;

export interface VerifiedImageSnapshot {
  id: SnapshotId;
  edits: EditSettings;
}

export interface VerifiedImageRevision {
  id: RevisionId;
  snapshotId: SnapshotId;
  parentId: RevisionId | null;
  mergeParentId: RevisionId | null;
  message: string;
  createdAt: string;
}

export interface VerifiedImageRepositoryState {
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: Hash;
  currentBranch: string;
  branches: Record<string, RevisionId>;
  snapshots: Record<string, VerifiedImageSnapshot>;
  revisions: Record<string, VerifiedImageRevision>;
}

export interface VerifiedRepositoryDependencies {
  digest?: Sha256Digest;
}

export interface CreateVerifiedImageRepositoryInput extends VerifiedRepositoryDependencies {
  sourceHash: string;
  sourceName: string;
  now?: number;
}

export interface VerifiedImageBranchDifference {
  key: ScalarEditSettingKey;
  base: number;
  current: number;
  incoming: number;
}

export interface VerifiedImageBranchComparison {
  currentBranch: string;
  incomingBranch: string;
  baseRevisionId: RevisionId;
  currentRevisionId: RevisionId;
  incomingRevisionId: RevisionId;
  differences: VerifiedImageBranchDifference[];
  cropDifference: CropEditDifference | null;
  resizeDifference: ResizeEditDifference | null;
  levelsDifference: LevelsEditDifference | null;
  channelGainsDifference: ChannelGainsEditDifference | null;
}

export interface VerifiedImageMergePreview extends VerifiedImageBranchComparison {
  mergedEdits: EditSettings;
  conflicts: VerifiedImageBranchDifference[];
  cropConflict: CropEditDifference | null;
  resizeConflict: ResizeEditDifference | null;
  levelsConflict: LevelsEditDifference | null;
  channelGainsConflict: ChannelGainsEditDifference | null;
}

export interface VerifiedPendingImageMerge {
  currentBranch: string;
  incomingBranch: string;
  expectedCurrentRevisionId: RevisionId;
  expectedIncomingRevisionId: RevisionId;
  expectedBaseRevisionId: RevisionId;
  resolutions: Partial<Record<ScalarEditSettingKey, ImageMergeResolution>>;
  cropResolution: CropImageMergeResolution | null;
  resizeResolution: ResizeImageMergeResolution | null;
  levelsResolution: LevelsImageMergeResolution | null;
  channelGainsResolution: ChannelGainsImageMergeResolution | null;
}

export interface VerifiedRestoredPendingImageMerge {
  pendingMerge: VerifiedPendingImageMerge;
  preview: VerifiedImageMergePreview;
  workingEdits: EditSettings;
  unresolvedConflicts: VerifiedImageBranchDifference[];
  unresolvedCropConflict: CropEditDifference | null;
  unresolvedResizeConflict: ResizeEditDifference | null;
  unresolvedLevelsConflict: LevelsEditDifference | null;
  unresolvedChannelGainsConflict: ChannelGainsEditDifference | null;
}

const BRANCH_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/;
const STATE_KEYS = [
  'repositoryVersion',
  'identityVersion',
  'editSchemaVersion',
  'rendererSemanticsVersion',
  'sourceHash',
  'currentBranch',
  'branches',
  'snapshots',
  'revisions',
] as const;
const SNAPSHOT_KEYS = ['id', 'edits'] as const;
const REVISION_KEYS = [
  'id',
  'snapshotId',
  'parentId',
  'mergeParentId',
  'message',
  'createdAt',
] as const;
const PENDING_MERGE_KEYS = [
  'currentBranch',
  'incomingBranch',
  'expectedCurrentRevisionId',
  'expectedIncomingRevisionId',
  'expectedBaseRevisionId',
  'resolutions',
  'cropResolution',
  'resizeResolution',
  'levelsResolution',
  'channelGainsResolution',
] as const;
const RESOLUTION_KEYS = ['choice', 'value'] as const;
const CROP_EDIT_KEYS = ['cropEnabled', 'cropX', 'cropY', 'cropWidth', 'cropHeight'] as const;
const RESIZE_EDIT_KEYS = ['resizeEnabled', 'resizeWidth', 'resizeHeight'] as const;
const LEVELS_EDIT_KEYS = [
  'levelsEnabled',
  'inputBlack',
  'inputWhite',
  'outputBlack',
  'outputWhite',
] as const;
const CHANNEL_GAINS_EDIT_KEYS = [
  'channelGainsEnabled',
  'redGain',
  'greenGain',
  'blueGain',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOwn = (record: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const ownValue = <T>(record: Record<string, T>, key: string): T | undefined =>
  hasOwn(record, key) ? record[key] : undefined;

const assertExactKeys = (
  record: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void => {
  const allowedKeys = new Set(allowed);
  const unexpected = Object.keys(record).filter((key) => !allowedKeys.has(key));
  const missing = allowed.filter((key) => !hasOwn(record, key));
  if (unexpected.length > 0 || missing.length > 0) {
    const details = [
      unexpected.length > 0 ? `unexpected: ${unexpected.join(', ')}` : '',
      missing.length > 0 ? `missing: ${missing.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('; ');
    throw new Error(`${label} fields are invalid (${details}).`);
  }
};

const copyEdits = (edits: EditSettings): EditSettings => ({
  cropEnabled: edits.cropEnabled,
  cropX: edits.cropX,
  cropY: edits.cropY,
  cropWidth: edits.cropWidth,
  cropHeight: edits.cropHeight,
  resizeEnabled: edits.resizeEnabled,
  resizeWidth: edits.resizeWidth,
  resizeHeight: edits.resizeHeight,
  levelsEnabled: edits.levelsEnabled,
  inputBlack: edits.inputBlack,
  inputWhite: edits.inputWhite,
  outputBlack: edits.outputBlack,
  outputWhite: edits.outputWhite,
  channelGainsEnabled: edits.channelGainsEnabled,
  redGain: edits.redGain,
  greenGain: edits.greenGain,
  blueGain: edits.blueGain,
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

const assignEditValue = (edits: EditSettings, key: ScalarEditSettingKey, value: number): void => {
  (edits as unknown as Record<ScalarEditSettingKey, number>)[key] = value;
};

const assignCropEditSettings = (edits: EditSettings, crop: CropEditSettings): void => {
  const target = edits as unknown as Record<(typeof CROP_EDIT_KEYS)[number], number>;
  for (const key of CROP_EDIT_KEYS) target[key] = crop[key];
};

const assignResizeEditSettings = (edits: EditSettings, resize: ResizeEditSettings): void => {
  const target = edits as unknown as Record<(typeof RESIZE_EDIT_KEYS)[number], number>;
  for (const key of RESIZE_EDIT_KEYS) target[key] = resize[key];
};

const assignLevelsEditSettings = (edits: EditSettings, levels: LevelsEditSettings): void => {
  const target = edits as unknown as Record<(typeof LEVELS_EDIT_KEYS)[number], number>;
  for (const key of LEVELS_EDIT_KEYS) target[key] = levels[key];
};

const assignChannelGainsEditSettings = (
  edits: EditSettings,
  gains: ChannelGainsEditSettings,
): void => {
  const target = edits as unknown as Record<(typeof CHANNEL_GAINS_EDIT_KEYS)[number], number>;
  for (const key of CHANNEL_GAINS_EDIT_KEYS) target[key] = gains[key];
};

const editsEqual = (left: EditSettings, right: EditSettings): boolean =>
  EDIT_SETTING_KEYS.every((key) => left[key] === right[key]);

const isExactEditSettings = (value: unknown): value is EditSettings =>
  isRecord(value) &&
  Object.keys(value).length === EDIT_SETTING_KEYS.length &&
  EDIT_SETTING_KEYS.every((key) => hasOwn(value, key)) &&
  isEditSettings(value);

const copySnapshot = (snapshot: VerifiedImageSnapshot): VerifiedImageSnapshot => ({
  id: snapshot.id,
  edits: copyEdits(snapshot.edits),
});

const copyRevision = (revision: VerifiedImageRevision): VerifiedImageRevision => ({
  id: revision.id,
  snapshotId: revision.snapshotId,
  parentId: revision.parentId,
  mergeParentId: revision.mergeParentId,
  message: revision.message,
  createdAt: revision.createdAt,
});

const copyBranches = (branches: Record<string, RevisionId>): Record<string, RevisionId> =>
  Object.fromEntries(Object.entries(branches)) as Record<string, RevisionId>;

const copySnapshots = (
  snapshots: Record<string, VerifiedImageSnapshot>,
): Record<string, VerifiedImageSnapshot> =>
  Object.fromEntries(
    Object.entries(snapshots).map(([id, snapshot]) => [id, copySnapshot(snapshot)]),
  );

const copyRevisions = (
  revisions: Record<string, VerifiedImageRevision>,
): Record<string, VerifiedImageRevision> =>
  Object.fromEntries(
    Object.entries(revisions).map(([id, revision]) => [id, copyRevision(revision)]),
  );

const copyRepository = (state: VerifiedImageRepositoryState): VerifiedImageRepositoryState => ({
  repositoryVersion: state.repositoryVersion,
  identityVersion: state.identityVersion,
  editSchemaVersion: state.editSchemaVersion,
  rendererSemanticsVersion: state.rendererSemanticsVersion,
  sourceHash: state.sourceHash,
  currentBranch: state.currentBranch,
  branches: copyBranches(state.branches),
  snapshots: copySnapshots(state.snapshots),
  revisions: copyRevisions(state.revisions),
});

const normalizeBranchName = (rawName: string): string => {
  if (typeof rawName !== 'string') {
    throw new Error('Branch name must be a string.');
  }
  const name = rawName.trim();
  if (!BRANCH_NAME_PATTERN.test(name)) {
    throw new Error(
      'Branch names may contain letters, numbers, dots, underscores, slashes, and hyphens.',
    );
  }
  return name;
};

export const parseVerifiedBranchName = (value: unknown): string => {
  if (typeof value !== 'string') {
    throw new Error('Stored branch name must be a string.');
  }
  const normalized = normalizeBranchName(value);
  if (normalized !== value) {
    throw new Error(`Stored branch name must already be normalized: ${value}.`);
  }
  return value;
};

const canonicalSourceName = (sourceName: string): string => {
  if (typeof sourceName !== 'string') {
    throw new Error('Source name must be a string.');
  }
  const normalized = sourceName.trim().normalize('NFC');
  if (normalized.length === 0) {
    throw new Error('Source name must not be empty or whitespace-only.');
  }
  if (normalized !== sourceName) {
    throw new Error('Source name must already be trimmed and NFC-normalized.');
  }
  return sourceName;
};

const canonicalTimestamp = (now: number): string => {
  if (typeof now !== 'number' || !Number.isSafeInteger(now)) {
    throw new Error('Revision time must be a safe epoch-millisecond integer.');
  }
  try {
    return new Date(now).toISOString();
  } catch (cause) {
    throw new Error('Revision time is outside the supported Date range.', { cause });
  }
};

const snapshotIdentityInput = (
  state: Pick<
    VerifiedImageRepositoryState,
    'identityVersion' | 'sourceHash' | 'editSchemaVersion' | 'rendererSemanticsVersion'
  >,
  edits: EditSettings,
) => ({
  identityVersion: state.identityVersion,
  sourceHash: state.sourceHash,
  editSchemaVersion: state.editSchemaVersion,
  rendererSemanticsVersion: state.rendererSemanticsVersion,
  edits,
});

const revisionIdentityInput = (
  state: Pick<VerifiedImageRepositoryState, 'identityVersion'>,
  revision: Omit<VerifiedImageRevision, 'id'>,
) => ({
  identityVersion: state.identityVersion,
  snapshotId: revision.snapshotId,
  parentId: revision.parentId,
  mergeParentId: revision.mergeParentId,
  message: revision.message,
  createdAt: revision.createdAt,
});

const computeSnapshot = async (
  input: Parameters<typeof computeSnapshotId>[0],
  dependencies: VerifiedRepositoryDependencies,
): Promise<SnapshotId> =>
  dependencies.digest ? computeSnapshotId(input, dependencies.digest) : computeSnapshotId(input);

const computeRevision = async (
  input: Parameters<typeof computeRevisionId>[0],
  dependencies: VerifiedRepositoryDependencies,
): Promise<RevisionId> =>
  dependencies.digest ? computeRevisionId(input, dependencies.digest) : computeRevisionId(input);

const verifySnapshot = async (
  expected: SnapshotId,
  input: Parameters<typeof verifySnapshotId>[1],
  dependencies: VerifiedRepositoryDependencies,
): Promise<SnapshotId> =>
  dependencies.digest
    ? verifySnapshotId(expected, input, dependencies.digest)
    : verifySnapshotId(expected, input);

const verifyRevision = async (
  expected: RevisionId,
  input: Parameters<typeof verifyRevisionId>[1],
  dependencies: VerifiedRepositoryDependencies,
): Promise<RevisionId> =>
  dependencies.digest
    ? verifyRevisionId(expected, input, dependencies.digest)
    : verifyRevisionId(expected, input);

const requireRevision = (
  state: VerifiedImageRepositoryState,
  revisionId: RevisionId | string,
): VerifiedImageRevision => {
  const parsed = parseRevisionId(revisionId);
  const revision = ownValue(state.revisions, parsed);
  if (!revision) throw new Error(`Unknown verified revision: ${parsed}.`);
  return revision;
};

const requireSnapshot = (
  state: VerifiedImageRepositoryState,
  snapshotId: SnapshotId | string,
): VerifiedImageSnapshot => {
  const parsed = parseSnapshotId(snapshotId);
  const snapshot = ownValue(state.snapshots, parsed);
  if (!snapshot) throw new Error(`Unknown verified snapshot: ${parsed}.`);
  return snapshot;
};

const requireBranchHead = (
  state: VerifiedImageRepositoryState,
  branch: string,
): VerifiedImageRevision => {
  const head = ownValue(state.branches, branch);
  if (!head) throw new Error(`Unknown verified branch: ${branch}.`);
  return requireRevision(state, head);
};

const revisionParents = (revision: VerifiedImageRevision): RevisionId[] => {
  const parents: RevisionId[] = [];
  if (revision.parentId) parents.push(revision.parentId);
  if (revision.mergeParentId) parents.push(revision.mergeParentId);
  return parents;
};

const ancestorDistances = (
  state: VerifiedImageRepositoryState,
  revisionId: RevisionId,
): Map<RevisionId, number> => {
  const distances = new Map<RevisionId, number>();
  const queue: Array<{ id: RevisionId; distance: number }> = [{ id: revisionId, distance: 0 }];

  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const existing = distances.get(next.id);
    if (existing !== undefined && existing <= next.distance) continue;
    distances.set(next.id, next.distance);
    for (const parentId of revisionParents(requireRevision(state, next.id))) {
      queue.push({ id: parentId, distance: next.distance + 1 });
    }
  }
  return distances;
};

const isScalarEditSettingKey = (value: string): value is ScalarEditSettingKey =>
  SCALAR_EDIT_SETTING_KEYS.some((key) => key === value);

const snapshotCollisionGuard = (
  state: VerifiedImageRepositoryState,
): SnapshotIdentityCollisionGuard => {
  const guard = new SnapshotIdentityCollisionGuard();
  for (const snapshot of Object.values(state.snapshots)) {
    const identity = snapshotIdentityInput(state, snapshot.edits);
    guard.record(snapshot.id, canonicalSnapshotIdentity(identity));
  }
  return guard;
};

const revisionCollisionGuard = (
  state: VerifiedImageRepositoryState,
): RevisionIdentityCollisionGuard => {
  const guard = new RevisionIdentityCollisionGuard();
  for (const revision of Object.values(state.revisions)) {
    const identity = revisionIdentityInput(state, revision);
    guard.record(revision.id, canonicalRevisionIdentity(identity));
  }
  return guard;
};

const resolveSnapshot = async (
  state: VerifiedImageRepositoryState,
  edits: EditSettings,
  dependencies: VerifiedRepositoryDependencies,
): Promise<{
  snapshot: VerifiedImageSnapshot;
  snapshots: Record<string, VerifiedImageSnapshot>;
}> => {
  if (!isExactEditSettings(edits)) {
    throw new Error('Verified snapshot edit settings are outside the supported ranges.');
  }
  const identity = snapshotIdentityInput(state, edits);
  buildSnapshotIdentityContent(identity);
  const id = await computeSnapshot(identity, dependencies);
  const canonicalIdentity = canonicalSnapshotIdentity(identity);
  snapshotCollisionGuard(state).record(id, canonicalIdentity);

  const existing = ownValue(state.snapshots, id);
  if (existing) {
    if (!editsEqual(existing.edits, edits)) {
      throw new Error(`Snapshot collision/integrity failure for ${id}.`);
    }
    return { snapshot: existing, snapshots: state.snapshots };
  }

  const snapshot: VerifiedImageSnapshot = { id, edits: copyEdits(edits) };
  return {
    snapshot,
    snapshots: { ...state.snapshots, [id]: snapshot },
  };
};

const resolveRevision = async (
  state: VerifiedImageRepositoryState,
  revisionWithoutId: Omit<VerifiedImageRevision, 'id'>,
  dependencies: VerifiedRepositoryDependencies,
): Promise<{
  revision: VerifiedImageRevision;
  revisions: Record<string, VerifiedImageRevision>;
}> => {
  const identity = revisionIdentityInput(state, revisionWithoutId);
  buildRevisionIdentityContent(identity);
  const id = await computeRevision(identity, dependencies);
  const canonicalIdentity = canonicalRevisionIdentity(identity);
  revisionCollisionGuard(state).record(id, canonicalIdentity);

  const existing = ownValue(state.revisions, id);
  if (existing) {
    if (canonicalRevisionIdentity(revisionIdentityInput(state, existing)) !== canonicalIdentity) {
      throw new Error(`Revision collision/integrity failure for ${id}.`);
    }
    return { revision: existing, revisions: state.revisions };
  }

  const revision: VerifiedImageRevision = { id, ...revisionWithoutId };
  return {
    revision,
    revisions: { ...state.revisions, [id]: revision },
  };
};

export const createVerifiedImageRepository = async (
  input: CreateVerifiedImageRepositoryInput,
): Promise<VerifiedImageRepositoryState> => {
  const sourceHash = parseHash(input.sourceHash);
  const sourceName = canonicalSourceName(input.sourceName);
  const createdAt = canonicalTimestamp(input.now ?? Date.now());
  const contract = {
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
  } as const;
  const snapshotInput = snapshotIdentityInput(contract, DEFAULT_EDITS);
  const snapshotId = await computeSnapshot(snapshotInput, input);
  const snapshot: VerifiedImageSnapshot = {
    id: snapshotId,
    edits: copyEdits(DEFAULT_EDITS),
  };
  const revisionWithoutId: Omit<VerifiedImageRevision, 'id'> = {
    snapshotId,
    parentId: null,
    mergeParentId: null,
    message: `Import ${sourceName}`,
    createdAt,
  };
  buildRevisionIdentityContent(revisionIdentityInput(contract, revisionWithoutId));
  const revisionId = await computeRevision(
    revisionIdentityInput(contract, revisionWithoutId),
    input,
  );
  const revision: VerifiedImageRevision = { id: revisionId, ...revisionWithoutId };

  return {
    ...contract,
    currentBranch: 'main',
    branches: { main: revisionId },
    snapshots: { [snapshotId]: snapshot },
    revisions: { [revisionId]: revision },
  };
};

/**
 * Commit and merge operations always reverify the complete input graph before
 * deriving new identities. Synchronous branch/history helpers accept only a
 * state returned by creation, verification, or another verified operation.
 */
export const commitVerifiedImageRevision = async (
  state: VerifiedImageRepositoryState,
  edits: EditSettings,
  rawMessage: string,
  now: number = Date.now(),
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageRepositoryState> => {
  const verified = await verifyVerifiedImageRepositoryState(state, dependencies);
  const parent = requireBranchHead(verified, verified.currentBranch);
  const { snapshot, snapshots } = await resolveSnapshot(verified, edits, dependencies);
  const revisionWithoutId: Omit<VerifiedImageRevision, 'id'> = {
    snapshotId: snapshot.id,
    parentId: parent.id,
    mergeParentId: null,
    message: rawMessage,
    createdAt: canonicalTimestamp(now),
  };
  const resolved = await resolveRevision(
    { ...verified, snapshots },
    revisionWithoutId,
    dependencies,
  );

  return {
    ...verified,
    branches: {
      ...verified.branches,
      [verified.currentBranch]: resolved.revision.id,
    },
    snapshots,
    revisions: resolved.revisions,
  };
};

export const createVerifiedImageBranch = (
  state: VerifiedImageRepositoryState,
  rawName: string,
  fromRevisionId?: RevisionId | string,
): VerifiedImageRepositoryState => {
  const name = normalizeBranchName(rawName);
  if (hasOwn(state.branches, name)) throw new Error(`Branch already exists: ${name}.`);
  const baseId =
    fromRevisionId === undefined
      ? ownValue(state.branches, state.currentBranch)
      : parseRevisionId(fromRevisionId);
  if (!baseId) throw new Error('The current branch has no verified revision to branch from.');
  requireRevision(state, baseId);

  return {
    ...state,
    currentBranch: name,
    branches: { ...state.branches, [name]: baseId },
  };
};

export const checkoutVerifiedImageBranch = (
  state: VerifiedImageRepositoryState,
  rawBranch: string,
): VerifiedImageRepositoryState => {
  const branch = normalizeBranchName(rawBranch);
  requireBranchHead(state, branch);
  return { ...state, currentBranch: branch };
};

export const renameVerifiedImageBranch = (
  state: VerifiedImageRepositoryState,
  rawBranch: string,
  rawNewName: string,
): VerifiedImageRepositoryState => {
  const branch = normalizeBranchName(rawBranch);
  const newName = normalizeBranchName(rawNewName);
  const head = ownValue(state.branches, branch);
  if (!head) throw new Error(`Unknown verified branch: ${branch}.`);
  if (hasOwn(state.branches, newName)) throw new Error(`Branch already exists: ${newName}.`);

  const branches = Object.fromEntries(
    Object.entries(state.branches).map(([name, revisionId]) => [
      name === branch ? newName : name,
      revisionId,
    ]),
  ) as Record<string, RevisionId>;

  return {
    ...state,
    currentBranch: state.currentBranch === branch ? newName : state.currentBranch,
    branches,
  };
};

export const getVerifiedCurrentRevision = (
  state: VerifiedImageRepositoryState,
): VerifiedImageRevision => copyRevision(requireBranchHead(state, state.currentBranch));

export const getVerifiedCurrentSnapshot = (
  state: VerifiedImageRepositoryState,
): VerifiedImageSnapshot =>
  copySnapshot(requireSnapshot(state, requireBranchHead(state, state.currentBranch).snapshotId));

export const restoreVerifiedImageRevisionToWorkingEdits = (
  state: VerifiedImageRepositoryState,
  revisionId: RevisionId | string,
): EditSettings =>
  copyEdits(requireSnapshot(state, requireRevision(state, revisionId).snapshotId).edits);

export const getVerifiedBranchHistory = (
  state: VerifiedImageRepositoryState,
  rawBranch: string = state.currentBranch,
): VerifiedImageRevision[] => {
  const branch = normalizeBranchName(rawBranch);
  const head = ownValue(state.branches, branch);
  if (!head) return [];

  const result: VerifiedImageRevision[] = [];
  const visited = new Set<RevisionId>();
  let cursor: RevisionId | null = head;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const revision = requireRevision(state, cursor);
    result.push(copyRevision(revision));
    cursor = revision.parentId;
  }
  return result;
};

export const findVerifiedCommonImageAncestor = (
  state: VerifiedImageRepositoryState,
  leftRevisionId: RevisionId | string,
  rightRevisionId: RevisionId | string,
): VerifiedImageRevision | null => {
  const left = parseRevisionId(leftRevisionId);
  const right = parseRevisionId(rightRevisionId);
  requireRevision(state, left);
  requireRevision(state, right);
  const leftDistances = ancestorDistances(state, left);
  const rightDistances = ancestorDistances(state, right);
  let best: { id: RevisionId; maximumDistance: number; totalDistance: number } | null = null;

  for (const [id, leftDistance] of leftDistances) {
    const rightDistance = rightDistances.get(id);
    if (rightDistance === undefined) continue;
    const candidate = {
      id,
      maximumDistance: Math.max(leftDistance, rightDistance),
      totalDistance: leftDistance + rightDistance,
    };
    if (
      !best ||
      candidate.maximumDistance < best.maximumDistance ||
      (candidate.maximumDistance === best.maximumDistance &&
        candidate.totalDistance < best.totalDistance) ||
      (candidate.maximumDistance === best.maximumDistance &&
        candidate.totalDistance === best.totalDistance &&
        candidate.id < best.id)
    ) {
      best = candidate;
    }
  }
  return best ? copyRevision(requireRevision(state, best.id)) : null;
};

export const compareVerifiedImageBranches = (
  state: VerifiedImageRepositoryState,
  incomingBranch: string,
  currentBranch: string = state.currentBranch,
): VerifiedImageBranchComparison => {
  const normalizedCurrentBranch = normalizeBranchName(currentBranch);
  const normalizedIncomingBranch = normalizeBranchName(incomingBranch);
  const current = requireBranchHead(state, normalizedCurrentBranch);
  const incoming = requireBranchHead(state, normalizedIncomingBranch);
  const base = findVerifiedCommonImageAncestor(state, current.id, incoming.id);
  if (!base) {
    throw new Error(
      `Branches ${normalizedCurrentBranch} and ${normalizedIncomingBranch} have no common ancestor.`,
    );
  }
  const baseEdits = requireSnapshot(state, base.snapshotId).edits;
  const currentEdits = requireSnapshot(state, current.snapshotId).edits;
  const incomingEdits = requireSnapshot(state, incoming.snapshotId).edits;
  const differences = SCALAR_EDIT_SETTING_KEYS.flatMap((key): VerifiedImageBranchDifference[] =>
    currentEdits[key] === incomingEdits[key]
      ? []
      : [
          {
            key,
            base: baseEdits[key],
            current: currentEdits[key],
            incoming: incomingEdits[key],
          },
        ],
  );
  const baseCrop = copyCropEditSettings(baseEdits);
  const currentCrop = copyCropEditSettings(currentEdits);
  const incomingCrop = copyCropEditSettings(incomingEdits);
  const cropDifference = cropEditSettingsEqual(currentCrop, incomingCrop)
    ? null
    : { base: baseCrop, current: currentCrop, incoming: incomingCrop };
  const baseResize = copyResizeEditSettings(baseEdits);
  const currentResize = copyResizeEditSettings(currentEdits);
  const incomingResize = copyResizeEditSettings(incomingEdits);
  const resizeDifference = resizeEditSettingsEqual(currentResize, incomingResize)
    ? null
    : { base: baseResize, current: currentResize, incoming: incomingResize };
  const baseLevels = copyLevelsEditSettings(baseEdits);
  const currentLevels = copyLevelsEditSettings(currentEdits);
  const incomingLevels = copyLevelsEditSettings(incomingEdits);
  const levelsDifference = levelsEditSettingsEqual(currentLevels, incomingLevels)
    ? null
    : { base: baseLevels, current: currentLevels, incoming: incomingLevels };
  const baseChannelGains = copyChannelGainsEditSettings(baseEdits);
  const currentChannelGains = copyChannelGainsEditSettings(currentEdits);
  const incomingChannelGains = copyChannelGainsEditSettings(incomingEdits);
  const channelGainsDifference = channelGainsEditSettingsEqual(
    currentChannelGains,
    incomingChannelGains,
  )
    ? null
    : {
        base: baseChannelGains,
        current: currentChannelGains,
        incoming: incomingChannelGains,
      };

  return {
    currentBranch: normalizedCurrentBranch,
    incomingBranch: normalizedIncomingBranch,
    baseRevisionId: base.id,
    currentRevisionId: current.id,
    incomingRevisionId: incoming.id,
    differences,
    cropDifference,
    resizeDifference,
    levelsDifference,
    channelGainsDifference,
  };
};

export const previewVerifiedImageBranchMerge = (
  state: VerifiedImageRepositoryState,
  incomingBranch: string,
): VerifiedImageMergePreview => {
  if (incomingBranch === state.currentBranch) {
    throw new Error('Choose a different branch to merge.');
  }
  const comparison = compareVerifiedImageBranches(state, incomingBranch);
  const baseEdits = requireSnapshot(
    state,
    requireRevision(state, comparison.baseRevisionId).snapshotId,
  ).edits;
  const currentEdits = requireSnapshot(
    state,
    requireRevision(state, comparison.currentRevisionId).snapshotId,
  ).edits;
  const incomingEdits = requireSnapshot(
    state,
    requireRevision(state, comparison.incomingRevisionId).snapshotId,
  ).edits;
  const mergedEdits = copyEdits(currentEdits);
  const conflicts: VerifiedImageBranchDifference[] = [];

  for (const difference of comparison.differences) {
    const { key } = difference;
    if (currentEdits[key] === baseEdits[key]) {
      assignEditValue(mergedEdits, key, incomingEdits[key]);
    } else if (incomingEdits[key] !== baseEdits[key] && incomingEdits[key] !== currentEdits[key]) {
      conflicts.push(difference);
    }
  }
  let cropConflict: CropEditDifference | null = null;
  if (comparison.cropDifference) {
    const {
      base: baseCrop,
      current: currentCrop,
      incoming: incomingCrop,
    } = comparison.cropDifference;
    if (cropEditSettingsEqual(currentCrop, baseCrop)) {
      assignCropEditSettings(mergedEdits, incomingCrop);
    } else if (
      !cropEditSettingsEqual(incomingCrop, baseCrop) &&
      !cropEditSettingsEqual(incomingCrop, currentCrop)
    ) {
      cropConflict = {
        base: copyCropEditSettings(baseCrop),
        current: copyCropEditSettings(currentCrop),
        incoming: copyCropEditSettings(incomingCrop),
      };
    }
  }
  let resizeConflict: ResizeEditDifference | null = null;
  if (comparison.resizeDifference) {
    const {
      base: baseResize,
      current: currentResize,
      incoming: incomingResize,
    } = comparison.resizeDifference;
    if (resizeEditSettingsEqual(currentResize, baseResize)) {
      assignResizeEditSettings(mergedEdits, incomingResize);
    } else if (
      !resizeEditSettingsEqual(incomingResize, baseResize) &&
      !resizeEditSettingsEqual(incomingResize, currentResize)
    ) {
      resizeConflict = {
        base: copyResizeEditSettings(baseResize),
        current: copyResizeEditSettings(currentResize),
        incoming: copyResizeEditSettings(incomingResize),
      };
    }
  }
  let levelsConflict: LevelsEditDifference | null = null;
  if (comparison.levelsDifference) {
    const { base, current, incoming } = comparison.levelsDifference;
    if (levelsEditSettingsEqual(current, base)) {
      assignLevelsEditSettings(mergedEdits, incoming);
    } else if (
      !levelsEditSettingsEqual(incoming, base) &&
      !levelsEditSettingsEqual(incoming, current)
    ) {
      levelsConflict = {
        base: copyLevelsEditSettings(base),
        current: copyLevelsEditSettings(current),
        incoming: copyLevelsEditSettings(incoming),
      };
    }
  }
  let channelGainsConflict: ChannelGainsEditDifference | null = null;
  if (comparison.channelGainsDifference) {
    const { base, current, incoming } = comparison.channelGainsDifference;
    if (channelGainsEditSettingsEqual(current, base)) {
      assignChannelGainsEditSettings(mergedEdits, incoming);
    } else if (
      !channelGainsEditSettingsEqual(incoming, base) &&
      !channelGainsEditSettingsEqual(incoming, current)
    ) {
      channelGainsConflict = {
        base: copyChannelGainsEditSettings(base),
        current: copyChannelGainsEditSettings(current),
        incoming: copyChannelGainsEditSettings(incoming),
      };
    }
  }
  return {
    ...comparison,
    mergedEdits,
    conflicts,
    cropConflict,
    resizeConflict,
    levelsConflict,
    channelGainsConflict,
  };
};

export const createVerifiedPendingImageMerge = (
  preview: VerifiedImageMergePreview,
  resolutions: VerifiedPendingImageMerge['resolutions'] = {},
  cropResolution: CropImageMergeResolution | null = null,
  resizeResolution: ResizeImageMergeResolution | null = null,
  levelsResolution: LevelsImageMergeResolution | null = null,
  channelGainsResolution: ChannelGainsImageMergeResolution | null = null,
): VerifiedPendingImageMerge => {
  const conflicts = new Map(preview.conflicts.map((conflict) => [conflict.key, conflict]));
  const copiedResolutions: VerifiedPendingImageMerge['resolutions'] = {};

  for (const [rawKey, resolution] of Object.entries(resolutions)) {
    if (!isScalarEditSettingKey(rawKey) || !resolution) {
      throw new Error(`The verified resolution for ${rawKey} is malformed.`);
    }
    const conflict = conflicts.get(rawKey);
    if (!conflict) {
      throw new Error(`The verified resolution for ${rawKey} is not an actual conflict.`);
    }
    if (
      (resolution.choice !== 'current' &&
        resolution.choice !== 'incoming' &&
        resolution.choice !== 'custom') ||
      !isEditSettingValue(rawKey, resolution.value)
    ) {
      throw new Error(`The verified resolution for ${rawKey} is malformed or out of range.`);
    }
    if (resolution.choice === 'current' && resolution.value !== conflict.current) {
      throw new Error(`The current resolution for ${rawKey} does not match the preview.`);
    }
    if (resolution.choice === 'incoming' && resolution.value !== conflict.incoming) {
      throw new Error(`The incoming resolution for ${rawKey} does not match the preview.`);
    }
    copiedResolutions[rawKey] = { ...resolution };
  }

  let copiedCropResolution: CropImageMergeResolution | null = null;
  if (cropResolution) {
    if (!preview.cropConflict) {
      throw new Error('The verified crop resolution is not an actual conflict.');
    }
    if (
      (cropResolution.choice !== 'current' &&
        cropResolution.choice !== 'incoming' &&
        cropResolution.choice !== 'custom') ||
      !isCropEditSettings(cropResolution.value)
    ) {
      throw new Error('The verified crop resolution is malformed or out of range.');
    }
    if (
      cropResolution.choice === 'current' &&
      !cropEditSettingsEqual(cropResolution.value, preview.cropConflict.current)
    ) {
      throw new Error('The current crop resolution does not match the preview.');
    }
    if (
      cropResolution.choice === 'incoming' &&
      !cropEditSettingsEqual(cropResolution.value, preview.cropConflict.incoming)
    ) {
      throw new Error('The incoming crop resolution does not match the preview.');
    }
    copiedCropResolution = {
      choice: cropResolution.choice,
      value: copyCropEditSettings(cropResolution.value),
    };
  }

  let copiedResizeResolution: ResizeImageMergeResolution | null = null;
  if (resizeResolution) {
    if (!preview.resizeConflict) {
      throw new Error('The verified resize resolution is not an actual conflict.');
    }
    if (
      resizeResolution.choice !== 'current' &&
      resizeResolution.choice !== 'incoming' &&
      resizeResolution.choice !== 'custom'
    ) {
      throw new Error('The verified resize resolution is malformed or out of range.');
    }
    const resizeValue = validateResizeEditSettings(
      resizeResolution.value,
      'The verified resize resolution',
    );
    if (
      resizeResolution.choice === 'current' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.current)
    ) {
      throw new Error('The current resize resolution does not match the preview.');
    }
    if (
      resizeResolution.choice === 'incoming' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.incoming)
    ) {
      throw new Error('The incoming resize resolution does not match the preview.');
    }
    copiedResizeResolution = { choice: resizeResolution.choice, value: resizeValue };
  }

  let copiedLevelsResolution: LevelsImageMergeResolution | null = null;
  if (levelsResolution) {
    if (!preview.levelsConflict) {
      throw new Error('The verified levels resolution is not an actual conflict.');
    }
    if (
      (levelsResolution.choice !== 'current' &&
        levelsResolution.choice !== 'incoming' &&
        levelsResolution.choice !== 'custom') ||
      !isLevelsEditSettings(levelsResolution.value)
    ) {
      throw new Error('The verified levels resolution is malformed or out of range.');
    }
    if (
      levelsResolution.choice === 'current' &&
      !levelsEditSettingsEqual(levelsResolution.value, preview.levelsConflict.current)
    ) {
      throw new Error('The current levels resolution does not match the preview.');
    }
    if (
      levelsResolution.choice === 'incoming' &&
      !levelsEditSettingsEqual(levelsResolution.value, preview.levelsConflict.incoming)
    ) {
      throw new Error('The incoming levels resolution does not match the preview.');
    }
    copiedLevelsResolution = {
      choice: levelsResolution.choice,
      value: copyLevelsEditSettings(levelsResolution.value),
    };
  }

  let copiedChannelGainsResolution: ChannelGainsImageMergeResolution | null = null;
  if (channelGainsResolution) {
    if (!preview.channelGainsConflict) {
      throw new Error('The verified channel-gains resolution is not an actual conflict.');
    }
    if (
      (channelGainsResolution.choice !== 'current' &&
        channelGainsResolution.choice !== 'incoming' &&
        channelGainsResolution.choice !== 'custom') ||
      !isChannelGainsEditSettings(channelGainsResolution.value)
    ) {
      throw new Error('The verified channel-gains resolution is malformed or out of range.');
    }
    if (
      channelGainsResolution.choice === 'current' &&
      !channelGainsEditSettingsEqual(
        channelGainsResolution.value,
        preview.channelGainsConflict.current,
      )
    ) {
      throw new Error('The current channel-gains resolution does not match the preview.');
    }
    if (
      channelGainsResolution.choice === 'incoming' &&
      !channelGainsEditSettingsEqual(
        channelGainsResolution.value,
        preview.channelGainsConflict.incoming,
      )
    ) {
      throw new Error('The incoming channel-gains resolution does not match the preview.');
    }
    copiedChannelGainsResolution = {
      choice: channelGainsResolution.choice,
      value: copyChannelGainsEditSettings(channelGainsResolution.value),
    };
  }

  return {
    currentBranch: preview.currentBranch,
    incomingBranch: preview.incomingBranch,
    expectedCurrentRevisionId: preview.currentRevisionId,
    expectedIncomingRevisionId: preview.incomingRevisionId,
    expectedBaseRevisionId: preview.baseRevisionId,
    resolutions: copiedResolutions,
    cropResolution: copiedCropResolution,
    resizeResolution: copiedResizeResolution,
    levelsResolution: copiedLevelsResolution,
    channelGainsResolution: copiedChannelGainsResolution,
  };
};

export const restoreVerifiedPendingImageMerge = (
  state: VerifiedImageRepositoryState,
  value: unknown,
): VerifiedRestoredPendingImageMerge => {
  if (!isRecord(value)) throw new Error('The verified pending merge is malformed.');
  assertExactKeys(value, PENDING_MERGE_KEYS, 'Verified pending merge');
  const {
    currentBranch,
    incomingBranch,
    expectedCurrentRevisionId: rawCurrentId,
    expectedIncomingRevisionId: rawIncomingId,
    expectedBaseRevisionId: rawBaseId,
    resolutions: rawResolutions,
    cropResolution: rawCropResolution,
    resizeResolution: rawResizeResolution,
    levelsResolution: rawLevelsResolution,
    channelGainsResolution: rawChannelGainsResolution,
  } = value;
  if (
    typeof currentBranch !== 'string' ||
    typeof incomingBranch !== 'string' ||
    !isRecord(rawResolutions) ||
    (rawCropResolution !== null && !isRecord(rawCropResolution)) ||
    (rawResizeResolution !== null && !isRecord(rawResizeResolution)) ||
    (rawLevelsResolution !== null && !isRecord(rawLevelsResolution)) ||
    (rawChannelGainsResolution !== null && !isRecord(rawChannelGainsResolution))
  ) {
    throw new Error('The verified pending merge is malformed.');
  }
  const expectedCurrentRevisionId = parseRevisionId(rawCurrentId);
  const expectedIncomingRevisionId = parseRevisionId(rawIncomingId);
  const expectedBaseRevisionId = parseRevisionId(rawBaseId);
  const normalizedCurrentBranch = parseVerifiedBranchName(currentBranch);
  const normalizedIncomingBranch = parseVerifiedBranchName(incomingBranch);
  if (normalizedCurrentBranch !== state.currentBranch) {
    throw new Error('The verified pending merge current branch does not match the repository.');
  }
  if (normalizedIncomingBranch === normalizedCurrentBranch) {
    throw new Error('A verified pending merge cannot merge a branch into itself.');
  }

  const current = requireBranchHead(state, normalizedCurrentBranch);
  const incoming = requireBranchHead(state, normalizedIncomingBranch);
  if (current.id !== expectedCurrentRevisionId) {
    throw new Error('The current branch head changed after the verified merge preview.');
  }
  if (incoming.id !== expectedIncomingRevisionId) {
    throw new Error('The incoming branch head changed after the verified merge preview.');
  }
  const preview = previewVerifiedImageBranchMerge(state, normalizedIncomingBranch);
  if (preview.baseRevisionId !== expectedBaseRevisionId) {
    throw new Error('The common ancestor changed after the verified merge preview.');
  }

  const conflicts = new Map(preview.conflicts.map((conflict) => [conflict.key, conflict]));
  const resolutions: VerifiedPendingImageMerge['resolutions'] = {};
  const workingEdits = copyEdits(preview.mergedEdits);
  for (const [rawKey, rawResolution] of Object.entries(rawResolutions)) {
    if (!isScalarEditSettingKey(rawKey)) {
      throw new Error(`The verified pending merge has an unknown resolution key: ${rawKey}.`);
    }
    const conflict = conflicts.get(rawKey);
    if (!conflict) {
      throw new Error(`The verified resolution for ${rawKey} is not an actual conflict.`);
    }
    if (
      !isRecord(rawResolution) ||
      (rawResolution.choice !== 'current' &&
        rawResolution.choice !== 'incoming' &&
        rawResolution.choice !== 'custom') ||
      !isEditSettingValue(rawKey, rawResolution.value)
    ) {
      throw new Error(`The verified resolution for ${rawKey} is malformed or out of range.`);
    }
    assertExactKeys(rawResolution, RESOLUTION_KEYS, `Verified resolution for ${rawKey}`);
    if (rawResolution.choice === 'current' && rawResolution.value !== conflict.current) {
      throw new Error(`The current resolution for ${rawKey} does not match the preview.`);
    }
    if (rawResolution.choice === 'incoming' && rawResolution.value !== conflict.incoming) {
      throw new Error(`The incoming resolution for ${rawKey} does not match the preview.`);
    }
    const resolution: ImageMergeResolution = {
      choice: rawResolution.choice,
      value: rawResolution.value,
    };
    resolutions[rawKey] = resolution;
    assignEditValue(workingEdits, rawKey, resolution.value);
  }

  let cropResolution: CropImageMergeResolution | null = null;
  if (rawCropResolution !== null) {
    if (!preview.cropConflict) {
      throw new Error('The verified crop resolution is not an actual conflict.');
    }
    if (!isRecord(rawCropResolution)) {
      throw new Error('The verified crop resolution is malformed.');
    }
    assertExactKeys(rawCropResolution, RESOLUTION_KEYS, 'Verified crop resolution');
    if (
      (rawCropResolution.choice !== 'current' &&
        rawCropResolution.choice !== 'incoming' &&
        rawCropResolution.choice !== 'custom') ||
      !isRecord(rawCropResolution.value)
    ) {
      throw new Error('The verified crop resolution is malformed or out of range.');
    }
    assertExactKeys(rawCropResolution.value, CROP_EDIT_KEYS, 'Verified crop resolution value');
    if (!isCropEditSettings(rawCropResolution.value)) {
      throw new Error('The verified crop resolution is malformed or out of range.');
    }
    if (
      rawCropResolution.choice === 'current' &&
      !cropEditSettingsEqual(rawCropResolution.value, preview.cropConflict.current)
    ) {
      throw new Error('The current crop resolution does not match the preview.');
    }
    if (
      rawCropResolution.choice === 'incoming' &&
      !cropEditSettingsEqual(rawCropResolution.value, preview.cropConflict.incoming)
    ) {
      throw new Error('The incoming crop resolution does not match the preview.');
    }
    cropResolution = {
      choice: rawCropResolution.choice,
      value: copyCropEditSettings(rawCropResolution.value),
    };
    assignCropEditSettings(workingEdits, cropResolution.value);
  }

  let resizeResolution: ResizeImageMergeResolution | null = null;
  if (rawResizeResolution !== null) {
    if (!preview.resizeConflict) {
      throw new Error('The verified resize resolution is not an actual conflict.');
    }
    if (!isRecord(rawResizeResolution)) {
      throw new Error('The verified resize resolution is malformed.');
    }
    assertExactKeys(rawResizeResolution, RESOLUTION_KEYS, 'Verified resize resolution');
    if (
      rawResizeResolution.choice !== 'current' &&
      rawResizeResolution.choice !== 'incoming' &&
      rawResizeResolution.choice !== 'custom'
    ) {
      throw new Error('The verified resize resolution is malformed or out of range.');
    }
    if (!isRecord(rawResizeResolution.value)) {
      throw new Error('The verified resize resolution is malformed or out of range.');
    }
    assertExactKeys(
      rawResizeResolution.value,
      RESIZE_EDIT_KEYS,
      'Verified resize resolution value',
    );
    const resizeValue = validateResizeEditSettings(
      rawResizeResolution.value,
      'The verified resize resolution',
    );
    if (
      rawResizeResolution.choice === 'current' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.current)
    ) {
      throw new Error('The current resize resolution does not match the preview.');
    }
    if (
      rawResizeResolution.choice === 'incoming' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.incoming)
    ) {
      throw new Error('The incoming resize resolution does not match the preview.');
    }
    resizeResolution = { choice: rawResizeResolution.choice, value: resizeValue };
    assignResizeEditSettings(workingEdits, resizeResolution.value);
  }

  let levelsResolution: LevelsImageMergeResolution | null = null;
  if (rawLevelsResolution !== null) {
    if (!preview.levelsConflict || !isRecord(rawLevelsResolution)) {
      throw new Error('The verified levels resolution is not an actual conflict.');
    }
    assertExactKeys(rawLevelsResolution, RESOLUTION_KEYS, 'Verified levels resolution');
    if (
      (rawLevelsResolution.choice !== 'current' &&
        rawLevelsResolution.choice !== 'incoming' &&
        rawLevelsResolution.choice !== 'custom') ||
      !isRecord(rawLevelsResolution.value)
    ) {
      throw new Error('The verified levels resolution is malformed or out of range.');
    }
    assertExactKeys(
      rawLevelsResolution.value,
      LEVELS_EDIT_KEYS,
      'Verified levels resolution value',
    );
    if (!isLevelsEditSettings(rawLevelsResolution.value)) {
      throw new Error('The verified levels resolution is malformed or out of range.');
    }
    if (
      rawLevelsResolution.choice === 'current' &&
      !levelsEditSettingsEqual(rawLevelsResolution.value, preview.levelsConflict.current)
    ) {
      throw new Error('The current levels resolution does not match the preview.');
    }
    if (
      rawLevelsResolution.choice === 'incoming' &&
      !levelsEditSettingsEqual(rawLevelsResolution.value, preview.levelsConflict.incoming)
    ) {
      throw new Error('The incoming levels resolution does not match the preview.');
    }
    levelsResolution = {
      choice: rawLevelsResolution.choice,
      value: copyLevelsEditSettings(rawLevelsResolution.value),
    };
    assignLevelsEditSettings(workingEdits, levelsResolution.value);
  }

  let channelGainsResolution: ChannelGainsImageMergeResolution | null = null;
  if (rawChannelGainsResolution !== null) {
    if (!preview.channelGainsConflict || !isRecord(rawChannelGainsResolution)) {
      throw new Error('The verified channel-gains resolution is not an actual conflict.');
    }
    assertExactKeys(
      rawChannelGainsResolution,
      RESOLUTION_KEYS,
      'Verified channel-gains resolution',
    );
    if (
      (rawChannelGainsResolution.choice !== 'current' &&
        rawChannelGainsResolution.choice !== 'incoming' &&
        rawChannelGainsResolution.choice !== 'custom') ||
      !isRecord(rawChannelGainsResolution.value)
    ) {
      throw new Error('The verified channel-gains resolution is malformed or out of range.');
    }
    assertExactKeys(
      rawChannelGainsResolution.value,
      CHANNEL_GAINS_EDIT_KEYS,
      'Verified channel-gains resolution value',
    );
    if (!isChannelGainsEditSettings(rawChannelGainsResolution.value)) {
      throw new Error('The verified channel-gains resolution is malformed or out of range.');
    }
    if (
      rawChannelGainsResolution.choice === 'current' &&
      !channelGainsEditSettingsEqual(
        rawChannelGainsResolution.value,
        preview.channelGainsConflict.current,
      )
    ) {
      throw new Error('The current channel-gains resolution does not match the preview.');
    }
    if (
      rawChannelGainsResolution.choice === 'incoming' &&
      !channelGainsEditSettingsEqual(
        rawChannelGainsResolution.value,
        preview.channelGainsConflict.incoming,
      )
    ) {
      throw new Error('The incoming channel-gains resolution does not match the preview.');
    }
    channelGainsResolution = {
      choice: rawChannelGainsResolution.choice,
      value: copyChannelGainsEditSettings(rawChannelGainsResolution.value),
    };
    assignChannelGainsEditSettings(workingEdits, channelGainsResolution.value);
  }

  const pendingMerge: VerifiedPendingImageMerge = {
    currentBranch: normalizedCurrentBranch,
    incomingBranch: normalizedIncomingBranch,
    expectedCurrentRevisionId,
    expectedIncomingRevisionId,
    expectedBaseRevisionId,
    resolutions,
    cropResolution,
    resizeResolution,
    levelsResolution,
    channelGainsResolution,
  };
  return {
    pendingMerge,
    preview,
    workingEdits,
    unresolvedConflicts: preview.conflicts.filter((conflict) => !resolutions[conflict.key]),
    unresolvedCropConflict: preview.cropConflict && !cropResolution ? preview.cropConflict : null,
    unresolvedResizeConflict:
      preview.resizeConflict && !resizeResolution ? preview.resizeConflict : null,
    unresolvedLevelsConflict:
      preview.levelsConflict && !levelsResolution ? preview.levelsConflict : null,
    unresolvedChannelGainsConflict:
      preview.channelGainsConflict && !channelGainsResolution ? preview.channelGainsConflict : null,
  };
};

export const commitVerifiedImageMerge = async (
  state: VerifiedImageRepositoryState,
  incomingBranch: string,
  edits: EditSettings,
  rawMessage: string,
  pendingMerge: VerifiedPendingImageMerge,
  now: number = Date.now(),
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageRepositoryState> => {
  const verified = await verifyVerifiedImageRepositoryState(state, dependencies);
  if (incomingBranch === verified.currentBranch) {
    throw new Error('A verified branch cannot be merged into itself.');
  }
  if (!isExactEditSettings(edits)) {
    throw new Error('Verified merge edit settings are outside the supported ranges.');
  }
  const restored = restoreVerifiedPendingImageMerge(verified, pendingMerge);
  if (restored.pendingMerge.incomingBranch !== incomingBranch) {
    throw new Error('The verified pending merge targets a different incoming branch.');
  }
  if (
    restored.unresolvedConflicts.length > 0 ||
    restored.unresolvedCropConflict ||
    restored.unresolvedResizeConflict ||
    restored.unresolvedLevelsConflict ||
    restored.unresolvedChannelGainsConflict
  ) {
    throw new Error('Every verified merge conflict must be explicitly resolved.');
  }
  if (!editsEqual(restored.workingEdits, edits)) {
    throw new Error('Verified merge edits do not match the validated decisions.');
  }

  const current = requireBranchHead(verified, verified.currentBranch);
  const incoming = requireBranchHead(verified, incomingBranch);
  const { snapshot, snapshots } = await resolveSnapshot(verified, edits, dependencies);
  const revisionWithoutId: Omit<VerifiedImageRevision, 'id'> = {
    snapshotId: snapshot.id,
    parentId: current.id,
    mergeParentId: incoming.id,
    message: rawMessage,
    createdAt: canonicalTimestamp(now),
  };
  const resolved = await resolveRevision(
    { ...verified, snapshots },
    revisionWithoutId,
    dependencies,
  );

  return {
    ...verified,
    branches: {
      ...verified.branches,
      [verified.currentBranch]: resolved.revision.id,
    },
    snapshots,
    revisions: resolved.revisions,
  };
};

export const verifyVerifiedImageRepositoryState = async (
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageRepositoryState> => {
  if (!isRecord(value)) throw new Error('Verified repository state must be an object.');
  assertExactKeys(value, STATE_KEYS, 'Verified repository');
  if (value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION) {
    throw new Error(`Unsupported verified repository version: ${String(value.repositoryVersion)}.`);
  }
  if (value.identityVersion !== REVISION_IDENTITY_VERSION) {
    throw new Error(`Unsupported verified identity version: ${String(value.identityVersion)}.`);
  }
  if (value.editSchemaVersion !== EDIT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported verified edit schema version: ${String(value.editSchemaVersion)}.`,
    );
  }
  if (value.rendererSemanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION) {
    throw new Error(
      `Unsupported verified renderer semantics: ${String(value.rendererSemanticsVersion)}.`,
    );
  }
  const sourceHash = parseHash(value.sourceHash);
  if (typeof value.currentBranch !== 'string') {
    throw new Error('Verified repository current branch must be a string.');
  }
  const currentBranch = parseVerifiedBranchName(value.currentBranch);
  if (!isRecord(value.branches) || !isRecord(value.snapshots) || !isRecord(value.revisions)) {
    throw new Error('Verified branches, snapshots, and revisions must be record objects.');
  }

  const branches: Record<string, RevisionId> = {};
  for (const [rawName, rawHead] of Object.entries(value.branches)) {
    const branch = parseVerifiedBranchName(rawName);
    branches[branch] = parseRevisionId(rawHead);
  }
  if (!hasOwn(branches, currentBranch)) {
    throw new Error(`Verified current branch is absent from the branch map: ${currentBranch}.`);
  }

  const snapshots: Record<string, VerifiedImageSnapshot> = {};
  for (const [rawKey, rawSnapshot] of Object.entries(value.snapshots)) {
    const key = parseSnapshotId(rawKey);
    if (!isRecord(rawSnapshot)) throw new Error(`Verified snapshot ${key} is malformed.`);
    assertExactKeys(rawSnapshot, SNAPSHOT_KEYS, `Verified snapshot ${key}`);
    const id = parseSnapshotId(rawSnapshot.id);
    if (key !== id)
      throw new Error(`Verified snapshot map key does not match embedded ID: ${key}.`);
    if (!isExactEditSettings(rawSnapshot.edits)) {
      throw new Error(`Verified snapshot ${id} has invalid edit settings.`);
    }
    snapshots[id] = { id, edits: copyEdits(rawSnapshot.edits) };
  }

  const revisions: Record<string, VerifiedImageRevision> = {};
  for (const [rawKey, rawRevision] of Object.entries(value.revisions)) {
    const key = parseRevisionId(rawKey);
    if (!isRecord(rawRevision)) throw new Error(`Verified revision ${key} is malformed.`);
    assertExactKeys(rawRevision, REVISION_KEYS, `Verified revision ${key}`);
    const id = parseRevisionId(rawRevision.id);
    if (key !== id)
      throw new Error(`Verified revision map key does not match embedded ID: ${key}.`);
    if (
      typeof rawRevision.snapshotId !== 'string' ||
      (rawRevision.parentId !== null && typeof rawRevision.parentId !== 'string') ||
      (rawRevision.mergeParentId !== null && typeof rawRevision.mergeParentId !== 'string') ||
      typeof rawRevision.message !== 'string' ||
      typeof rawRevision.createdAt !== 'string'
    ) {
      throw new Error(`Verified revision ${id} has malformed identity fields.`);
    }
    const content = buildRevisionIdentityContent({
      identityVersion: REVISION_IDENTITY_VERSION,
      snapshotId: rawRevision.snapshotId,
      parentId: rawRevision.parentId,
      mergeParentId: rawRevision.mergeParentId,
      message: rawRevision.message,
      createdAt: rawRevision.createdAt,
    });
    revisions[id] = {
      id,
      snapshotId: content.snapshotId,
      parentId: content.parentId,
      mergeParentId: content.mergeParentId,
      message: content.message,
      createdAt: content.createdAt,
    };
  }

  for (const [branch, head] of Object.entries(branches)) {
    if (!hasOwn(revisions, head)) {
      throw new Error(`Verified branch ${branch} references a missing head: ${head}.`);
    }
  }
  for (const revision of Object.values(revisions)) {
    if (!hasOwn(snapshots, revision.snapshotId)) {
      throw new Error(
        `Verified revision ${revision.id} references a missing snapshot: ${revision.snapshotId}.`,
      );
    }
    for (const parentId of revisionParents(revision)) {
      if (!hasOwn(revisions, parentId)) {
        throw new Error(`Verified revision ${revision.id} has a missing parent: ${parentId}.`);
      }
    }
  }

  const contract: VerifiedImageRepositoryState = {
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    currentBranch,
    branches,
    snapshots,
    revisions,
  };

  const snapshotGuard = new SnapshotIdentityCollisionGuard();
  for (const snapshot of Object.values(snapshots)) {
    const identity = snapshotIdentityInput(contract, snapshot.edits);
    await verifySnapshot(snapshot.id, identity, dependencies);
    snapshotGuard.record(snapshot.id, canonicalSnapshotIdentity(identity));
  }
  const revisionGuard = new RevisionIdentityCollisionGuard();
  for (const revision of Object.values(revisions)) {
    const identity = revisionIdentityInput(contract, revision);
    await verifyRevision(revision.id, identity, dependencies);
    revisionGuard.record(revision.id, canonicalRevisionIdentity(identity));
  }

  const rootRevisionIds = Object.values(revisions)
    .filter((revision) => revision.parentId === null && revision.mergeParentId === null)
    .map((revision) => revision.id)
    .sort();
  if (rootRevisionIds.length !== 1) {
    const detail = rootRevisionIds.length > 1 ? ` Roots: ${rootRevisionIds.join(', ')}.` : '';
    throw new Error(
      `Verified repository must contain exactly one root revision; found ${rootRevisionIds.length}.${detail}`,
    );
  }

  const visiting = new Set<RevisionId>();
  const visited = new Set<RevisionId>();
  const visit = (id: RevisionId): void => {
    if (visiting.has(id)) throw new Error(`Verified revision graph contains a cycle at ${id}.`);
    if (visited.has(id)) return;
    visiting.add(id);
    for (const parentId of revisionParents(requireRevision(contract, id))) visit(parentId);
    visiting.delete(id);
    visited.add(id);
  };
  for (const head of Object.values(branches)) visit(head);
  if (visited.size !== Object.keys(revisions).length) {
    throw new Error('Verified repository contains unreachable or disconnected revisions.');
  }

  const referencedSnapshots = new Set(
    Object.values(revisions).map((revision) => revision.snapshotId),
  );
  const orphanSnapshots = Object.keys(snapshots).filter(
    (snapshotId) => !referencedSnapshots.has(parseSnapshotId(snapshotId)),
  );
  if (orphanSnapshots.length > 0) {
    throw new Error(
      `Verified repository contains orphan snapshots: ${orphanSnapshots.join(', ')}.`,
    );
  }

  return copyRepository(contract);
};
