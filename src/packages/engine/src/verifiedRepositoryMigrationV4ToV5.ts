import { canonical, type CanonicalObject } from '@imagevc/shared';

import { DEFAULT_EDITS, type EditSettings } from './imageVersioning.js';
import {
  REVISION_IDENTITY_VERSION,
  RevisionIdentityCollisionGuard,
  SnapshotIdentityCollisionGuard,
  buildRevisionIdentityContent,
  canonicalRevisionIdentity,
  canonicalSnapshotIdentity,
  computeRevisionId,
  computeSnapshotId,
  parseRevisionId,
  parseSnapshotId,
  webCryptoSha256,
  type RevisionId,
  type Sha256Digest,
  type SnapshotId,
} from './revisionIdentity.js';
import { parseHash, type Hash } from './types.js';
import {
  VERIFIED_REPOSITORY_VERSION,
  parseVerifiedBranchName,
  verifyVerifiedImageRepositoryState,
  type VerifiedImageRepositoryState,
  type VerifiedImageRevision,
  type VerifiedImageSnapshot,
  type VerifiedRepositoryDependencies,
} from './verifiedImageVersioning.js';

/** The exact edit contract emitted by the resize tranche. */
export const RESIZE_EDIT_SCHEMA_VERSION = 4 as const;
export const RESIZE_IMAGE_EDIT_SEMANTICS_VERSION = 'imagevc-rgba-v4' as const;

/** The exact target contract for this historical migration step. */
export const TONE_EDIT_SCHEMA_VERSION = 5 as const;
export const TONE_IMAGE_EDIT_SEMANTICS_VERSION = 'imagevc-rgba-v5' as const;

export const RESIZE_EDIT_SETTING_KEYS_V4 = [
  'cropEnabled',
  'cropX',
  'cropY',
  'cropWidth',
  'cropHeight',
  'resizeEnabled',
  'resizeWidth',
  'resizeHeight',
  'rotationQuarterTurns',
  'flipHorizontal',
  'flipVertical',
  'brightness',
  'contrast',
  'saturation',
  'grayscale',
  'sepia',
  'invert',
  'hue',
] as const;

export type ResizeEditSettingKeyV4 = (typeof RESIZE_EDIT_SETTING_KEYS_V4)[number];

export interface EditSettingsV4 {
  cropEnabled: 0 | 1;
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
  resizeEnabled: 0 | 1;
  resizeWidth: number;
  resizeHeight: number;
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  flipHorizontal: 0 | 1;
  flipVertical: 0 | 1;
  brightness: number;
  contrast: number;
  saturation: number;
  grayscale: number;
  sepia: number;
  invert: number;
  hue: number;
}

export interface VerifiedImageSnapshotV4 {
  id: SnapshotId;
  edits: EditSettingsV4;
}

export interface VerifiedImageRevisionV4 {
  id: RevisionId;
  snapshotId: SnapshotId;
  parentId: RevisionId | null;
  mergeParentId: RevisionId | null;
  message: string;
  createdAt: string;
}

export interface VerifiedImageRepositoryStateV4 {
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: typeof RESIZE_EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof RESIZE_IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: Hash;
  currentBranch: string;
  branches: Record<string, RevisionId>;
  snapshots: Record<string, VerifiedImageSnapshotV4>;
  revisions: Record<string, VerifiedImageRevisionV4>;
}

export interface VerifiedRepositoryMigrationV4ToV5Result {
  repository: VerifiedImageRepositoryState;
  snapshotIdMap: Record<string, SnapshotId>;
  revisionIdMap: Record<string, RevisionId>;
}

const MAX_RENDER_OUTPUT_EDGE_V4 = 16_384;
const MAX_RENDER_OUTPUT_PIXELS_V4 = 67_108_864;

