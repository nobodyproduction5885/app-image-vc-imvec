import { canonical, type CanonicalObject } from '@imagevc/shared';

import { DEFAULT_EDITS, isEditSettingValue, type EditSettingKey } from './imageVersioning.js';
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
  ORIENTATION_EDIT_SCHEMA_VERSION,
  ORIENTATION_IMAGE_EDIT_SEMANTICS_VERSION,
  computeVerifiedSnapshotIdV2,
  verifyVerifiedImageRepositoryStateV2,
  type EditSettingsV2,
  type VerifiedImageRepositoryStateV2,
  type VerifiedImageRevisionV2,
  type VerifiedImageSnapshotV2,
} from './verifiedRepositoryMigrationV2ToV3.js';

export const LEGACY_EDIT_SCHEMA_VERSION = 1 as const;
export const LEGACY_IMAGE_EDIT_SEMANTICS_VERSION = 'imagevc-rgba-v1' as const;

export const LEGACY_EDIT_SETTING_KEYS = [
  'brightness',
  'contrast',
  'saturation',
  'grayscale',
  'sepia',
  'invert',
  'hue',
] as const;

export type LegacyEditSettingKey = (typeof LEGACY_EDIT_SETTING_KEYS)[number];

export interface LegacyEditSettingsV1 {
  brightness: number;
  contrast: number;
  saturation: number;
  grayscale: number;
  sepia: number;
  invert: number;
  hue: number;
}

export interface VerifiedImageSnapshotV1 {
  id: SnapshotId;
  edits: LegacyEditSettingsV1;
}

export interface VerifiedImageRevisionV1 {
  id: RevisionId;
  snapshotId: SnapshotId;
  parentId: RevisionId | null;
  mergeParentId: RevisionId | null;
  message: string;
  createdAt: string;
}

export interface VerifiedImageRepositoryStateV1 {
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: typeof LEGACY_EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof LEGACY_IMAGE_EDIT_SEMANTICS_VERSION;
  sourceHash: Hash;
  currentBranch: string;
  branches: Record<string, RevisionId>;
  snapshots: Record<string, VerifiedImageSnapshotV1>;
  revisions: Record<string, VerifiedImageRevisionV1>;
}

export interface VerifiedRepositoryMigrationResult {
  repository: VerifiedImageRepositoryStateV2;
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
      `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; unexpected: ${unexpected.join(', ') || 'none'}).`,
    );
  }
};

export const isLegacyEditSettingsV1 = (value: unknown): value is LegacyEditSettingsV1 =>
  isRecord(value) &&
  Object.keys(value).length === LEGACY_EDIT_SETTING_KEYS.length &&
  LEGACY_EDIT_SETTING_KEYS.every(
    (key) => hasOwn(value, key) && isEditSettingValue(key as EditSettingKey, value[key]),
  );

export const migrateEditSettingsV1ToV2 = (value: unknown): EditSettingsV2 => {
  if (!isLegacyEditSettingsV1(value)) {
    throw new Error('Schema-1 edit settings are malformed or outside the supported ranges.');
  }
  return {
    rotationQuarterTurns: DEFAULT_EDITS.rotationQuarterTurns,
    flipHorizontal: DEFAULT_EDITS.flipHorizontal,
    flipVertical: DEFAULT_EDITS.flipVertical,
    brightness: value.brightness,
    contrast: value.contrast,
    saturation: value.saturation,
    grayscale: value.grayscale,
    sepia: value.sepia,
    invert: value.invert,
    hue: value.hue,
  };
};

const legacySnapshotCanonical = (sourceHash: Hash, edits: LegacyEditSettingsV1): string =>
  canonical({
    identityVersion: REVISION_IDENTITY_VERSION,
    sourceHash,
    editSchemaVersion: LEGACY_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: LEGACY_IMAGE_EDIT_SEMANTICS_VERSION,
    edits: {
      brightness: edits.brightness,
      contrast: edits.contrast,
      grayscale: edits.grayscale,
      hue: edits.hue,
      invert: edits.invert,
      saturation: edits.saturation,
      sepia: edits.sepia,
    },
  } as CanonicalObject);

