import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { canonical, type CanonicalObject } from '../../shared/src/json/canonical';
import {
  migrateVerifiedRepositoryV2ToV3,
  verifyVerifiedImageRepositoryStateV3,
  type EditSettingsV2,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryStateV2,
} from '../src';

const SOURCE_HASH = `sha256:${'2'.repeat(64)}` as const;
const oldEdits = (brightness = 100): EditSettingsV2 => ({
  rotationQuarterTurns: 1,
  flipHorizontal: 1,
  flipVertical: 0,
  brightness,
  contrast: 100,
  saturation: 100,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  hue: 0,
});
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const snapshotId = (edits: EditSettingsV2): SnapshotId =>
  `imagevc-snapshot-v1-sha256:${digest(
    canonical({
      identityVersion: 1,
      sourceHash: SOURCE_HASH,
      editSchemaVersion: 2,
      rendererSemanticsVersion: 'imagevc-rgba-v2',
      edits,
    } as unknown as CanonicalObject),
  )}` as SnapshotId;
const revisionId = (input: {
  snapshotId: SnapshotId;
  parentId: RevisionId | null;
  mergeParentId: RevisionId | null;
  message: string;
  createdAt: string;
}): RevisionId =>
  `imagevc-revision-v1-sha256:${digest(
    canonical({ identityVersion: 1, ...input } as unknown as CanonicalObject),
  )}` as RevisionId;

const fixture = (): VerifiedImageRepositoryStateV2 => {
  const baseSnapshot = snapshotId(oldEdits());
  const changedSnapshot = snapshotId(oldEdits(125));
  const root = revisionId({
    snapshotId: baseSnapshot,
    parentId: null,
    mergeParentId: null,
    message: 'Root',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  const main = revisionId({
    snapshotId: changedSnapshot,
    parentId: root,
    mergeParentId: null,
    message: 'Main',
    createdAt: '2026-01-02T00:00:00.000Z',
  });
  const metadata = revisionId({
    snapshotId: changedSnapshot,
    parentId: main,
    mergeParentId: null,
    message: 'Metadata',
    createdAt: '2026-01-03T00:00:00.000Z',
  });
  const topic = revisionId({
    snapshotId: baseSnapshot,
    parentId: root,
    mergeParentId: null,
    message: 'Topic',
    createdAt: '2026-01-04T00:00:00.000Z',
  });
  const merge = revisionId({
    snapshotId: changedSnapshot,
    parentId: metadata,
    mergeParentId: topic,
    message: 'Merge topic',
    createdAt: '2026-01-05T00:00:00.000Z',
  });
  return {
    repositoryVersion: 1,
    identityVersion: 1,
    editSchemaVersion: 2,
    rendererSemanticsVersion: 'imagevc-rgba-v2',
    sourceHash: SOURCE_HASH,
    currentBranch: 'main',
    branches: { topic, main: merge, release: merge },
    snapshots: {
      [baseSnapshot]: { id: baseSnapshot, edits: oldEdits() },
      [changedSnapshot]: { id: changedSnapshot, edits: oldEdits(125) },
    },
    revisions: {
      [root]: {
        id: root,
        snapshotId: baseSnapshot,
        parentId: null,
        mergeParentId: null,
        message: 'Root',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      [main]: {
        id: main,
        snapshotId: changedSnapshot,
        parentId: root,
        mergeParentId: null,
        message: 'Main',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
      [metadata]: {
        id: metadata,
        snapshotId: changedSnapshot,
        parentId: main,
        mergeParentId: null,
        message: 'Metadata',
        createdAt: '2026-01-03T00:00:00.000Z',
      },
      [topic]: {
        id: topic,
        snapshotId: baseSnapshot,
        parentId: root,
        mergeParentId: null,
        message: 'Topic',
        createdAt: '2026-01-04T00:00:00.000Z',
      },
      [merge]: {
        id: merge,
        snapshotId: changedSnapshot,
        parentId: metadata,
        mergeParentId: topic,
        message: 'Merge topic',
        createdAt: '2026-01-05T00:00:00.000Z',
      },
    },
  };
};

describe('verified repository schema-2 to schema-3 migration', () => {
  it('re-identifies every snapshot and parent-first revision while preserving topology and reuse', async () => {
    const input = fixture();
    const before = structuredClone(input);
    const result = await migrateVerifiedRepositoryV2ToV3(input);
    await expect(verifyVerifiedImageRepositoryStateV3(result.repository)).resolves.toEqual(
      result.repository,
    );
    expect(result.repository.editSchemaVersion).toBe(3);
    expect(result.repository.rendererSemanticsVersion).toBe('imagevc-rgba-v3');
    expect(Object.keys(result.snapshotIdMap)).toHaveLength(2);
    expect(Object.keys(result.revisionIdMap)).toHaveLength(5);
    expect(result.repository.branches.release).toBe(result.repository.branches.main);
    const metadata =
      result.repository.revisions[
        result.revisionIdMap[input.revisions[input.branches.main!]!.parentId!]!
      ]!;
    const main = result.repository.revisions[metadata.parentId!]!;
    expect(metadata.snapshotId).toBe(main.snapshotId);
    expect(result.repository.snapshots[metadata.snapshotId]!.edits).toEqual({
      cropEnabled: 0,
      cropX: 0,
      cropY: 0,
      cropWidth: 0,
      cropHeight: 0,
      ...oldEdits(125),
    });
    expect(input).toEqual(before);
  });

  it('is insertion-order independent and defensive', async () => {
    const input = fixture();
    const reversed = {
      ...input,
      branches: Object.fromEntries(Object.entries(input.branches).reverse()),
      snapshots: Object.fromEntries(Object.entries(input.snapshots).reverse()),
      revisions: Object.fromEntries(Object.entries(input.revisions).reverse()),
    } as VerifiedImageRepositoryStateV2;
    expect(await migrateVerifiedRepositoryV2ToV3(reversed)).toEqual(
      await migrateVerifiedRepositoryV2ToV3(input),
    );
    const result = await migrateVerifiedRepositoryV2ToV3(input);
    result.repository.snapshots[Object.keys(result.repository.snapshots)[0]!]!.edits.cropEnabled =
      1;
    expect(input.snapshots[Object.keys(input.snapshots)[0]!]!.edits).not.toHaveProperty(
      'cropEnabled',
    );
  });

  it.each([
    (repository: VerifiedImageRepositoryStateV2) => ({ ...repository, editSchemaVersion: 3 }),
    (repository: VerifiedImageRepositoryStateV2) => ({
      ...repository,
      branches: { main: `imagevc-revision-v1-sha256:${'f'.repeat(64)}` as RevisionId },
    }),
    (repository: VerifiedImageRepositoryStateV2) => {
      const [id, revision] = Object.entries(repository.revisions)[1]!;
      return {
        ...repository,
        revisions: { ...repository.revisions, [id]: { ...revision, parentId: id as RevisionId } },
      };
    },
  ])('fails closed for unsupported, disconnected, or cyclic repositories', async (mutate) => {
    await expect(migrateVerifiedRepositoryV2ToV3(mutate(fixture()))).rejects.toThrow();
  });
});