const REPOSITORY_FIELDS = [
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
const SNAPSHOT_FIELDS = ['id', 'edits'] as const;
const REVISION_FIELDS = [
  'id',
  'snapshotId',
  'parentId',
  'mergeParentId',
  'message',
  'createdAt',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const assertExactFields = (
  value: Record<string, unknown>,
  fields: readonly string[],
  label: string,
): void => {
  const expected = new Set(fields);
  const missing = fields.filter((field) => !hasOwn(value, field));
  const unexpected = Object.keys(value).filter((field) => !expected.has(field));
  if (missing.length === 0 && unexpected.length === 0) return;
  throw new Error(
    `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; ` +
      `unexpected: ${unexpected.join(', ') || 'none'}).`,
  );
};

const isFiniteInRange = (value: unknown, minimum: number, maximum: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;

const isSafeIntegerInRange = (value: unknown, minimum: number, maximum: number): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;

const isCropSettingsV4 = (value: Record<string, unknown>): boolean => {
  if (
    !isSafeIntegerInRange(value.cropEnabled, 0, 1) ||
    !isSafeIntegerInRange(value.cropX, 0, Number.MAX_SAFE_INTEGER) ||
    !isSafeIntegerInRange(value.cropY, 0, Number.MAX_SAFE_INTEGER) ||
    !isSafeIntegerInRange(value.cropWidth, 0, Number.MAX_SAFE_INTEGER) ||
    !isSafeIntegerInRange(value.cropHeight, 0, Number.MAX_SAFE_INTEGER)
  ) {
    return false;
  }
  return value.cropEnabled === 0
    ? value.cropX === 0 && value.cropY === 0 && value.cropWidth === 0 && value.cropHeight === 0
    : Number(value.cropWidth) > 0 && Number(value.cropHeight) > 0;
};

const isResizeSettingsV4 = (value: Record<string, unknown>): boolean => {
  if (
    !isSafeIntegerInRange(value.resizeEnabled, 0, 1) ||
    !isSafeIntegerInRange(value.resizeWidth, 0, Number.MAX_SAFE_INTEGER) ||
    !isSafeIntegerInRange(value.resizeHeight, 0, Number.MAX_SAFE_INTEGER)
  ) {
    return false;
  }
  if (value.resizeEnabled === 0) {
    return value.resizeWidth === 0 && value.resizeHeight === 0;
  }
  const width = Number(value.resizeWidth);
  const height = Number(value.resizeHeight);
  return (
    width > 0 &&
    height > 0 &&
    width <= MAX_RENDER_OUTPUT_EDGE_V4 &&
    height <= MAX_RENDER_OUTPUT_EDGE_V4 &&
    Number.isSafeInteger(width * height) &&
    width * height <= MAX_RENDER_OUTPUT_PIXELS_V4
  );
};

export const isEditSettingsV4 = (value: unknown): value is EditSettingsV4 => {
  if (!isRecord(value)) return false;
  if (
    Object.keys(value).length !== RESIZE_EDIT_SETTING_KEYS_V4.length ||
    !RESIZE_EDIT_SETTING_KEYS_V4.every((key) => hasOwn(value, key))
  ) {
    return false;
  }
  return (
    isCropSettingsV4(value) &&
    isResizeSettingsV4(value) &&
    isSafeIntegerInRange(value.rotationQuarterTurns, 0, 3) &&
    isSafeIntegerInRange(value.flipHorizontal, 0, 1) &&
    isSafeIntegerInRange(value.flipVertical, 0, 1) &&
    isFiniteInRange(value.brightness, 0, 200) &&
    isFiniteInRange(value.contrast, 0, 200) &&
    isFiniteInRange(value.saturation, 0, 200) &&
    isFiniteInRange(value.grayscale, 0, 100) &&
    isFiniteInRange(value.sepia, 0, 100) &&
    isFiniteInRange(value.invert, 0, 100) &&
    isFiniteInRange(value.hue, -180, 180)
  );
};

const copyEditSettingsV4 = (edits: EditSettingsV4): EditSettingsV4 => ({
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

export const parseEditSettingsV4 = (value: unknown): EditSettingsV4 => {
  if (!isEditSettingsV4(value)) {
    throw new Error('Schema-4 edit settings are malformed or outside the supported ranges.');
  }
  return copyEditSettingsV4(value);
};

export const migrateEditSettingsV4ToV5 = (value: unknown): EditSettings => {
  const edits = parseEditSettingsV4(value);
  return {
    cropEnabled: edits.cropEnabled,
    cropX: edits.cropX,
    cropY: edits.cropY,
    cropWidth: edits.cropWidth,
    cropHeight: edits.cropHeight,
    resizeEnabled: edits.resizeEnabled,
    resizeWidth: edits.resizeWidth,
    resizeHeight: edits.resizeHeight,
    levelsEnabled: DEFAULT_EDITS.levelsEnabled,
    inputBlack: DEFAULT_EDITS.inputBlack,
    inputWhite: DEFAULT_EDITS.inputWhite,
    outputBlack: DEFAULT_EDITS.outputBlack,
    outputWhite: DEFAULT_EDITS.outputWhite,
    channelGainsEnabled: DEFAULT_EDITS.channelGainsEnabled,
    redGain: DEFAULT_EDITS.redGain,
    greenGain: DEFAULT_EDITS.greenGain,
    blueGain: DEFAULT_EDITS.blueGain,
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
  };
};

const snapshotIdentityObjectV4 = (sourceHash: Hash, edits: EditSettingsV4): CanonicalObject => ({
  identityVersion: REVISION_IDENTITY_VERSION,
  sourceHash,
  editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
  rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  edits: {
    brightness: edits.brightness,
    contrast: edits.contrast,
    cropEnabled: edits.cropEnabled,
    cropHeight: edits.cropHeight,
    cropWidth: edits.cropWidth,
    cropX: edits.cropX,
    cropY: edits.cropY,
    flipHorizontal: edits.flipHorizontal,
    flipVertical: edits.flipVertical,
    grayscale: edits.grayscale,
    hue: edits.hue,
    invert: edits.invert,
    rotationQuarterTurns: edits.rotationQuarterTurns,
    resizeEnabled: edits.resizeEnabled,
    resizeHeight: edits.resizeHeight,
    resizeWidth: edits.resizeWidth,
    saturation: edits.saturation,
    sepia: edits.sepia,
  },
});

export const canonicalVerifiedSnapshotIdentityV4 = (
  sourceHashValue: unknown,
  editsValue: unknown,
): string =>
  canonical(snapshotIdentityObjectV4(parseHash(sourceHashValue), parseEditSettingsV4(editsValue)));

const digestCanonical = async (
  value: string,
  digest: Sha256Digest,
  label: string,
): Promise<string> => {
  let bytes: Uint8Array;
  try {
    bytes = await digest(new TextEncoder().encode(value));
  } catch (cause) {
    const detail = cause instanceof Error ? ` ${cause.message}` : '';
    throw new Error(`Failed to compute ${label} SHA-256 digest.${detail}`, { cause });
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
    throw new Error(`${label} SHA-256 digest must return exactly 32 bytes.`);
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

export const computeVerifiedSnapshotIdV4 = async (
  sourceHashValue: unknown,
  editsValue: unknown,
  digest: Sha256Digest = webCryptoSha256,
): Promise<SnapshotId> =>
  parseSnapshotId(
    `imagevc-snapshot-v1-sha256:${await digestCanonical(
      canonicalVerifiedSnapshotIdentityV4(sourceHashValue, editsValue),
      digest,
      'Schema-4 snapshot',
    )}`,
  );

const copyRepositoryV4 = (
  repository: VerifiedImageRepositoryStateV4,
): VerifiedImageRepositoryStateV4 => ({
  repositoryVersion: repository.repositoryVersion,
  identityVersion: repository.identityVersion,
  editSchemaVersion: repository.editSchemaVersion,
  rendererSemanticsVersion: repository.rendererSemanticsVersion,
  sourceHash: repository.sourceHash,
  currentBranch: repository.currentBranch,
  branches: { ...repository.branches },
  snapshots: Object.fromEntries(
    Object.entries(repository.snapshots).map(([id, snapshot]) => [
      id,
      { id: snapshot.id, edits: copyEditSettingsV4(snapshot.edits) },
    ]),
  ),
  revisions: Object.fromEntries(
    Object.entries(repository.revisions).map(([id, revision]) => [id, { ...revision }]),
  ),
});

const revisionParents = (revision: VerifiedImageRevisionV4): RevisionId[] => {
  const parents: RevisionId[] = [];
  if (revision.parentId) parents.push(revision.parentId);
  if (revision.mergeParentId) parents.push(revision.mergeParentId);
  return parents;
};

export const verifyVerifiedImageRepositoryStateV4 = async (
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageRepositoryStateV4> => {
  if (!isRecord(value)) throw new Error('Schema-4 verified repository must be an object.');
  assertExactFields(value, REPOSITORY_FIELDS, 'Schema-4 verified repository');
  if (
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== RESIZE_EDIT_SCHEMA_VERSION ||
    value.rendererSemanticsVersion !== RESIZE_IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    throw new Error('Schema-4 verified repository contract versions are unsupported.');
  }

  const sourceHash = parseHash(value.sourceHash);
  const currentBranch = parseVerifiedBranchName(value.currentBranch);
  if (!isRecord(value.branches) || !isRecord(value.snapshots) || !isRecord(value.revisions)) {
    throw new Error('Schema-4 repository maps are malformed.');
  }

  const branches: Record<string, RevisionId> = {};
  for (const name of Object.keys(value.branches).sort()) {
    const branch = parseVerifiedBranchName(name);
    branches[branch] = parseRevisionId(value.branches[name]);
  }
  if (!hasOwn(branches, currentBranch)) {
    throw new Error(`Schema-4 current branch is absent from the branch map: ${currentBranch}.`);
  }

  const snapshots: Record<string, VerifiedImageSnapshotV4> = {};
  for (const rawId of Object.keys(value.snapshots).sort()) {
    const id = parseSnapshotId(rawId);
    const rawSnapshot = value.snapshots[rawId];
    if (!isRecord(rawSnapshot)) throw new Error(`Schema-4 snapshot ${id} is malformed.`);
    assertExactFields(rawSnapshot, SNAPSHOT_FIELDS, `Schema-4 snapshot ${id}`);
    if (parseSnapshotId(rawSnapshot.id) !== id) {
      throw new Error(`Schema-4 snapshot map key does not match embedded ID: ${id}.`);
    }
    snapshots[id] = { id, edits: parseEditSettingsV4(rawSnapshot.edits) };
  }

  const revisions: Record<string, VerifiedImageRevisionV4> = {};
  for (const rawId of Object.keys(value.revisions).sort()) {
    const id = parseRevisionId(rawId);
    const rawRevision = value.revisions[rawId];
    if (!isRecord(rawRevision)) throw new Error(`Schema-4 revision ${id} is malformed.`);
    assertExactFields(rawRevision, REVISION_FIELDS, `Schema-4 revision ${id}`);
    if (parseRevisionId(rawRevision.id) !== id) {
      throw new Error(`Schema-4 revision map key does not match embedded ID: ${id}.`);
    }
    if (
      typeof rawRevision.snapshotId !== 'string' ||
      (rawRevision.parentId !== null && typeof rawRevision.parentId !== 'string') ||
      (rawRevision.mergeParentId !== null && typeof rawRevision.mergeParentId !== 'string') ||
      typeof rawRevision.message !== 'string' ||
      typeof rawRevision.createdAt !== 'string'
    ) {
      throw new Error(`Schema-4 revision ${id} has malformed identity fields.`);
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
      throw new Error(`Schema-4 branch ${branch} references a missing head: ${head}.`);
    }
  }
  for (const revision of Object.values(revisions)) {
    if (!hasOwn(snapshots, revision.snapshotId)) {
      throw new Error(
        `Schema-4 revision ${revision.id} references a missing snapshot: ${revision.snapshotId}.`,
      );
    }
    for (const parentId of revisionParents(revision)) {
      if (!hasOwn(revisions, parentId)) {
        throw new Error(`Schema-4 revision ${revision.id} has a missing parent: ${parentId}.`);
      }
    }
  }

  const digest = dependencies.digest ?? webCryptoSha256;
  for (const snapshot of Object.values(snapshots)) {
    const recomputed = await computeVerifiedSnapshotIdV4(sourceHash, snapshot.edits, digest);
    if (recomputed !== snapshot.id) {
      throw new Error(
        `Schema-4 snapshot identity mismatch: expected ${snapshot.id}, recomputed ${recomputed}.`,
      );
    }
  }
  for (const revision of Object.values(revisions)) {
    const identity = {
      identityVersion: REVISION_IDENTITY_VERSION,
      snapshotId: revision.snapshotId,
      parentId: revision.parentId,
      mergeParentId: revision.mergeParentId,
      message: revision.message,
      createdAt: revision.createdAt,
    };
    const recomputed = await computeRevisionId(identity, digest);
    if (recomputed !== revision.id) {
      throw new Error(
        `Schema-4 revision identity mismatch: expected ${revision.id}, recomputed ${recomputed}.`,
      );
    }
  }

  const roots = Object.values(revisions).filter(
    (revision) => revision.parentId === null && revision.mergeParentId === null,
  );
  if (roots.length !== 1) {
    throw new Error(`Schema-4 repository must contain exactly one root; found ${roots.length}.`);
  }

  const visiting = new Set<RevisionId>();
  const visited = new Set<RevisionId>();
  const visit = (id: RevisionId): void => {
    if (visiting.has(id)) throw new Error(`Schema-4 revision graph contains a cycle at ${id}.`);
    if (visited.has(id)) return;
    const revision = revisions[id];
    if (!revision) throw new Error(`Schema-4 revision graph references an unknown parent: ${id}.`);
    visiting.add(id);
    for (const parentId of revisionParents(revision)) visit(parentId);
    visiting.delete(id);
    visited.add(id);
  };
  for (const head of Object.values(branches)) visit(head);
  if (visited.size !== Object.keys(revisions).length) {
    throw new Error('Schema-4 repository contains unreachable or disconnected revisions.');
  }

  const referencedSnapshots = new Set(
    Object.values(revisions).map((revision) => revision.snapshotId),
  );
  const orphanSnapshots = Object.keys(snapshots).filter(
    (snapshotId) => !referencedSnapshots.has(parseSnapshotId(snapshotId)),
  );
  if (orphanSnapshots.length > 0) {
    throw new Error(
      `Schema-4 repository contains orphan snapshots: ${orphanSnapshots.join(', ')}.`,
    );
  }

  return copyRepositoryV4({
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    currentBranch,
    branches,
    snapshots,
    revisions,
  });
};

export const migrateVerifiedRepositoryV4ToV5 = async (
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedRepositoryMigrationV4ToV5Result> => {
  const legacy = await verifyVerifiedImageRepositoryStateV4(value, dependencies);
  const digest = dependencies.digest ?? webCryptoSha256;

  const snapshotIdMap: Record<string, SnapshotId> = {};
  const snapshots: Record<string, VerifiedImageSnapshot> = {};
  const snapshotGuard = new SnapshotIdentityCollisionGuard();
  for (const oldId of Object.keys(legacy.snapshots).sort()) {
    const edits = migrateEditSettingsV4ToV5(legacy.snapshots[oldId]!.edits);
    const identity = {
      identityVersion: REVISION_IDENTITY_VERSION,
      sourceHash: legacy.sourceHash,
      editSchemaVersion: TONE_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: TONE_IMAGE_EDIT_SEMANTICS_VERSION,
      edits,
    };
    const newId = await computeSnapshotId(identity, digest);
    snapshotGuard.record(newId, canonicalSnapshotIdentity(identity));
    snapshotIdMap[oldId] = newId;
    snapshots[newId] ??= { id: newId, edits: { ...edits } };
  }

  const revisionIdMap: Record<string, RevisionId> = {};
  const revisions: Record<string, VerifiedImageRevision> = {};
  const revisionGuard = new RevisionIdentityCollisionGuard();
  const pending = new Set(Object.keys(legacy.revisions).sort());
  while (pending.size > 0) {
    const ready = [...pending]
      .filter((oldId) => {
        const revision = legacy.revisions[oldId]!;
        return (
          (!revision.parentId || hasOwn(revisionIdMap, revision.parentId)) &&
          (!revision.mergeParentId || hasOwn(revisionIdMap, revision.mergeParentId))
        );
      })
      .sort();
    if (ready.length === 0) {
      throw new Error('Schema-4 repository migration could not establish parent-first order.');
    }
    for (const oldId of ready) {
      const oldRevision = legacy.revisions[oldId]!;
      const revisionWithoutId: Omit<VerifiedImageRevision, 'id'> = {
        snapshotId: snapshotIdMap[oldRevision.snapshotId]!,
        parentId: oldRevision.parentId ? revisionIdMap[oldRevision.parentId]! : null,
        mergeParentId: oldRevision.mergeParentId ? revisionIdMap[oldRevision.mergeParentId]! : null,
        message: oldRevision.message,
        createdAt: oldRevision.createdAt,
      };
      const identity = {
        identityVersion: REVISION_IDENTITY_VERSION,
        ...revisionWithoutId,
      };
      const newId = await computeRevisionId(identity, digest);
      revisionGuard.record(newId, canonicalRevisionIdentity(identity));
      revisionIdMap[oldId] = newId;
      revisions[newId] ??= { id: newId, ...revisionWithoutId };
      pending.delete(oldId);
    }
  }

  const branches = Object.fromEntries(
    Object.keys(legacy.branches)
      .sort()
      .map((name) => [name, revisionIdMap[legacy.branches[name]!]!]),
  ) as Record<string, RevisionId>;

  const repository = await verifyVerifiedImageRepositoryState(
    {
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      identityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: TONE_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: TONE_IMAGE_EDIT_SEMANTICS_VERSION,
      sourceHash: legacy.sourceHash,
      currentBranch: legacy.currentBranch,
      branches,
      snapshots,
      revisions,
    },
    dependencies,
  );

  return {
    repository,
    snapshotIdMap: { ...snapshotIdMap },
    revisionIdMap: { ...revisionIdMap },
  };
};