const legacyRevisionCanonical = (revision: Omit<VerifiedImageRevisionV1, 'id'>): string =>
  canonical({
    identityVersion: REVISION_IDENTITY_VERSION,
    snapshotId: revision.snapshotId,
    parentId: revision.parentId,
    mergeParentId: revision.mergeParentId,
    message: revision.message,
    createdAt: revision.createdAt,
  } as CanonicalObject);

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

const digestCanonical = async (
  value: string,
  digest: Sha256Digest,
  label: 'snapshot' | 'revision',
): Promise<string> => {
  const bytes = await digest(new TextEncoder().encode(value));
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
    throw new Error(`Schema-1 ${label} digest must return exactly 32 bytes.`);
  }
  return bytesToHex(bytes);
};

const computeLegacySnapshotId = async (
  sourceHash: Hash,
  edits: LegacyEditSettingsV1,
  digest: Sha256Digest,
): Promise<SnapshotId> =>
  parseSnapshotId(
    `imagevc-snapshot-v1-sha256:${await digestCanonical(
      legacySnapshotCanonical(sourceHash, edits),
      digest,
      'snapshot',
    )}`,
  );

const computeLegacyRevisionId = async (
  revision: Omit<VerifiedImageRevisionV1, 'id'>,
  digest: Sha256Digest,
): Promise<RevisionId> =>
  parseRevisionId(
    `imagevc-revision-v1-sha256:${await digestCanonical(
      legacyRevisionCanonical(revision),
      digest,
      'revision',
    )}`,
  );

