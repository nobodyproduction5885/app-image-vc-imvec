import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  buildVerifiedRevisionGraph,
  compareVerifiedImageRevisions,
  findVerifiedRevisionMergeBase,
  isVerifiedRevisionAncestor,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryState,
} from '../src/index.js';

const revisionId = (character: string): RevisionId =>
  ('imagevc-revision-v1-sha256:' + character.repeat(64)) as RevisionId;
const snapshotId = (character: string): SnapshotId =>
  ('imagevc-snapshot-v1-sha256:' + character.repeat(64)) as SnapshotId;

const ROOT = revisionId('1');
const LEFT = revisionId('2');
const RIGHT = revisionId('3');
const LEFT_HEAD = revisionId('4');
const RIGHT_HEAD = revisionId('5');
const MERGE = revisionId('6');
const METADATA = revisionId('7');

const ROOT_SNAPSHOT = snapshotId('a');
const LEFT_SNAPSHOT = snapshotId('b');
const RIGHT_SNAPSHOT = snapshotId('c');
const LEFT_HEAD_SNAPSHOT = snapshotId('d');
const RIGHT_HEAD_SNAPSHOT = snapshotId('e');
const MERGE_SNAPSHOT = snapshotId('f');

const revision = (
  id: RevisionId,
  snapshot: SnapshotId,
  parentId: RevisionId | null,
  mergeParentId: RevisionId | null,
  message: string,
  createdAt: string,
) => ({
  id,
  snapshotId: snapshot,
  parentId,
  mergeParentId,
  message,
  createdAt,
});

const repositoryFixture = (): VerifiedImageRepositoryState =>
  ({
    repositoryVersion: 1,
    identityVersion: 1,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash: 'sha256:' + 'a'.repeat(64),
    currentBranch: 'main',
    branches: {
      zeta: MERGE,
      topic: RIGHT_HEAD,
      main: METADATA,
      alpha: MERGE,
    },
    revisions: {
      [ROOT]: revision(ROOT, ROOT_SNAPSHOT, null, null, 'Root', '2026-01-01T00:00:00.000Z'),
      [LEFT]: revision(LEFT, LEFT_SNAPSHOT, ROOT, null, 'Left', '2026-01-01T00:01:00.000Z'),
      [RIGHT]: revision(RIGHT, RIGHT_SNAPSHOT, ROOT, null, 'Right', '2026-01-01T00:01:00.000Z'),
      [LEFT_HEAD]: revision(
        LEFT_HEAD,
        LEFT_HEAD_SNAPSHOT,
        LEFT,
        null,
        'Left head',
        '2026-01-01T00:02:00.000Z',
      ),
      [RIGHT_HEAD]: revision(
        RIGHT_HEAD,
        RIGHT_HEAD_SNAPSHOT,
        RIGHT,
        null,
        'Right head',
        '2026-01-01T00:02:00.000Z',
      ),
      [MERGE]: revision(
        MERGE,
        MERGE_SNAPSHOT,
        LEFT_HEAD,
        RIGHT_HEAD,
        'Merge topic',
        '2026-01-01T00:03:00.000Z',
      ),
      [METADATA]: revision(
        METADATA,
        MERGE_SNAPSHOT,
        MERGE,
        null,
        'Metadata only',
        '2026-01-01T00:04:00.000Z',
      ),
    },
    snapshots: {
      [ROOT_SNAPSHOT]: {
        id: ROOT_SNAPSHOT,
        edits: { ...DEFAULT_EDITS },
      },
      [LEFT_SNAPSHOT]: {
        id: LEFT_SNAPSHOT,
        edits: { ...DEFAULT_EDITS, brightness: 110 },
      },
      [RIGHT_SNAPSHOT]: {
        id: RIGHT_SNAPSHOT,
        edits: { ...DEFAULT_EDITS, contrast: 120 },
      },
      [LEFT_HEAD_SNAPSHOT]: {
        id: LEFT_HEAD_SNAPSHOT,
        edits: { ...DEFAULT_EDITS, brightness: 130 },
      },
      [RIGHT_HEAD_SNAPSHOT]: {
        id: RIGHT_HEAD_SNAPSHOT,
        edits: { ...DEFAULT_EDITS, contrast: 140 },
      },
      [MERGE_SNAPSHOT]: {
        id: MERGE_SNAPSHOT,
        edits: {
          ...DEFAULT_EDITS,
          brightness: 130,
          contrast: 140,
        },
      },
    },
  }) as VerifiedImageRepositoryState;

