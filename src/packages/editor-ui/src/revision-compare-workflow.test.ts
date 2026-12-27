import { describe, expect, it, vi } from 'vitest';

import {
  computeRgbaHistogram,
  type EditSettings,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryState,
} from './verified-editor-model';
import { REVISION_COMPARE_ALIGNMENT_VERSION } from './rgba-frame-alignment';
import {
  MAX_REVISION_COMPARE_CACHE_BYTES,
  MAX_REVISION_COMPARE_CACHE_ENTRIES,
  REVISION_COMPARE_RESIZE_PROJECTION_VERSION,
  assertBoundedComparisonDimensions,
  assertSourceDimensions,
  cancelRevisionCompare,
  captureRevisionCompareRequest,
  completeRevisionCompare,
  closeRevisionCompareWorkspace,
  createRevisionCompareState,
  findRevisionCompareCache,
  isRevisionCompareRequestCurrent,
  openRevisionCompareWorkspace,
  reconcileRevisionCompareSelection,
  renderCapturedRevisionComparePreviews,
  resetRevisionCompareSelection,
  retainRevisionCompareCacheEntry,
  revisionCompareCacheEntryBytes,
  revisionCompareCacheKey,
  revisionCompareRepositorySignature,
  revisionCompareRequestIdentity,
  rgbaHistogramBinBytes,
  selectRevisionCompareSide,
  setRevisionCompareMode,
  setRevisionCompareOverlayOpacity,
  setRevisionCompareWipePosition,
  swapRevisionCompareSides,
  type RevisionCompareCacheEntry,
  type RevisionComparePreview,
} from './revision-compare-workflow';

const revisionId = (character: string): RevisionId =>
  ('imagevc-revision-v1-sha256:' + character.repeat(64)) as RevisionId;
const snapshotId = (character: string): SnapshotId =>
  ('imagevc-snapshot-v1-sha256:' + character.repeat(64)) as SnapshotId;

const ROOT = revisionId('1');
const MAIN = revisionId('2');
const TOPIC = revisionId('3');
const METADATA = revisionId('4');
const ROOT_SNAPSHOT = snapshotId('a');
const MAIN_SNAPSHOT = snapshotId('b');
const TOPIC_SNAPSHOT = snapshotId('c');
const SOURCE_HASH = 'sha256:' + 'd'.repeat(64);
const DIMENSIONS = { width: 1, height: 1 };

