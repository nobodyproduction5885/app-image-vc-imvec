import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { canonical, type CanonicalObject } from '../../shared/src/json/canonical';
import {
  migrateVerifiedRepositoryV1ToV2,
  verifyVerifiedImageRepositoryStateV2,
  type LegacyEditSettingsV1,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryStateV1,
} from '../src';

const SOURCE_HASH = `sha256:${'0'.repeat(64)}` as const;
const oldEdits = (brightness = 100): LegacyEditSettingsV1 => ({
  brightness,
  contrast: 100,
  saturation: 100,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  hue: 0,
});
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const snapshotId = (edits: LegacyEditSettingsV1): SnapshotId =>
  `imagevc-snapshot-v1-sha256:${digest(
    canonical({
      identityVersion: 1,
      sourceHash: SOURCE_HASH,
      editSchemaVersion: 1,
      rendererSemanticsVersion: 'imagevc-rgba-v1',
      edits,
    } as unknown as CanonicalObject),
  )}` as SnapshotId;
const revisionId = (input: {
  snapshotId: string;
  parentId: string | null;
  mergeParentId: string | null;
  message: string;
  createdAt: string;
}): RevisionId =>
  `imagevc-revision-v1-sha256:${digest(
    canonical({ identityVersion: 1, ...input } as CanonicalObject),
  )}` as RevisionId;

const createOldRepository = (): VerifiedImageRepositoryStateV1 => {
  const rootSnapshot = snapshotId(oldEdits());
  const mainSnapshot = snapshotId(oldEdits(120));
  const topicSnapshot = snapshotId(oldEdits(80));
  const root = revisionId({
    snapshotId: rootSnapshot,
    parentId: null,
    mergeParentId: null,
    message: 'Root',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  const main = revisionId({
    snapshotId: mainSnapshot,
    parentId: root,
    mergeParentId: null,
    message: 'Main edit',
    createdAt: '2026-01-02T00:00:00.000Z',
  });
  const topic = revisionId({
    snapshotId: topicSnapshot,
    parentId: root,
    mergeParentId: null,
    message: 'Topic edit',
    createdAt: '2026-01-03T00:00:00.000Z',
  });
  const metadata = revisionId({
    snapshotId: topicSnapshot,
    parentId: topic,
    mergeParentId: null,
    message: 'Topic metadata',
    createdAt: '2026-01-04T00:00:00.000Z',
  });
  const merge = revisionId({
    snapshotId: topicSnapshot,
    parentId: main,
    mergeParentId: metadata,
    message: 'Merge topic',
    createdAt: '2026-01-05T00:00:00.000Z',
  });
  return {
    repositoryVersion: 1,
    identityVersion: 1,
    editSchemaVersion: 1,
    rendererSemanticsVersion: 'imagevc-rgba-v1',
    sourceHash: SOURCE_HASH,
    currentBranch: 'main',
    branches: { main: merge, topic: metadata },
    snapshots: {
      [rootSnapshot]: { id: rootSnapshot, edits: oldEdits() },
      [mainSnapshot]: { id: mainSnapshot, edits: oldEdits(120) },
      [topicSnapshot]: { id: topicSnapshot, edits: oldEdits(80) },
    },
    revisions: {
      [root]: {
        id: root,
        snapshotId: rootSnapshot,
        parentId: null,
        mergeParentId: null,
        message: 'Root',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      [main]: {
        id: main,
        snapshotId: mainSnapshot,
        parentId: root,
        mergeParentId: null,
        message: 'Main edit',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
      [topic]: {
        id: topic,
        snapshotId: topicSnapshot,
        parentId: root,
        mergeParentId: null,
        message: 'Topic edit',
        createdAt: '2026-01-03T00:00:00.000Z',
      },
      [metadata]: {
        id: metadata,
        snapshotId: topicSnapshot,
        parentId: topic,
        mergeParentId: null,
        message: 'Topic metadata',
        createdAt: '2026-01-04T00:00:00.000Z',
      },
      [merge]: {
        id: merge,
        snapshotId: topicSnapshot,
        parentId: main,
        mergeParentId: metadata,
        message: 'Merge topic',
        createdAt: '2026-01-05T00:00:00.000Z',
      },
    },
  };
};

describe('verified repository v1 to schema-v2 migration', () => {
  it('re-identifies snapshots and parent-first revisions while preserving topology and reuse', async () => {
    const input = createOldRepository();
    const before = structuredClone(input);
    const result = await migrateVerifiedRepositoryV1ToV2(input);

    await expect(verifyVerifiedImageRepositoryStateV2(result.repository)).resolves.toEqual(
      result.repository,
    );
    expect(result.repository.editSchemaVersion).toBe(2);
    expect(result.repository.rendererSemanticsVersion).toBe('imagevc-rgba-v2');
    expect(result.repository.currentBranch).toBe('main');
    expect(Object.keys(result.snapshotIdMap)).toHaveLength(3);
    expect(Object.keys(result.revisionIdMap)).toHaveLength(5);
    expect(result.repository.branches).toEqual({
      main: result.revisionIdMap[input.branches.main!],
      topic: result.revisionIdMap[input.branches.topic!],
    });

    const oldTopicSnapshot = input.revisions[input.branches.topic!]!.snapshotId;
    const migratedTopicHead = result.repository.revisions[result.repository.branches.topic!]!;
    const migratedTopicParent = result.repository.revisions[migratedTopicHead.parentId!]!;
    expect(migratedTopicHead.snapshotId).toBe(result.snapshotIdMap[oldTopicSnapshot]);
    expect(migratedTopicParent.snapshotId).toBe(migratedTopicHead.snapshotId);
    expect(result.repository.snapshots[migratedTopicHead.snapshotId]!.edits).toEqual({
      rotationQuarterTurns: 0,
      flipHorizontal: 0,
      flipVertical: 0,
      ...oldEdits(80),
    });
    expect(input).toEqual(before);
  });

  it('is independent of map insertion order and returns defensive outputs', async () => {
    const input = createOldRepository();
    const reversed: VerifiedImageRepositoryStateV1 = {
      ...input,
      branches: Object.fromEntries(Object.entries(input.branches).reverse()),
      snapshots: Object.fromEntries(Object.entries(input.snapshots).reverse()),
      revisions: Object.fromEntries(Object.entries(input.revisions).reverse()),
    };
    const first = await migrateVerifiedRepositoryV1ToV2(input);
    const second = await migrateVerifiedRepositoryV1ToV2(reversed);
    expect(second).toEqual(first);
    first.repository.snapshots[Object.keys(first.repository.snapshots)[0]!]!.edits.brightness = 199;
    expect(input.snapshots[Object.keys(input.snapshots)[0]!]!.edits.brightness).not.toBe(199);
  });

  it.each([
    (repository: VerifiedImageRepositoryStateV1) => ({ ...repository, editSchemaVersion: 2 }),
    (repository: VerifiedImageRepositoryStateV1) => ({
      ...repository,
      branches: { main: `imagevc-revision-v1-sha256:${'f'.repeat(64)}` },
    }),
    (repository: VerifiedImageRepositoryStateV1) => {
      const [id, revision] = Object.entries(repository.revisions)[1]!;
      return {
        ...repository,
        revisions: { ...repository.revisions, [id]: { ...revision, parentId: id } },
      };
    },
  ])('fails closed for unsupported or malformed repositories', async (mutate) => {
    await expect(migrateVerifiedRepositoryV1ToV2(mutate(createOldRepository()))).rejects.toThrow();
  });
});