describe('verified revision graph', () => {
  it('orders nodes, labels, roots, and merge edges deterministically', () => {
    const repository = repositoryFixture();
    const graph = buildVerifiedRevisionGraph(repository);

    expect(graph.nodes.map((node) => node.revisionId)).toEqual([
      METADATA,
      MERGE,
      LEFT_HEAD,
      RIGHT_HEAD,
      LEFT,
      RIGHT,
      ROOT,
    ]);
    expect(graph.nodes.find((node) => node.revisionId === MERGE)?.branches).toEqual([
      'alpha',
      'zeta',
    ]);
    expect(graph.roots).toEqual([ROOT]);
    expect(graph.edges.filter((edge) => edge.fromRevisionId === MERGE)).toEqual([
      {
        fromRevisionId: MERGE,
        toRevisionId: LEFT_HEAD,
        kind: 'parent',
      },
      {
        fromRevisionId: MERGE,
        toRevisionId: RIGHT_HEAD,
        kind: 'merge-parent',
      },
    ]);
  });

  it('is independent of map insertion order and does not mutate input', () => {
    const repository = repositoryFixture();
    const before = structuredClone(repository);
    const reordered = structuredClone(repository);
    reordered.branches = Object.fromEntries(Object.entries(reordered.branches).reverse());
    reordered.revisions = Object.fromEntries(Object.entries(reordered.revisions).reverse());
    reordered.snapshots = Object.fromEntries(Object.entries(reordered.snapshots).reverse());

    expect(buildVerifiedRevisionGraph(reordered)).toEqual(buildVerifiedRevisionGraph(repository));
    expect(repository).toEqual(before);
  });

  it('returns defensive graph and comparison arrays', () => {
    const repository = repositoryFixture();
    const graph = buildVerifiedRevisionGraph(repository);
    graph.nodes[1]!.branches.push('mutated');
    graph.edges.pop();
    graph.roots.push(MERGE);
    graph.branchHeads.extra = ROOT;

    const comparison = compareVerifiedImageRevisions(repository, LEFT_HEAD, RIGHT_HEAD);
    comparison.leftUniqueRevisionIds.push(ROOT);
    comparison.leftBranches.push('mutated');
    comparison.editDifferences[0]!.left = 999;

    const rebuilt = buildVerifiedRevisionGraph(repository);
    const recomputed = compareVerifiedImageRevisions(repository, LEFT_HEAD, RIGHT_HEAD);
    expect(rebuilt.nodes.find((node) => node.revisionId === MERGE)?.branches).toEqual([
      'alpha',
      'zeta',
    ]);
    expect(rebuilt.roots).toEqual([ROOT]);
    expect(recomputed.leftUniqueRevisionIds).toEqual([LEFT_HEAD, LEFT]);
    expect(recomputed.leftBranches).toEqual([]);
    expect(recomputed.editDifferences[0]!.left).not.toBe(999);
  });
});

