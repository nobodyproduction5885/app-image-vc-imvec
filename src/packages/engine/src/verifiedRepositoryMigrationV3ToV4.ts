import { canonical, type CanonicalObject } from '@imagevc/shared';

import {
  CROP_EDIT_SETTING_KEYS,
  DEFAULT_EDITS,
  SCALAR_EDIT_SETTING_KEYS,
  isCropEditSettings,
  isEditSettingValue,
  type CropEditSettings,
  type EditSettingKey,
  type EditSettings,
} from './imageVersioning.js';
import {
  REVISION_IDENTITY_VERSION,
  buildRevisionIdentityContent,
  computeRevisionId,
  parseRevisionId,
  parseSnapshotId,
  type RevisionId,
  type Sha256Digest,
  type SnapshotId,
  webCryptoSha256,
} from './revisionIdentity.js';
import { parseHash, type Hash } from './types.js';
import {
  VERIFIED_REPOSITORY_VERSION,
  parseVerifiedBranchName,
  type VerifiedRepositoryDependencies,
} from './verifiedImageVersioning.js';
import {
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  computeVerifiedSnapshotIdV4,
  verifyVerifiedImageRepositoryStateV4,
  type EditSettingsV4,
  type VerifiedImageRepositoryStateV4,
  type VerifiedImageRevisionV4,
  type VerifiedImageSnapshotV4,
} from './verifiedRepositoryMigrationV4ToV5.js';

export const CROP_EDIT_SCHEMA_VERSION = 3 as const;
export const CROP_IMAGE_EDIT_SEMANTICS_VERSION = 'imagevc-rgba-v3' as const;
export const CROP_EDIT_SETTING_KEYS_V3 = [
  ...CROP_EDIT_SETTING_KEYS,
  ...SCALAR_EDIT_SETTING_KEYS,
] as const;