const edits = (overrides: Partial<EditSettings> = {}): EditSettings => ({
  cropEnabled: 0,
  cropX: 0,
  cropY: 0,
  cropWidth: 0,
  cropHeight: 0,
  resizeEnabled: 0,
  resizeWidth: 0,
  resizeHeight: 0,
  levelsEnabled: 0,
  inputBlack: 0,
  inputWhite: 255,
  outputBlack: 0,
  outputWhite: 255,
  channelGainsEnabled: 0,
  redGain: 100,
  greenGain: 100,
  blueGain: 100,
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

const createRepository = (): VerifiedImageRepositoryState => ({
  repositoryVersion: 1,
  identityVersion: 1,
  editSchemaVersion: 5,
  rendererSemanticsVersion: 'imagevc-rgba-v5',
  sourceHash: SOURCE_HASH as VerifiedImageRepositoryState['sourceHash'],
  currentBranch: 'topic',
  branches: {
    main: MAIN,
    topic: METADATA,
  },
  revisions: {
    [ROOT]: {
      id: ROOT,
      snapshotId: ROOT_SNAPSHOT,
      parentId: null,
      mergeParentId: null,
      message: 'Root',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    [MAIN]: {
      id: MAIN,
      snapshotId: MAIN_SNAPSHOT,
      parentId: ROOT,
      mergeParentId: null,
      message: 'Main',
      createdAt: '2026-01-01T00:01:00.000Z',
    },
    [TOPIC]: {
      id: TOPIC,
      snapshotId: TOPIC_SNAPSHOT,
      parentId: ROOT,
      mergeParentId: null,
      message: 'Topic',
      createdAt: '2026-01-01T00:02:00.000Z',
    },
    [METADATA]: {
      id: METADATA,
      snapshotId: TOPIC_SNAPSHOT,
      parentId: TOPIC,
      mergeParentId: null,
      message: 'Metadata only',
      createdAt: '2026-01-01T00:03:00.000Z',
    },
  },
  snapshots: {
    [ROOT_SNAPSHOT]: { id: ROOT_SNAPSHOT, edits: edits() },
    [MAIN_SNAPSHOT]: {
      id: MAIN_SNAPSHOT,
      edits: edits({ brightness: 120 }),
    },
    [TOPIC_SNAPSHOT]: {
      id: TOPIC_SNAPSHOT,
      edits: edits({ contrast: 130 }),
    },
  },
});

const preview = (value: number, byteLength = 4): RevisionComparePreview => ({
  width: 1,
  height: 1,
  rgba: new Uint8ClampedArray(byteLength).fill(value),
});

const histogram = (value: number) =>
  computeRgbaHistogram({ rgba: new Uint8ClampedArray(4).fill(value), width: 1, height: 1 });

const cacheEntry = (key: string, bytesPerBuffer = 4): RevisionCompareCacheEntry => ({
  key,
  leftSnapshotId: ROOT_SNAPSHOT,
  rightSnapshotId: MAIN_SNAPSHOT,
  left: preview(0, bytesPerBuffer),
  right: preview(1, bytesPerBuffer),
  heatmapRgba: new Uint8ClampedArray(bytesPerBuffer),
  leftHistogram: histogram(0),
  rightHistogram: histogram(1),
  metrics: {
    width: 1,
    height: 1,
    pixelCount: 1,
    changedPixelCount: 1,
    changedPixelRatio: 1,
    meanAbsoluteChannelDelta: 0.25,
    maxChannelDelta: 1,
    totalAbsoluteChannelDelta: 1,
  },
});

describe('revision comparison repository signature', () => {
  it('is insertion-order independent', () => {
    const repository = createRepository();
    const reordered = structuredClone(repository);
    reordered.branches = Object.fromEntries(Object.entries(reordered.branches).reverse());
    reordered.revisions = Object.fromEntries(Object.entries(reordered.revisions).reverse());
    reordered.snapshots = Object.fromEntries(Object.entries(reordered.snapshots).reverse());

    expect(revisionCompareRepositorySignature(reordered)).toBe(
      revisionCompareRepositorySignature(repository),
    );
  });

  it.each([
    [
      'current branch',
      (value: VerifiedImageRepositoryState) => {
        value.currentBranch = 'main';
      },
    ],
    [
      'branch head',
      (value: VerifiedImageRepositoryState) => {
        value.branches.main = ROOT;
      },
    ],
    [
      'branch addition',
      (value: VerifiedImageRepositoryState) => {
        value.branches.release = ROOT;
      },
    ],
    [
      'branch removal',
      (value: VerifiedImageRepositoryState) => {
        delete value.branches.main;
      },
    ],
    [
      'revision record',
      (value: VerifiedImageRepositoryState) => {
        value.revisions[MAIN]!.message = 'Changed message';
      },
    ],
    [
      'snapshot edits',
      (value: VerifiedImageRepositoryState) => {
        value.snapshots[MAIN_SNAPSHOT]!.edits.brightness = 121;
      },
    ],
    [
      'version field',
      (value: VerifiedImageRepositoryState) => {
        value.editSchemaVersion = 2 as never;
      },
    ],
  ] satisfies Array<[string, (value: VerifiedImageRepositoryState) => void]>)(
    'changes for a %s change',
    (_name, mutate) => {
      const repository = createRepository();
      const changed = structuredClone(repository);
      mutate(changed);

      expect(revisionCompareRepositorySignature(changed)).not.toBe(
        revisionCompareRepositorySignature(repository),
      );
    },
  );
});

describe('revision comparison lifecycle', () => {
  it('opens at HEAD and its primary parent and supports a single root', () => {
    const repository = createRepository();
    const opened = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    expect([opened.leftRevisionId, opened.rightRevisionId]).toEqual([METADATA, TOPIC]);

    const rootOnly = createRepository();
    rootOnly.currentBranch = 'main';
    rootOnly.branches = { main: ROOT };
    rootOnly.revisions = { [ROOT]: rootOnly.revisions[ROOT]! };
    rootOnly.snapshots = {
      [ROOT_SNAPSHOT]: rootOnly.snapshots[ROOT_SNAPSHOT]!,
    };
    const rootState = openRevisionCompareWorkspace(createRevisionCompareState(), rootOnly);
    expect(rootState.leftRevisionId).toBe(ROOT);
    expect(rootState.rightRevisionId).toBe(ROOT);
  });

  it('uses an explicit initial pair as the reset baseline and falls back when stale', () => {
    const repository = createRepository();
    const opened = openRevisionCompareWorkspace(createRevisionCompareState(), repository, {
      leftRevisionId: MAIN,
      rightRevisionId: TOPIC,
    });

    expect([opened.leftRevisionId, opened.rightRevisionId]).toEqual([MAIN, TOPIC]);
    expect(
      resetRevisionCompareSelection(selectRevisionCompareSide(opened, 'left', ROOT)),
    ).toMatchObject({
      leftRevisionId: MAIN,
      rightRevisionId: TOPIC,
    });

    const fallback = openRevisionCompareWorkspace(createRevisionCompareState(), repository, {
      leftRevisionId: revisionId('f'),
      rightRevisionId: MAIN,
    });
    expect([fallback.leftRevisionId, fallback.rightRevisionId]).toEqual([METADATA, TOPIC]);
  });

  it('preserves branch labels across same-head selection, swap and reset without mutating the repository', () => {
    const repository = createRepository();
    repository.branches.alias = MAIN;
    const before = structuredClone(repository);
    const opened = openRevisionCompareWorkspace(createRevisionCompareState(), repository, {
      leftRevisionId: MAIN,
      rightRevisionId: MAIN,
      leftBranch: 'main',
      rightBranch: 'alias',
    });
    expect(opened).toMatchObject({ leftBranch: 'main', rightBranch: 'alias' });
    const loading = captureRevisionCompareRequest(opened, repository, SOURCE_HASH, DIMENSIONS);
    const relabeled = selectRevisionCompareSide(loading, 'left', MAIN, 'alias');
    expect(relabeled).toMatchObject({
      status: 'loading',
      generation: loading.generation,
      leftBranch: 'alias',
    });
    expect(relabeled.cache).toBe(loading.cache);
    const ready = completeRevisionCompare(loading, repository, SOURCE_HASH, preview(7), preview(7));
    if (ready.status !== 'ready') throw new Error('Expected a ready comparison');
    const swappedReady = swapRevisionCompareSides(ready);
    expect(swappedReady).toMatchObject({
      status: 'ready',
      generation: ready.generation,
      leftBranch: 'alias',
      rightBranch: 'main',
    });
    expect(resetRevisionCompareSelection(swappedReady)).toMatchObject({
      status: 'ready',
      generation: ready.generation,
      leftBranch: 'main',
      rightBranch: 'alias',
    });
    expect(swappedReady.cache).toBe(ready.cache);
    const swapped = swapRevisionCompareSides(opened);
    expect(swapped).toMatchObject({ leftBranch: 'alias', rightBranch: 'main' });
    expect(resetRevisionCompareSelection(swapped)).toMatchObject({
      leftBranch: 'main',
      rightBranch: 'alias',
    });
    expect(selectRevisionCompareSide(opened, 'left', ROOT).leftBranch).toBeNull();
    expect(closeRevisionCompareWorkspace(opened)).toEqual({
      status: 'closed',
      generation: opened.generation + 1,
      cache: opened.cache,
    });
    expect(repository).toEqual(before);
  });

  it('drops unavailable or mismatched initial branch hints and stale revision hints', () => {
    const repository = createRepository();
    const opened = openRevisionCompareWorkspace(createRevisionCompareState(), repository, {
      leftRevisionId: MAIN,
      rightRevisionId: TOPIC,
      leftBranch: 'missing',
      rightBranch: 'main',
    });
    expect(opened).toMatchObject({
      leftRevisionId: MAIN,
      rightRevisionId: TOPIC,
      leftBranch: null,
      rightBranch: null,
    });
    const fallback = openRevisionCompareWorkspace(createRevisionCompareState(), repository, {
      leftRevisionId: revisionId('f'),
      rightRevisionId: MAIN,
      leftBranch: 'main',
      rightBranch: 'main',
    });
    expect(fallback).toMatchObject({
      leftRevisionId: METADATA,
      rightRevisionId: TOPIC,
      leftBranch: null,
      rightBranch: null,
    });
  });

  it('swaps, resets, changes mode, and clamps visual controls', () => {
    const opened = openRevisionCompareWorkspace(createRevisionCompareState(), createRepository());
    expect(selectRevisionCompareSide(opened, 'left', opened.leftRevisionId)).toBe(opened);
    const swapped = swapRevisionCompareSides(opened);
    expect([swapped.leftRevisionId, swapped.rightRevisionId]).toEqual([TOPIC, METADATA]);
    expect(resetRevisionCompareSelection(swapped)).toMatchObject({
      leftRevisionId: METADATA,
      rightRevisionId: TOPIC,
    });
    expect(setRevisionCompareMode(opened, 'heatmap').mode).toBe('heatmap');
    expect(setRevisionCompareOverlayOpacity(opened, 4).overlayOpacity).toBe(1);
    expect(setRevisionCompareWipePosition(opened, -2).wipePosition).toBe(0);
  });

  it('keeps request identity stable across idle to loading', () => {
    const repository = createRepository();
    const idle = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    const before = revisionCompareRequestIdentity({
      sourceHash: SOURCE_HASH,
      repository,
      leftRevisionId: idle.leftRevisionId,
      rightRevisionId: idle.rightRevisionId,
      dimensions: DIMENSIONS,
    });
    const loading = captureRevisionCompareRequest(idle, repository, SOURCE_HASH, DIMENSIONS);
    const after = revisionCompareRequestIdentity({
      sourceHash: SOURCE_HASH,
      repository,
      leftRevisionId: loading.leftRevisionId,
      rightRevisionId: loading.rightRevisionId,
      dimensions: DIMENSIONS,
    });

    expect(after).toBe(before);
  });

  it('invalidates source, repository, selection, generation, and cancellation', () => {
    const repository = createRepository();
    const idle = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    const loading = captureRevisionCompareRequest(idle, repository, SOURCE_HASH, DIMENSIONS);
    expect(isRevisionCompareRequestCurrent(loading, loading.request, repository, SOURCE_HASH)).toBe(
      true,
    );
    expect(
      isRevisionCompareRequestCurrent(
        loading,
        loading.request,
        repository,
        'sha256:' + 'e'.repeat(64),
      ),
    ).toBe(false);

    const branchChanged = structuredClone(repository);
    branchChanged.branches.main = ROOT;
    expect(
      isRevisionCompareRequestCurrent(loading, loading.request, branchChanged, SOURCE_HASH),
    ).toBe(false);

    const selected = selectRevisionCompareSide(loading, 'left', MAIN);
    const replacement = captureRevisionCompareRequest(
      selected,
      repository,
      SOURCE_HASH,
      DIMENSIONS,
    );
    expect(replacement.generation).toBeGreaterThan(loading.generation);
    expect(
      isRevisionCompareRequestCurrent(
        cancelRevisionCompare(loading),
        loading.request,
        repository,
        SOURCE_HASH,
      ),
    ).toBe(false);
  });

  it('reconciles missing selections to the current HEAD and parent', () => {
    const repository = createRepository();
    const idle = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    const invalid = {
      ...idle,
      leftRevisionId: revisionId('f'),
    };
    expect(() =>
      captureRevisionCompareRequest(invalid, repository, SOURCE_HASH, DIMENSIONS),
    ).toThrow(/no longer available/);
    expect(reconcileRevisionCompareSelection(invalid, repository)).toMatchObject({
      status: 'idle',
      leftRevisionId: METADATA,
      rightRevisionId: TOPIC,
    });
  });

  it('rejects stale completion and invalid comparison dimensions', () => {
    const repository = createRepository();
    const idle = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    expect(() =>
      captureRevisionCompareRequest(idle, repository, SOURCE_HASH, {
        width: 0,
        height: 1,
      }),
    ).toThrow(/positive safe integers/);

    const loading = captureRevisionCompareRequest(idle, repository, SOURCE_HASH, DIMENSIONS);
    const changed = structuredClone(repository);
    changed.snapshots[TOPIC_SNAPSHOT]!.edits.contrast = 131;
    expect(() =>
      completeRevisionCompare(loading, changed, SOURCE_HASH, preview(0), preview(1)),
    ).toThrow(/stale/);
    expect(() =>
      completeRevisionCompare(
        loading,
        repository,
        SOURCE_HASH,
        { ...preview(0), width: 2 },
        preview(1),
      ),
    ).toThrow(/dimensions changed/);
  });
});

describe('revision comparison rendering and cache', () => {
  it('renders metadata-only snapshots once without mutating the repository', async () => {
    const repository = createRepository();
    const before = structuredClone(repository);
    const idle = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    const loading = captureRevisionCompareRequest(idle, repository, SOURCE_HASH, DIMENSIONS);
    const render = vi.fn(async () => preview(7));

    const rendered = await renderCapturedRevisionComparePreviews(
      loading.request,
      repository,
      render,
    );

    expect(rendered.renderCount).toBe(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(rendered.left.rgba).not.toBe(rendered.right.rgba);
    expect(repository).toEqual(before);
  });

  it('renders distinct snapshots twice and validates output dimensions', async () => {
    const repository = createRepository();
    const idle = selectRevisionCompareSide(
      openRevisionCompareWorkspace(createRevisionCompareState(), repository),
      'right',
      MAIN,
    );
    const loading = captureRevisionCompareRequest(idle, repository, SOURCE_HASH, DIMENSIONS);
    const render = vi.fn().mockResolvedValueOnce(preview(0)).mockResolvedValueOnce(preview(1));

    const rendered = await renderCapturedRevisionComparePreviews(
      loading.request,
      repository,
      render,
    );
    expect(rendered.renderCount).toBe(2);
    expect(render).toHaveBeenCalledTimes(2);

    await expect(
      renderCapturedRevisionComparePreviews(loading.request, repository, async () => ({
        ...preview(0),
        height: 2,
      })),
    ).rejects.toThrow(/dimensions changed/);
  });

  it('accepts orientation-transformed native dimensions and aligns them for metrics', async () => {
    const repository = createRepository();
    repository.snapshots[MAIN_SNAPSHOT]!.edits.rotationQuarterTurns = 1;
    const idle = selectRevisionCompareSide(
      openRevisionCompareWorkspace(createRevisionCompareState(), repository),
      'right',
      MAIN,
    );
    const dimensions = { width: 3, height: 2 };
    const corrected = captureRevisionCompareRequest(
      selectRevisionCompareSide(idle, 'left', ROOT),
      repository,
      SOURCE_HASH,
      dimensions,
    );
    expect(corrected.request.leftOutputDimensions).toEqual({ width: 3, height: 2 });
    expect(corrected.request.rightOutputDimensions).toEqual({ width: 2, height: 3 });
    const left = { width: 3, height: 2, rgba: new Uint8ClampedArray(24) };
    const right = { width: 2, height: 3, rgba: new Uint8ClampedArray(24).fill(1) };
    const ready = completeRevisionCompare(corrected, repository, SOURCE_HASH, left, right);

    expect(ready.result.left).toMatchObject({ width: 3, height: 2 });
    expect(ready.result.right).toMatchObject({ width: 2, height: 3 });
    expect(ready.result.alignment).toEqual({
      canvasWidth: 3,
      canvasHeight: 3,
      leftX: 0,
      leftY: 0,
      rightX: 0,
      rightY: 0,
    });
    expect(ready.result.metrics).toMatchObject({ width: 3, height: 3, pixelCount: 9 });
    expect(ready.result.metrics.changedPixelCount).toBe(6);
    expect(ready.result.leftHistogram.pixelCount).toBe(6);
    expect(ready.result.rightHistogram.pixelCount).toBe(6);
  });

  it('derives unequal native dimensions from source-coordinate crop and pads transparently', () => {
    const repository = createRepository();
    repository.snapshots[MAIN_SNAPSHOT]!.edits = {
      ...repository.snapshots[MAIN_SNAPSHOT]!.edits,
      cropEnabled: 1,
      cropX: 1,
      cropY: 1,
      cropWidth: 2,
      cropHeight: 3,
    };
    const selected = selectRevisionCompareSide(
      selectRevisionCompareSide(
        openRevisionCompareWorkspace(createRevisionCompareState(), repository),
        'left',
        ROOT,
      ),
      'right',
      MAIN,
    );
    const loading = captureRevisionCompareRequest(
      selected,
      repository,
      SOURCE_HASH,
      { width: 6, height: 4 },
      { width: 6, height: 4 },
    );
    expect(loading.request.leftOutputDimensions).toEqual({ width: 6, height: 4 });
    expect(loading.request.rightOutputDimensions).toEqual({ width: 2, height: 3 });

    const ready = completeRevisionCompare(
      loading,
      repository,
      SOURCE_HASH,
      { width: 6, height: 4, rgba: new Uint8ClampedArray(96) },
      { width: 2, height: 3, rgba: new Uint8ClampedArray(24).fill(1) },
    );
    expect(ready.result.alignment).toEqual({
      canvasWidth: 6,
      canvasHeight: 4,
      leftX: 0,
      leftY: 0,
      rightX: 2,
      rightY: 0,
    });
    expect(ready.result.metrics).toMatchObject({
      width: 6,
      height: 4,
      pixelCount: 24,
      changedPixelCount: 6,
    });
  });

  it('projects oversized resize targets into bounded comparison dimensions and cache identity', () => {
    const repository = createRepository();
    repository.snapshots[MAIN_SNAPSHOT]!.edits = edits({
      resizeEnabled: 1,
      resizeWidth: 4000,
      resizeHeight: 2000,
    });
    const selected = selectRevisionCompareSide(
      selectRevisionCompareSide(
        openRevisionCompareWorkspace(createRevisionCompareState(), repository),
        'left',
        ROOT,
      ),
      'right',
      MAIN,
    );
    const loading = captureRevisionCompareRequest(
      selected,
      repository,
      SOURCE_HASH,
      { width: 1024, height: 512 },
      { width: 4000, height: 2000 },
    );

    expect(loading.request.rightOutputDimensions).toEqual({ width: 1024, height: 512 });
    const parsedCacheKey = JSON.parse(loading.request.cacheKey) as unknown[];
    expect(parsedCacheKey).toEqual([
      REVISION_COMPARE_ALIGNMENT_VERSION,
      REVISION_COMPARE_RESIZE_PROJECTION_VERSION,
      SOURCE_HASH,
      ROOT_SNAPSHOT,
      MAIN_SNAPSHOT,
      1024,
      512,
      1024,
      512,
      1024,
      512,
      4000,
      2000,
    ]);
    expect(
      captureRevisionCompareRequest(
        selected,
        repository,
        SOURCE_HASH,
        { width: 1024, height: 512 },
        { width: 4000, height: 2000 },
      ).request.cacheKey,
    ).toBe(loading.request.cacheKey);

    const changedProjection = structuredClone(repository);
    changedProjection.snapshots[MAIN_SNAPSHOT]!.edits.resizeWidth = 2000;
    changedProjection.snapshots[MAIN_SNAPSHOT]!.edits.resizeHeight = 2000;
    expect(
      captureRevisionCompareRequest(
        selected,
        changedProjection,
        SOURCE_HASH,
        { width: 1024, height: 512 },
        { width: 4000, height: 2000 },
      ).request.cacheKey,
    ).not.toBe(loading.request.cacheKey);
  });

  it('separates supported source dimensions from bounded preview dimensions', () => {
    expect(() => assertSourceDimensions({ width: 4000, height: 2000 })).not.toThrow();
    expect(() => assertBoundedComparisonDimensions({ width: 1025, height: 1 })).toThrow(
      /1,?024|1024/,
    );
  });

  it('accounts for cache bytes and evicts by count', () => {
    expect(rgbaHistogramBinBytes(histogram(0))).toBe(5 * 256 * Uint32Array.BYTES_PER_ELEMENT);
    expect(revisionCompareCacheEntryBytes(cacheEntry('one'))).toBe(12 + 2 * 5 * 256 * 4);

    let cache = retainRevisionCompareCacheEntry(null, cacheEntry('one'));
    cache = retainRevisionCompareCacheEntry(cache, cacheEntry('two'));
    cache = retainRevisionCompareCacheEntry(cache, cacheEntry('three'));

    expect(cache?.entries.map((entry) => entry.key)).toEqual(['three', 'two']);
    expect(cache?.entries).toHaveLength(MAX_REVISION_COMPARE_CACHE_ENTRIES);
  });

  it('evicts by byte budget and does not retain an oversized entry', () => {
    const fiveMiB = 5 * 1024 * 1024;
    const first = cacheEntry('first', Math.floor(fiveMiB / 3));
    const second = cacheEntry('second', Math.floor(fiveMiB / 3));
    const cache = retainRevisionCompareCacheEntry(
      retainRevisionCompareCacheEntry(null, first),
      second,
    );
    expect(cache?.entries.map((entry) => entry.key)).toEqual(['second']);
    expect(cache?.byteLength).toBeLessThanOrEqual(MAX_REVISION_COMPARE_CACHE_BYTES);

    const oversized = cacheEntry('oversized', Math.floor(MAX_REVISION_COMPARE_CACHE_BYTES / 3) + 1);
    expect(retainRevisionCompareCacheEntry(null, oversized)).toBeNull();
  });

  it('keeps an oversized current result usable without caching it', () => {
    const repository = createRepository();
    const idle = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    const dimensions = { width: 1024, height: 1024 };
    const loading = captureRevisionCompareRequest(idle, repository, SOURCE_HASH, dimensions);
    const rgba = new Uint8ClampedArray(1024 * 1024 * 4);
    const left = { width: 1024, height: 1024, rgba };
    const right = {
      width: 1024,
      height: 1024,
      rgba: new Uint8ClampedArray(rgba),
    };
    const ready = completeRevisionCompare(loading, repository, SOURCE_HASH, left, right);

    expect(ready.result.left.rgba).not.toBe(left.rgba);
    expect(ready.result.metrics.changedPixelCount).toBe(0);
    expect(ready.cache).toBeNull();
  }, 60_000);

  it('returns defensive cache lookups and uses deterministic keys', () => {
    const key = revisionCompareCacheKey(SOURCE_HASH, ROOT_SNAPSHOT, MAIN_SNAPSHOT, DIMENSIONS);
    const sourceDimensionKey = revisionCompareCacheKey(
      SOURCE_HASH,
      ROOT_SNAPSHOT,
      MAIN_SNAPSHOT,
      DIMENSIONS,
      DIMENSIONS,
      DIMENSIONS,
      { width: DIMENSIONS.width + 1, height: DIMENSIONS.height },
    );
    expect(sourceDimensionKey).not.toBe(key);

    const repository = createRepository();
    const reordered = structuredClone(repository);
    reordered.revisions = Object.fromEntries(Object.entries(reordered.revisions).reverse());
    const state = openRevisionCompareWorkspace(createRevisionCompareState(), repository);
    const reorderedState = openRevisionCompareWorkspace(createRevisionCompareState(), reordered);
    const captured = captureRevisionCompareRequest(
      state,
      repository,
      SOURCE_HASH,
      { width: 1024, height: 512 },
      { width: 4000, height: 2000 },
    );
    const reorderedCaptured = captureRevisionCompareRequest(
      reorderedState,
      reordered,
      SOURCE_HASH,
      { width: 1024, height: 512 },
      { width: 4000, height: 2000 },
    );
    expect(reorderedCaptured.request.cacheKey).toBe(captured.request.cacheKey);
    expect(
      captureRevisionCompareRequest(
        state,
        repository,
        SOURCE_HASH,
        { width: 1024, height: 512 },
        { width: 3999, height: 2000 },
      ).request.cacheKey,
    ).not.toBe(captured.request.cacheKey);
    expect(() =>
      revisionCompareCacheKey(
        SOURCE_HASH,
        ROOT_SNAPSHOT,
        MAIN_SNAPSHOT,
        DIMENSIONS,
        DIMENSIONS,
        DIMENSIONS,
        { width: 0, height: 1 },
      ),
    ).toThrow(/greater than zero/);
    const entry = { ...cacheEntry(key), key };
    const cache = retainRevisionCompareCacheEntry(null, entry);
    const first = findRevisionCompareCache(cache, key)!;
    first.left.rgba[0] = 99;
    first.metrics.changedPixelCount = 99;
    first.leftHistogram.red.bins[0] = 99;

    const second = findRevisionCompareCache(cache, key)!;
    expect(second.left.rgba[0]).toBe(0);
    expect(second.metrics.changedPixelCount).toBe(1);
    expect(second.leftHistogram.red.bins[0]).toBe(1);
  });
});