describe('verified revision comparison', () => {
  it('classifies identical and both ancestor directions', () => {
    const repository = repositoryFixture();

    expect(compareVerifiedImageRevisions(repository, MERGE, MERGE).relationship).toBe('identical');
    expect(compareVerifiedImageRevisions(repository, ROOT, METADATA).relationship).toBe(
      'left-ancestor',
    );
    expect(compareVerifiedImageRevisions(repository, METADATA, ROOT).relationship).toBe(
      'right-ancestor',
    );
    expect(isVerifiedRevisionAncestor(repository, RIGHT_HEAD, METADATA)).toBe(true);
  });

  it('reports divergence, merge base, and actual newest-first unique IDs', () => {
    const comparison = compareVerifiedImageRevisions(repositoryFixture(), LEFT_HEAD, RIGHT_HEAD);

    expect(comparison).toMatchObject({
      relationship: 'diverged',
      mergeBaseRevisionId: ROOT,
      leftDistanceFromBase: 2,
      rightDistanceFromBase: 2,
      leftAheadCount: 2,
      rightAheadCount: 2,
    });
    expect(comparison.leftUniqueRevisionIds).toEqual([LEFT_HEAD, LEFT]);
    expect(comparison.rightUniqueRevisionIds).toEqual([RIGHT_HEAD, RIGHT]);
  });

  it('keeps metadata-only revisions distinct while reporting snapshot reuse', () => {
    const comparison = compareVerifiedImageRevisions(repositoryFixture(), MERGE, METADATA);

    expect(comparison.relationship).toBe('left-ancestor');
    expect(comparison.sameSnapshot).toBe(true);
    expect(comparison.editDifferences).toEqual([]);
    expect(comparison.rightUniqueRevisionIds).toEqual([METADATA]);
  });

  it('reports crop as one defensive grouped difference separate from scalar edits', () => {
    const repository = repositoryFixture();
    repository.snapshots[LEFT_SNAPSHOT]!.edits = {
      ...repository.snapshots[LEFT_SNAPSHOT]!.edits,
      cropEnabled: 1,
      cropX: 1,
      cropY: 2,
      cropWidth: 3,
      cropHeight: 4,
    };
    repository.snapshots[RIGHT_SNAPSHOT]!.edits = {
      ...repository.snapshots[RIGHT_SNAPSHOT]!.edits,
      cropEnabled: 1,
      cropX: 5,
      cropY: 6,
      cropWidth: 7,
      cropHeight: 8,
    };

    const comparison = compareVerifiedImageRevisions(repository, LEFT, RIGHT);
    expect(comparison.cropDifference).toEqual({
      left: { cropEnabled: 1, cropX: 1, cropY: 2, cropWidth: 3, cropHeight: 4 },
      right: { cropEnabled: 1, cropX: 5, cropY: 6, cropWidth: 7, cropHeight: 8 },
    });
    expect(comparison.editDifferences.map((difference) => difference.key)).toEqual([
      'brightness',
      'contrast',
    ]);
    comparison.cropDifference!.left.cropX = 999;
    expect(compareVerifiedImageRevisions(repository, LEFT, RIGHT).cropDifference?.left.cropX).toBe(
      1,
    );
  });

  it('reports resize as one defensive grouped difference', () => {
    const repository = repositoryFixture();
    repository.snapshots[LEFT_SNAPSHOT]!.edits = {
      ...repository.snapshots[LEFT_SNAPSHOT]!.edits,
      resizeEnabled: 1,
      resizeWidth: 640,
      resizeHeight: 360,
    };
    repository.snapshots[RIGHT_SNAPSHOT]!.edits = {
      ...repository.snapshots[RIGHT_SNAPSHOT]!.edits,
      resizeEnabled: 1,
      resizeWidth: 320,
      resizeHeight: 180,
    };

    const comparison = compareVerifiedImageRevisions(repository, LEFT, RIGHT);
    expect(comparison.resizeDifference).toEqual({
      left: { resizeEnabled: 1, resizeWidth: 640, resizeHeight: 360 },
      right: { resizeEnabled: 1, resizeWidth: 320, resizeHeight: 180 },
    });
    comparison.resizeDifference!.left.resizeWidth = 1;
    expect(
      compareVerifiedImageRevisions(repository, LEFT, RIGHT).resizeDifference?.left.resizeWidth,
    ).toBe(640);
  });

  it('reports levels and channel gains as separate defensive grouped differences', () => {
    const repository = repositoryFixture();
    repository.snapshots[LEFT_SNAPSHOT]!.edits = {
      ...repository.snapshots[LEFT_SNAPSHOT]!.edits,
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 220,
      outputBlack: 5,
      outputWhite: 245,
      channelGainsEnabled: 1,
      redGain: 80,
      greenGain: 100,
      blueGain: 125,
    };
    repository.snapshots[RIGHT_SNAPSHOT]!.edits = {
      ...repository.snapshots[RIGHT_SNAPSHOT]!.edits,
      levelsEnabled: 1,
      inputBlack: 20,
      inputWhite: 230,
      outputBlack: 0,
      outputWhite: 255,
      channelGainsEnabled: 1,
      redGain: 90,
      greenGain: 110,
      blueGain: 140,
    };

    const comparison = compareVerifiedImageRevisions(repository, LEFT, RIGHT);
    expect(comparison.levelsDifference).toEqual({
      left: {
        levelsEnabled: 1,
        inputBlack: 10,
        inputWhite: 220,
        outputBlack: 5,
        outputWhite: 245,
      },
      right: {
        levelsEnabled: 1,
        inputBlack: 20,
        inputWhite: 230,
        outputBlack: 0,
        outputWhite: 255,
      },
    });
    expect(comparison.channelGainsDifference).toEqual({
      left: {
        channelGainsEnabled: 1,
        redGain: 80,
        greenGain: 100,
        blueGain: 125,
      },
      right: {
        channelGainsEnabled: 1,
        redGain: 90,
        greenGain: 110,
        blueGain: 140,
      },
    });
    expect(comparison.editDifferences.map((difference) => difference.key)).toEqual([
      'brightness',
      'contrast',
    ]);

    comparison.levelsDifference!.left.inputBlack = 99;
    comparison.channelGainsDifference!.right.blueGain = 1;
    const recomputed = compareVerifiedImageRevisions(repository, LEFT, RIGHT);
    expect(recomputed.levelsDifference?.left.inputBlack).toBe(10);
    expect(recomputed.channelGainsDifference?.right.blueGain).toBe(140);
  });

  it('returns null grouped tone differences for identical complete tuples', () => {
    const comparison = compareVerifiedImageRevisions(repositoryFixture(), MERGE, METADATA);

    expect(comparison.levelsDifference).toBeNull();
    expect(comparison.channelGainsDifference).toBeNull();
  });

  it('uses newest timestamp then lexical ID for merge-base ties', () => {
    const repository = repositoryFixture();
    const CROSS_LEFT = revisionId('8');
    const CROSS_RIGHT = revisionId('9');
    const CROSS_LEFT_SNAPSHOT = snapshotId('8');
    const CROSS_RIGHT_SNAPSHOT = snapshotId('9');

    repository.revisions[CROSS_LEFT] = revision(
      CROSS_LEFT,
      CROSS_LEFT_SNAPSHOT,
      LEFT,
      RIGHT,
      'Cross left',
      '2026-01-01T00:05:00.000Z',
    );
    repository.revisions[CROSS_RIGHT] = revision(
      CROSS_RIGHT,
      CROSS_RIGHT_SNAPSHOT,
      RIGHT,
      LEFT,
      'Cross right',
      '2026-01-01T00:05:00.000Z',
    );
    repository.snapshots[CROSS_LEFT_SNAPSHOT] = {
      id: CROSS_LEFT_SNAPSHOT,
      edits: { ...DEFAULT_EDITS, sepia: 10 },
    };
    repository.snapshots[CROSS_RIGHT_SNAPSHOT] = {
      id: CROSS_RIGHT_SNAPSHOT,
      edits: { ...DEFAULT_EDITS, invert: 10 },
    };
    repository.branches.crossLeft = CROSS_LEFT;
    repository.branches.crossRight = CROSS_RIGHT;

    expect(findVerifiedRevisionMergeBase(repository, CROSS_LEFT, CROSS_RIGHT)).toBe(LEFT);
  });
});