const copyLegacyRepository = (
  value: VerifiedImageRepositoryStateV1,
): VerifiedImageRepositoryStateV1 => ({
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

export const verifyVerifiedImageRepositoryStateV1 = async (
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageRepositoryStateV1> => {
  if (!isRecord(value)) throw new Error('Schema-1 verified repository must be an object.');
  assertExactFields(value, REPOSITORY_FIELDS, 'Schema-1 verified repository');
  if (
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== LEGACY_EDIT_SCHEMA_VERSION ||
    value.rendererSemanticsVersion !== LEGACY_IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    throw new Error('Schema-1 verified repository contract versions are unsupported.');
  }
  const sourceHash = parseHash(value.sourceHash);
  const currentBranch = parseVerifiedBranchName(value.currentBranch);
  if (!isRecord(value.branches) || !isRecord(value.snapshots) || !isRecord(value.revisions)) {
    throw new Error('Schema-1 verified repository maps are malformed.');
  }

  const branches: Record<string, RevisionId> = {};
  for (const [name, head] of Object.entries(value.branches)) {
    branches[parseVerifiedBranchName(name)] = parseRevisionId(head);
  }
  if (!hasOwn(branches, currentBranch)) {
    throw new Error('Schema-1 current branch is absent from the branch map.');
  }

  const snapshots: Record<string, VerifiedImageSnapshotV1> = {};
  for (const [rawId, rawSnapshot] of Object.entries(value.snapshots)) {
    const id = parseSnapshotId(rawId);
    if (!isRecord(rawSnapshot)) throw new Error(`Schema-1 snapshot ${id} is malformed.`);
    assertExactFields(rawSnapshot, SNAPSHOT_FIELDS, `Schema-1 snapshot ${id}`);
    if (parseSnapshotId(rawSnapshot.id) !== id || !isLegacyEditSettingsV1(rawSnapshot.edits)) {
      throw new Error(`Schema-1 snapshot ${id} has invalid identity content.`);
    }
    snapshots[id] = { id, edits: { ...rawSnapshot.edits } };
  }

  const revisions: Record<string, VerifiedImageRevisionV1> = {};
  for (const [rawId, rawRevision] of Object.entries(value.revisions)) {
    const id = parseRevisionId(rawId);
    if (!isRecord(rawRevision)) throw new Error(`Schema-1 revision ${id} is malformed.`);
    assertExactFields(rawRevision, REVISION_FIELDS, `Schema-1 revision ${id}`);
    if (parseRevisionId(rawRevision.id) !== id) {
      throw new Error(`Schema-1 revision map key does not match embedded ID: ${id}.`);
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
    if ((await computeLegacySnapshotId(sourceHash, snapshot.edits, digest)) !== snapshot.id) {
      throw new Error(`Schema-1 snapshot identity mismatch: ${snapshot.id}.`);
    }
  }
  for (const revision of Object.values(revisions)) {
    if (!hasOwn(snapshots, revision.snapshotId)) {
      throw new Error(`Schema-1 revision ${revision.id} references a missing snapshot.`);
    }
    for (const parentId of [revision.parentId, revision.mergeParentId]) {
      if (parentId && !hasOwn(revisions, parentId)) {
        throw new Error(`Schema-1 revision ${revision.id} references a missing parent.`);
      }
    }
    const { id: _id, ...identity } = revision;
    if ((await computeLegacyRevisionId(identity, digest)) !== revision.id) {
      throw new Error(`Schema-1 revision identity mismatch: ${revision.id}.`);
    }
  }
  for (const [branch, head] of Object.entries(branches)) {
    if (!hasOwn(revisions, head)) {
      throw new Error(`Schema-1 branch ${branch} references a missing head.`);
    }
  }

  const roots = Object.values(revisions).filter(
    (revision) => revision.parentId === null && revision.mergeParentId === null,
  );
  if (roots.length !== 1) {
    throw new Error(`Schema-1 repository must contain exactly one root; found ${roots.length}.`);
  }
  const visiting = new Set<RevisionId>();
  const visited = new Set<RevisionId>();
  const visit = (id: RevisionId): void => {
    if (visiting.has(id)) throw new Error(`Schema-1 revision graph contains a cycle at ${id}.`);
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
    throw new Error('Schema-1 repository contains unreachable revisions.');
  }
  const referencedSnapshots = new Set(
    Object.values(revisions).map((revision) => revision.snapshotId),
  );
  if (Object.keys(snapshots).some((id) => !referencedSnapshots.has(parseSnapshotId(id)))) {
    throw new Error('Schema-1 repository contains orphan snapshots.');
  }

  return copyLegacyRepository({
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: LEGACY_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: LEGACY_IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    currentBranch,
    branches,
    snapshots,
    revisions,
  });
};

export const migrateVerifiedRepositoryV1ToV2 = async (
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedRepositoryMigrationResult> => {
  const legacy = await verifyVerifiedImageRepositoryStateV1(value, dependencies);
  const snapshotIdMap: Record<string, SnapshotId> = {};
  const snapshots: Record<string, VerifiedImageSnapshotV2> = {};
  for (const oldId of Object.keys(legacy.snapshots).sort()) {
    const edits = migrateEditSettingsV1ToV2(legacy.snapshots[oldId]!.edits);
    const newId = await computeVerifiedSnapshotIdV2(legacy.sourceHash, edits, dependencies.digest);
    snapshotIdMap[oldId] = newId;
    snapshots[newId] = { id: newId, edits };
  }

  const revisionIdMap: Record<string, RevisionId> = {};
  const revisions: Record<string, VerifiedImageRevisionV2> = {};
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
      throw new Error('Schema-1 repository migration could not establish parent-first order.');
    }
    for (const oldId of ready.sort()) {
      const oldRevision = legacy.revisions[oldId]!;
      const revisionWithoutId: Omit<VerifiedImageRevisionV2, 'id'> = {
        snapshotId: snapshotIdMap[oldRevision.snapshotId]!,
        parentId: oldRevision.parentId ? revisionIdMap[oldRevision.parentId]! : null,
        mergeParentId: oldRevision.mergeParentId ? revisionIdMap[oldRevision.mergeParentId]! : null,
        message: oldRevision.message,
        createdAt: oldRevision.createdAt,
      };
      const newId = await computeRevisionId(
        {
          identityVersion: REVISION_IDENTITY_VERSION,
          ...revisionWithoutId,
        },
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
  const repository = await verifyVerifiedImageRepositoryStateV2(
    {
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      identityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: ORIENTATION_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: ORIENTATION_IMAGE_EDIT_SEMANTICS_VERSION,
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