export interface EditSettingsV3 extends CropEditSettings {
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

export interface VerifiedImageSnapshotV3 {
  id: SnapshotId;
  edits: EditSettingsV3;
}

export interface VerifiedImageRevisionV3 {
  id: RevisionId;
  snapshotId: SnapshotId;
  parentId: RevisionId | null;
  mergeParentId: RevisionId | null;
  message: string;
  createdAt: string;
}

export interface VerifiedImageRepositoryStateV3 {
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: typeof CROP_EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof CROP_IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: Hash;
  currentBranch: string;
  branches: Record<string, RevisionId>;
  snapshots: Record<string, VerifiedImageSnapshotV3>;
  revisions: Record<string, VerifiedImageRevisionV3>;
}

export interface VerifiedRepositoryMigrationV3ToV4Result {
  repository: VerifiedImageRepositoryStateV4;
  snapshotIdMap: Record<string, SnapshotId>;
  revisionIdMap: Record<string, RevisionId>;
}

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
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; ` +
        `unexpected: ${unexpected.join(', ') || 'none'}).`,
    );
  }
};

export const isEditSettingsV3 = (value: unknown): value is EditSettingsV3 =>
  isRecord(value) &&
  Object.keys(value).length === CROP_EDIT_SETTING_KEYS_V3.length &&
  CROP_EDIT_SETTING_KEYS_V3.every(
    (key) => hasOwn(value, key) && isEditSettingValue(key as EditSettingKey, value[key]),
  ) &&
  isCropEditSettings(value);

export const migrateEditSettingsV3ToV4 = (value: unknown): EditSettingsV4 => {
  if (!isEditSettingsV3(value)) {
    throw new Error('Schema-3 edit settings are malformed or outside the supported ranges.');
  }
  return {
    ...value,
    resizeEnabled: DEFAULT_EDITS.resizeEnabled,
    resizeWidth: DEFAULT_EDITS.resizeWidth,
    resizeHeight: DEFAULT_EDITS.resizeHeight,
  };
};

const snapshotCanonicalV3 = (sourceHash: Hash, edits: EditSettingsV3): string =>
  canonical({
    identityVersion: REVISION_IDENTITY_VERSION,
    sourceHash,
    editSchemaVersion: CROP_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: CROP_IMAGE_EDIT_SEMANTICS_VERSION,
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
      saturation: edits.saturation,
      sepia: edits.sepia,
    },
  } as CanonicalObject);

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

const digestCanonical = async (
  value: string,
  digest: Sha256Digest,
  label: string,
): Promise<string> => {
  const bytes = await digest(new TextEncoder().encode(value));
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
    throw new Error(`${label} digest must return exactly 32 bytes.`);
  }
  return bytesToHex(bytes);
};

export const computeVerifiedSnapshotIdV3 = async (
  sourceHash: Hash,
  edits: EditSettingsV3,
  digest: Sha256Digest = webCryptoSha256,
): Promise<SnapshotId> =>
  parseSnapshotId(
    `imagevc-snapshot-v1-sha256:${await digestCanonical(
      snapshotCanonicalV3(sourceHash, edits),
      digest,
      'Schema-3 snapshot',
    )}`,
  );

const copyRepositoryV3 = (
  value: VerifiedImageRepositoryStateV3,
): VerifiedImageRepositoryStateV3 => ({
  ...value,
  branches: { ...value.branches },
  snapshots: Object.fromEntries(
    Object.entries(value.snapshots).map(([id, snapshot]) => [
      id,
      { id: snapshot.id, edits: { ...snapshot.edits } },
    ]),
  ),
  revisions: Object.fromEntries(
    Object.entries(value.revisions).map(([id, revision]) => [id, { ...revision }]),
  ),
});

export const verifyVerifiedImageRepositoryStateV3 = async (
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageRepositoryStateV3> => {
  if (!isRecord(value)) throw new Error('Schema-3 verified repository must be an object.');
  assertExactFields(value, REPOSITORY_FIELDS, 'Schema-3 verified repository');
  if (
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== CROP_EDIT_SCHEMA_VERSION ||
    value.rendererSemanticsVersion !== CROP_IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    throw new Error('Schema-3 verified repository contract versions are unsupported.');
  }
  const sourceHash = parseHash(value.sourceHash);
  const currentBranch = parseVerifiedBranchName(value.currentBranch);
  if (!isRecord(value.branches) || !isRecord(value.snapshots) || !isRecord(value.revisions)) {
    throw new Error('Schema-3 verified repository maps are malformed.');
  }

  const branches: Record<string, RevisionId> = {};
  for (const [name, head] of Object.entries(value.branches)) {
    branches[parseVerifiedBranchName(name)] = parseRevisionId(head);
  }
  if (!hasOwn(branches, currentBranch)) {
    throw new Error('Schema-3 current branch is absent from the branch map.');
  }

  const snapshots: Record<string, VerifiedImageSnapshotV3> = {};
  for (const [rawId, rawSnapshot] of Object.entries(value.snapshots)) {
    const id = parseSnapshotId(rawId);
    if (!isRecord(rawSnapshot)) throw new Error(`Schema-3 snapshot ${id} is malformed.`);
    assertExactFields(rawSnapshot, SNAPSHOT_FIELDS, `Schema-3 snapshot ${id}`);
    if (parseSnapshotId(rawSnapshot.id) !== id || !isEditSettingsV3(rawSnapshot.edits)) {
      throw new Error(`Schema-3 snapshot ${id} has invalid identity content.`);
    }
    snapshots[id] = { id, edits: { ...rawSnapshot.edits } };
  }

  const revisions: Record<string, VerifiedImageRevisionV3> = {};
  for (const [rawId, rawRevision] of Object.entries(value.revisions)) {
    const id = parseRevisionId(rawId);
    if (!isRecord(rawRevision)) throw new Error(`Schema-3 revision ${id} is malformed.`);
    assertExactFields(rawRevision, REVISION_FIELDS, `Schema-3 revision ${id}`);
    if (parseRevisionId(rawRevision.id) !== id) {
      throw new Error(`Schema-3 revision map key does not match embedded ID: ${id}.`);
    }
    const content = buildRevisionIdentityContent({
      identityVersion: REVISION_IDENTITY_VERSION,
      snapshotId: rawRevision.snapshotId as string,
      parentId: rawRevision.parentId as string | null,
      mergeParentId: rawRevision.mergeParentId as string | null,
      message: rawRevision.message as string,
      createdAt: rawRevision.createdAt as string,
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

  const digest = dependencies.digest ?? webCryptoSha256;
  for (const snapshot of Object.values(snapshots)) {
    if ((await computeVerifiedSnapshotIdV3(sourceHash, snapshot.edits, digest)) !== snapshot.id) {
      throw new Error(`Schema-3 snapshot identity mismatch: ${snapshot.id}.`);
    }
  }
  for (const revision of Object.values(revisions)) {
    if (!hasOwn(snapshots, revision.snapshotId)) {
      throw new Error(`Schema-3 revision ${revision.id} references a missing snapshot.`);
    }
    for (const parentId of [revision.parentId, revision.mergeParentId]) {
      if (parentId && !hasOwn(revisions, parentId)) {
        throw new Error(`Schema-3 revision ${revision.id} references a missing parent.`);
      }
    }
    const recomputed = await computeRevisionId(
      {
        identityVersion: REVISION_IDENTITY_VERSION,
        snapshotId: revision.snapshotId,
        parentId: revision.parentId,
        mergeParentId: revision.mergeParentId,
        message: revision.message,
        createdAt: revision.createdAt,
      },
      digest,
    );
    if (recomputed !== revision.id) {
      throw new Error(`Schema-3 revision identity mismatch: ${revision.id}.`);
    }
  }
  for (const [branch, head] of Object.entries(branches)) {
    if (!hasOwn(revisions, head)) {
      throw new Error(`Schema-3 branch ${branch} references a missing head.`);
    }
  }

  const roots = Object.values(revisions).filter(
    (revision) => revision.parentId === null && revision.mergeParentId === null,
  );
  if (roots.length !== 1) {
    throw new Error(`Schema-3 repository must contain exactly one root; found ${roots.length}.`);
  }
  const visiting = new Set<RevisionId>();
  const visited = new Set<RevisionId>();
  const visit = (id: RevisionId): void => {
    if (visiting.has(id)) throw new Error(`Schema-3 revision graph contains a cycle at ${id}.`);
    if (visited.has(id)) return;
    visiting.add(id);
    const revision = revisions[id]!;
    if (revision.parentId) visit(revision.parentId);
    if (revision.mergeParentId) visit(revision.mergeParentId);
    visiting.delete(id);
    visited.add(id);
  };
  for (const head of Object.values(branches)) visit(head);
  if (visited.size !== Object.keys(revisions).length) {
    throw new Error('Schema-3 repository contains unreachable revisions.');
  }
  const referencedSnapshots = new Set(
    Object.values(revisions).map((revision) => revision.snapshotId),
  );
  if (Object.keys(snapshots).some((id) => !referencedSnapshots.has(parseSnapshotId(id)))) {
    throw new Error('Schema-3 repository contains orphan snapshots.');
  }

  return copyRepositoryV3({
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: CROP_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: CROP_IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    currentBranch,
    branches,
    snapshots,
    revisions,
  });
};

export const migrateVerifiedRepositoryV3ToV4 = async (
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedRepositoryMigrationV3ToV4Result> => {
  const legacy = await verifyVerifiedImageRepositoryStateV3(value, dependencies);
  const snapshotIdMap: Record<string, SnapshotId> = {};
  const snapshots: Record<string, VerifiedImageSnapshotV4> = {};
  for (const oldId of Object.keys(legacy.snapshots).sort()) {
    const edits = migrateEditSettingsV3ToV4(legacy.snapshots[oldId]!.edits);
    const newId = await computeVerifiedSnapshotIdV4(legacy.sourceHash, edits, dependencies.digest);
    snapshotIdMap[oldId] = newId;
    snapshots[newId] = { id: newId, edits };
  }

  const revisionIdMap: Record<string, RevisionId> = {};
  const revisions: Record<string, VerifiedImageRevisionV4> = {};
  const pending = new Set(Object.keys(legacy.revisions).sort());
  while (pending.size > 0) {
    const ready = [...pending].filter((oldId) => {
      const revision = legacy.revisions[oldId]!;
      return (
        (!revision.parentId || revisionIdMap[revision.parentId]) &&
        (!revision.mergeParentId || revisionIdMap[revision.mergeParentId])
      );
    });
    if (ready.length === 0) {
      throw new Error('Schema-3 repository migration could not establish parent-first order.');
    }
    for (const oldId of ready.sort()) {
      const oldRevision = legacy.revisions[oldId]!;
      const revisionWithoutId: Omit<VerifiedImageRevisionV4, 'id'> = {
        snapshotId: snapshotIdMap[oldRevision.snapshotId]!,
        parentId: oldRevision.parentId ? revisionIdMap[oldRevision.parentId]! : null,
        mergeParentId: oldRevision.mergeParentId ? revisionIdMap[oldRevision.mergeParentId]! : null,
        message: oldRevision.message,
        createdAt: oldRevision.createdAt,
      };
      const newId = await computeRevisionId(
        { identityVersion: REVISION_IDENTITY_VERSION, ...revisionWithoutId },
        dependencies.digest,
      );
      revisionIdMap[oldId] = newId;
      revisions[newId] = { id: newId, ...revisionWithoutId };
      pending.delete(oldId);
    }
  }

  const branches = Object.fromEntries(
    Object.keys(legacy.branches)
      .sort()
      .map((name) => [name, revisionIdMap[legacy.branches[name]!]!]),
  ) as Record<string, RevisionId>;
  const repository = await verifyVerifiedImageRepositoryStateV4(
    {
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      identityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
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