describe('verified revision graph rejection', () => {
  it('rejects malformed or unknown branch heads', () => {
    const malformed = repositoryFixture();
    malformed.branches.bad = 'not-a-revision' as RevisionId;
    expect(() => buildVerifiedRevisionGraph(malformed)).toThrow();

    const unknown = repositoryFixture();
    unknown.branches.bad = revisionId('f');
    expect(() => buildVerifiedRevisionGraph(unknown)).toThrow(/unknown revision/);
  });

  it('rejects orphan parents, orphan revision snapshots, and cycles', () => {
    const orphanParent = repositoryFixture();
    orphanParent.revisions[LEFT]!.parentId = revisionId('f');
    expect(() => buildVerifiedRevisionGraph(orphanParent)).toThrow(/unknown parent/);

    const orphanSnapshot = repositoryFixture();
    delete orphanSnapshot.snapshots[LEFT_SNAPSHOT];
    expect(() => buildVerifiedRevisionGraph(orphanSnapshot)).toThrow(/unknown snapshot/);

    const cycle = repositoryFixture();
    cycle.revisions[ROOT]!.parentId = METADATA;
    expect(() => buildVerifiedRevisionGraph(cycle)).toThrow(/cycle/);
  });

  it('fails closed for unknown comparison IDs', () => {
    expect(() => compareVerifiedImageRevisions(repositoryFixture(), ROOT, revisionId('f'))).toThrow(
      /unknown/,
    );
  });
});
