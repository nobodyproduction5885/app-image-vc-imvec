import { describe, expect, it } from 'vitest';

import { DEFAULT_EDITS } from '../src/imageVersioning.js';
import {
  REVISION_IDENTITY_VERSION,
  computeRevisionId,
  type RevisionId,
  type SnapshotId,
} from '../src/revisionIdentity.js';
import { type Hash } from '../src/types.js';
import {
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  TONE_EDIT_SCHEMA_VERSION,
  TONE_IMAGE_EDIT_SEMANTICS_VERSION,
  computeVerifiedSnapshotIdV4,
  migrateEditSettingsV4ToV5,
  migrateVerifiedRepositoryV4ToV5,
  verifyVerifiedImageRepositoryStateV4,
  type EditSettingsV4,
  type VerifiedImageRepositoryStateV4,
  type VerifiedImageRevisionV4,
} from '../src/verifiedRepositoryMigrationV4ToV5.js';
import {
  VERIFIED_REPOSITORY_VERSION,
  verifyVerifiedImageRepositoryState,
} from '../src/verifiedImageVersioning.js';

const SOURCE_HASH = `sha256:${'4'.repeat(64)}` as Hash;
const ROOT_TIME = '2026-08-12T10:00:00.000Z';

const editsV4 = (overrides: Partial<EditSettingsV4> = {}): EditSettingsV4 => ({
  cropEnabled: 0,
  cropX: 0,
  cropY: 0,
  cropWidth: 0,
  cropHeight: 0,
  resizeEnabled: 0,
  resizeWidth: 0,
  resizeHeight: 0,
  rotationQuarterTurns: 0,
  flipHorizontal: 0,
  flipVertical: 0,
  brightness: 100,
  contrast: 100,
  saturation: 100,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  hue: 0,
  ...overrides,
});

const revision = async (
  snapshotId: SnapshotId,
  parentId: RevisionId | null,
  mergeParentId: RevisionId | null,
  message: string,
  createdAt: string,
): Promise<VerifiedImageRevisionV4> => {
  const identity = {
    identityVersion: REVISION_IDENTITY_VERSION,
    snapshotId,
    parentId,
    mergeParentId,
    message,
    createdAt,
  };
  return {
    id: await computeRevisionId(identity),
    snapshotId,
    parentId,
    mergeParentId,
    message,
    createdAt,
  };
};

const repositoryV4 = async (): Promise<VerifiedImageRepositoryStateV4> => {
  const editSequence = [
    editsV4(),
    editsV4({ brightness: 112 }),
    editsV4({ contrast: 88 }),
    editsV4({ brightness: 112, contrast: 88, saturation: 90 }),
  ];
  const snapshotIds = await Promise.all(
    editSequence.map((edits) => computeVerifiedSnapshotIdV4(SOURCE_HASH, edits)),
  );
  const root = await revision(snapshotIds[0]!, null, null, 'Import fixture.png', ROOT_TIME);
  const main = await revision(
    snapshotIds[1]!,
    root.id,
    null,
    'Raise brightness',
    '2026-08-12T10:01:00.000Z',
  );
  const topic = await revision(
    snapshotIds[2]!,
    root.id,
    null,
    'Lower contrast',
    '2026-08-12T10:02:00.000Z',
  );
  const merge = await revision(
    snapshotIds[3]!,
    main.id,
    topic.id,
    'Merge topic',
    '2026-08-12T10:03:00.000Z',
  );
  return {
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash: SOURCE_HASH,
    currentBranch: 'main',
    branches: { main: merge.id, topic: topic.id },
    snapshots: Object.fromEntries(
      snapshotIds.map((id, index) => [id, { id, edits: { ...editSequence[index]! } }]),
    ),
    revisions: Object.fromEntries([root, main, topic, merge].map((entry) => [entry.id, entry])),
  };
};

describe('verified repository schema 4 to 5 migration', () => {
  it('adds canonical disabled tone groups and rewrites the complete graph', async () => {
    const input = await repositoryV4();
    const before = structuredClone(input);
    const result = await migrateVerifiedRepositoryV4ToV5(input);

    expect(result.repository).toMatchObject({
      editSchemaVersion: TONE_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: TONE_IMAGE_EDIT_SEMANTICS_VERSION,
      sourceHash: SOURCE_HASH,
      currentBranch: 'main',
    });
    expect(Object.keys(result.snapshotIdMap)).toHaveLength(4);
    expect(Object.keys(result.revisionIdMap)).toHaveLength(4);
    for (const [oldId, newId] of Object.entries(result.snapshotIdMap)) {
      const migrated = result.repository.snapshots[newId]!;
      expect(newId).not.toBe(oldId);
      expect(migrated.edits).toEqual({
        ...input.snapshots[oldId]!.edits,
        levelsEnabled: 0,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
        channelGainsEnabled: 0,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
      });
    }
    const oldMerge = input.revisions[input.branches.main!]!;
    const newMerge = result.repository.revisions[result.repository.branches.main!]!;
    expect(newMerge.parentId).toBe(result.revisionIdMap[oldMerge.parentId!]);
    expect(newMerge.mergeParentId).toBe(result.revisionIdMap[oldMerge.mergeParentId!]);
    expect(result.repository.branches.topic).toBe(result.revisionIdMap[input.branches.topic!]);
    await expect(verifyVerifiedImageRepositoryState(result.repository)).resolves.toEqual(
      result.repository,
    );
    expect(input).toEqual(before);
  });

  it('is insertion-order independent and returns defensive identity maps', async () => {
    const input = await repositoryV4();
    const reordered = {
      ...input,
      branches: Object.fromEntries(Object.entries(input.branches).reverse()),
      snapshots: Object.fromEntries(Object.entries(input.snapshots).reverse()),
      revisions: Object.fromEntries(Object.entries(input.revisions).reverse()),
    };
    const first = await migrateVerifiedRepositoryV4ToV5(input);
    const second = await migrateVerifiedRepositoryV4ToV5(reordered);
    expect(second).toEqual(first);
    first.snapshotIdMap.changed = Object.values(first.snapshotIdMap)[0]!;
    first.revisionIdMap.changed = Object.values(first.revisionIdMap)[0]!;
    expect(second.snapshotIdMap).not.toHaveProperty('changed');
    expect(second.revisionIdMap).not.toHaveProperty('changed');
  });

  it('pins exact schema-4 edits and fails closed on malformed historical identity', async () => {
    expect(migrateEditSettingsV4ToV5(editsV4({ brightness: 101.5 }))).toEqual({
      ...DEFAULT_EDITS,
      brightness: 101.5,
    });

    const extraTone = await repositoryV4();
    const extraSnapshot = Object.values(extraTone.snapshots)[0]!;
    (extraSnapshot.edits as EditSettingsV4 & { levelsEnabled: number }).levelsEnabled = 0;
    await expect(verifyVerifiedImageRepositoryStateV4(extraTone)).rejects.toThrow(/edit settings/i);

    const identityMismatch = await repositoryV4();
    Object.values(identityMismatch.snapshots)[0]!.edits.brightness = 99;
    await expect(migrateVerifiedRepositoryV4ToV5(identityMismatch)).rejects.toThrow(
      /identity mismatch/i,
    );

    await expect(
      migrateVerifiedRepositoryV4ToV5({
        ...(await repositoryV4()),
        rendererSemanticsVersion: TONE_IMAGE_EDIT_SEMANTICS_VERSION,
      }),
    ).rejects.toThrow(/unsupported/i);
  });
});
