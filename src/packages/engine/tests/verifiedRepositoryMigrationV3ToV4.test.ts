import { describe, expect, it } from 'vitest';

import {
  CROP_EDIT_SCHEMA_VERSION,
  CROP_IMAGE_EDIT_SEMANTICS_VERSION,
  DEFAULT_EDITS,
  REVISION_IDENTITY_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  computeRevisionId,
  computeVerifiedSnapshotIdV3,
  migrateEditSettingsV3ToV4,
  migrateVerifiedRepositoryV3ToV4,
  verifyVerifiedImageRepositoryStateV4,
  type EditSettingsV3,
  type Hash,
  type VerifiedImageRepositoryStateV3,
} from '../src';

const sourceHash = `sha256:${'1'.repeat(64)}` as Hash;
const editsV3: EditSettingsV3 = {
  cropEnabled: 1,
  cropX: 1,
  cropY: 2,
  cropWidth: 3,
  cropHeight: 4,
  rotationQuarterTurns: 1,
  flipHorizontal: 1,
  flipVertical: 0,
  brightness: 110,
  contrast: 90,
  saturation: 80,
  grayscale: 5,
  sepia: 6,
  invert: 7,
  hue: 8,
};

const repositoryV3 = async (): Promise<VerifiedImageRepositoryStateV3> => {
  const snapshotId = await computeVerifiedSnapshotIdV3(sourceHash, editsV3);
  const revisionId = await computeRevisionId({
    identityVersion: REVISION_IDENTITY_VERSION,
    snapshotId,
    parentId: null,
    mergeParentId: null,
    message: 'Import fixture.png',
    createdAt: '2026-08-09T10:00:00.000Z',
  });
  return {
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: CROP_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: CROP_IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    currentBranch: 'main',
    branches: { main: revisionId, release: revisionId },
    snapshots: { [snapshotId]: { id: snapshotId, edits: { ...editsV3 } } },
    revisions: {
      [revisionId]: {
        id: revisionId,
        snapshotId,
        parentId: null,
        mergeParentId: null,
        message: 'Import fixture.png',
        createdAt: '2026-08-09T10:00:00.000Z',
      },
    },
  };
};

describe('verified repository schema 3 to 4 migration', () => {
  it('adds canonical disabled resize and rewrites complete deterministic identities', async () => {
    const input = await repositoryV3();
    const before = structuredClone(input);
    const migrated = await migrateVerifiedRepositoryV3ToV4(input);
    const oldSnapshotId = Object.keys(input.snapshots)[0]!;
    const oldRevisionId = Object.keys(input.revisions)[0]!;
    const newSnapshotId = migrated.snapshotIdMap[oldSnapshotId]!;
    const newRevisionId = migrated.revisionIdMap[oldRevisionId]!;

    expect(migrated.repository.snapshots[newSnapshotId]!.edits).toEqual({
      ...editsV3,
      resizeEnabled: 0,
      resizeWidth: 0,
      resizeHeight: 0,
    });
    expect(newSnapshotId).not.toBe(oldSnapshotId);
    expect(newRevisionId).not.toBe(oldRevisionId);
    expect(migrated.repository.branches).toEqual({ main: newRevisionId, release: newRevisionId });
    await expect(verifyVerifiedImageRepositoryStateV4(migrated.repository)).resolves.toEqual(
      migrated.repository,
    );
    expect(input).toEqual(before);
  });

  it('is insertion-order independent and returns defensive maps', async () => {
    const input = await repositoryV3();
    const reordered = {
      ...input,
      branches: { release: input.branches.release!, main: input.branches.main! },
      snapshots: Object.fromEntries(Object.entries(input.snapshots).reverse()),
      revisions: Object.fromEntries(Object.entries(input.revisions).reverse()),
    };
    const first = await migrateVerifiedRepositoryV3ToV4(input);
    const second = await migrateVerifiedRepositoryV3ToV4(reordered);
    expect(second).toEqual(first);
    first.snapshotIdMap.changed = Object.values(first.snapshotIdMap)[0]!;
    expect(second.snapshotIdMap).not.toHaveProperty('changed');
  });

  it('rejects malformed versions and canonicalizes only complete schema-3 edits', async () => {
    expect(migrateEditSettingsV3ToV4(editsV3)).toEqual({
      ...editsV3,
      resizeEnabled: DEFAULT_EDITS.resizeEnabled,
      resizeWidth: DEFAULT_EDITS.resizeWidth,
      resizeHeight: DEFAULT_EDITS.resizeHeight,
    });
    await expect(
      migrateVerifiedRepositoryV3ToV4({ ...(await repositoryV3()), editSchemaVersion: 4 }),
    ).rejects.toThrow(/unsupported/);
    expect(() => migrateEditSettingsV3ToV4({ ...editsV3, cropWidth: 0 })).toThrow();
  });
});
