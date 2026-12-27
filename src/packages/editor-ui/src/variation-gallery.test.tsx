import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_EDITS,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryState,
} from './verified-editor-model';
import {
  VARIATION_GALLERY_PREVIEW_CACHE_BYTES,
  VARIATION_GALLERY_PREVIEW_CACHE_ENTRIES,
  VariationGallery,
  buildVariationCompareSelectionSlots,
  buildVariationGalleryCards,
  createVariationGalleryPreviewCache,
  resolveVariationCompareRevisionPair,
  createVariationGalleryPreviewScheduler,
  resolveVariationGalleryPreview,
  swapVariationCompareBranches,
  toggleVariationCompareBranch,
  variationCompareSideForBranch,
  variationGalleryPreviewCacheKey,
} from './variation-gallery';

const revisionId = (character: string): RevisionId =>
  `imagevc-revision-v1-sha256:${character.repeat(64)}` as RevisionId;
const snapshotId = (character: string): SnapshotId =>
  `imagevc-snapshot-v1-sha256:${character.repeat(64)}` as SnapshotId;

const ROOT = revisionId('1');
const TOPIC = revisionId('2');
const ROOT_SNAPSHOT = snapshotId('a');
const TOPIC_SNAPSHOT = snapshotId('b');

const repository = (): VerifiedImageRepositoryState => ({
  repositoryVersion: 1,
  identityVersion: 1,
  editSchemaVersion: 5,
  rendererSemanticsVersion: 'imagevc-rgba-v5',
  sourceHash: `sha256:${'c'.repeat(64)}`,
  currentBranch: 'topic',
  branches: { topic: TOPIC, main: ROOT },
  revisions: {
    [ROOT]: {
      id: ROOT,
      snapshotId: ROOT_SNAPSHOT,
      parentId: null,
      mergeParentId: null,
      message: 'Import fixture.png',
      createdAt: '2026-09-21T00:00:00.000Z',
    },
    [TOPIC]: {
      id: TOPIC,
      snapshotId: TOPIC_SNAPSHOT,
      parentId: ROOT,
      mergeParentId: null,
      message: 'Topic treatment',
      createdAt: '2026-09-21T00:01:00.000Z',
    },
  },
  snapshots: {
    [ROOT_SNAPSHOT]: { id: ROOT_SNAPSHOT, edits: { ...DEFAULT_EDITS } },
    [TOPIC_SNAPSHOT]: {
      id: TOPIC_SNAPSHOT,
      edits: { ...DEFAULT_EDITS, brightness: 120, hue: 15 },
    },
  },
});

const deferred = <T,>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
};

const preview = (value: number, width = 1, height = 1) => ({
  width,
  height,
  rgba: new Uint8ClampedArray(width * height * 4).fill(value),
});

describe('variation gallery projection', () => {
  it('projects sorted branch heads without changing repository state', () => {
    const value = repository();
    const before = JSON.stringify(value);
    const cards = buildVariationGalleryCards(value);

    expect(cards.map((card) => card.branch)).toEqual(['main', 'topic']);
    expect(cards[0]).toMatchObject({
      branch: 'main',
      headRevisionId: ROOT,
      snapshotId: ROOT_SNAPSHOT,
      latestMessage: 'Import fixture.png',
      versionCount: 1,
      isCurrent: false,
    });
    expect(cards[1]).toMatchObject({
      branch: 'topic',
      headRevisionId: TOPIC,
      snapshotId: TOPIC_SNAPSHOT,
      latestMessage: 'Topic treatment',
      versionCount: 2,
      isCurrent: true,
    });
    cards[1]!.edits.brightness = 50;
    expect(value.snapshots[TOPIC_SNAPSHOT]!.edits.brightness).toBe(120);
    expect(JSON.stringify(value)).toBe(before);
  });

  it('renders accessible cards while keeping open actions blocked for protected work', () => {
    const markup = renderToStaticMarkup(
      <VariationGallery
        repository={repository()}
        sourceName="fixture.png"
        sourceDataUrl={null}
        operationActive={false}
        openBlockedReason="Commit or discard edits first."
        onCompareVariations={vi.fn()}
        onOpenVariation={vi.fn()}
      />,
    );

    expect(markup).toContain('id="variation-gallery-heading">Variations</h3>');
    expect(markup).toContain('aria-label="Master source"');
    expect(markup).toContain('Master source');
    expect(markup).toContain('IMMUTABLE');
    expect(markup).toContain('fixture.png');
    expect(markup).toContain('Original source bytes');
    expect(markup).toContain('Versioned variations');
    expect(markup).toContain('Variation comparison selection');
    expect(markup).toContain('0 of 2 selected');
    expect(markup).toContain('A · left');
    expect(markup).toContain('B · right');
    expect(markup.match(/Not selected/g)?.length).toBeGreaterThanOrEqual(2);
    expect(markup).toContain('Select for compare');
    expect(markup).toContain('Swap A/B');
    expect(markup).toContain('Compare selected');
    expect(markup).toContain('aria-label="Variation main"');
    expect(markup).toContain('aria-label="Variation topic"');
    expect(markup).toContain('CURRENT');
    expect(markup).toContain('2 versions');
    expect(markup).toContain('Preview unavailable');
    expect(markup).toContain('title="Commit or discard edits first."');
  });
});

describe('variation gallery preview cache', () => {
  it('keys pixels by source, snapshot, semantics, edge and policy rather than branch metadata', () => {
    const first = variationGalleryPreviewCacheKey({
      sourceHash: `sha256:${'c'.repeat(64)}`,
      snapshotId: TOPIC_SNAPSHOT,
      rendererSemanticsVersion: 'imagevc-rgba-v5',
    });
    expect(
      variationGalleryPreviewCacheKey({
        sourceHash: `sha256:${'c'.repeat(64)}`,
        snapshotId: TOPIC_SNAPSHOT,
        rendererSemanticsVersion: 'imagevc-rgba-v5',
      }),
    ).toBe(first);
    expect(JSON.parse(first)).toEqual([
      1,
      'sha256:' + 'c'.repeat(64),
      TOPIC_SNAPSHOT,
      'imagevc-rgba-v5',
      256,
    ]);
    expect(
      variationGalleryPreviewCacheKey({
        sourceHash: `sha256:${'d'.repeat(64)}`,
        snapshotId: TOPIC_SNAPSHOT,
        rendererSemanticsVersion: 'imagevc-rgba-v5',
      }),
    ).not.toBe(first);
    expect(
      variationGalleryPreviewCacheKey({
        sourceHash: `sha256:${'c'.repeat(64)}`,
        snapshotId: ROOT_SNAPSHOT,
        rendererSemanticsVersion: 'imagevc-rgba-v5',
      }),
    ).not.toBe(first);
    expect(
      variationGalleryPreviewCacheKey({
        sourceHash: `sha256:${'c'.repeat(64)}`,
        snapshotId: TOPIC_SNAPSHOT,
        rendererSemanticsVersion: 'imagevc-rgba-v5',
        maxEdge: 128,
      }),
    ).not.toBe(first);
  });

  it('bounds default cache entries and bytes', () => {
    expect(VARIATION_GALLERY_PREVIEW_CACHE_ENTRIES).toBe(16);
    expect(VARIATION_GALLERY_PREVIEW_CACHE_BYTES).toBe(4 * 1024 * 1024);
    const cache = createVariationGalleryPreviewCache();
    expect(cache.stats()).toEqual({
      entries: 0,
      byteLength: 0,
      maxEntries: VARIATION_GALLERY_PREVIEW_CACHE_ENTRIES,
      maxBytes: VARIATION_GALLERY_PREVIEW_CACHE_BYTES,
    });

    for (let index = 0; index < 17; index += 1) {
      cache.set(String(index), preview(index, 256, 256));
      expect(cache.stats().entries).toBeLessThanOrEqual(16);
      expect(cache.stats().byteLength).toBeLessThanOrEqual(4 * 1024 * 1024);
    }
    expect(cache.get('0')).toBeNull();
    expect(cache.get('16')?.rgba[0]).toBe(16);
    expect(cache.stats()).toMatchObject({ entries: 16, byteLength: 4 * 1024 * 1024 });
  });

  it('evicts least-recently-used previews by entry count', () => {
    const cache = createVariationGalleryPreviewCache(2, 1024);
    cache.set('first', preview(1));
    cache.set('second', preview(2));
    expect(cache.get('first')?.rgba[0]).toBe(1);
    cache.set('third', preview(3));

    expect(cache.get('second')).toBeNull();
    expect(cache.get('first')?.rgba[0]).toBe(1);
    expect(cache.get('third')?.rgba[0]).toBe(3);
    expect(cache.stats()).toMatchObject({ entries: 2, byteLength: 8 });
  });

  it('evicts by byte budget and never retains one oversized preview', () => {
    const cache = createVariationGalleryPreviewCache(10, 8);
    cache.set('first', preview(1));
    cache.set('second', preview(2));
    cache.set('third', preview(3));

    expect(cache.get('first')).toBeNull();
    expect(cache.stats()).toMatchObject({ entries: 2, byteLength: 8 });

    expect(cache.get('second')?.rgba[0]).toBe(2);
    cache.set('fourth', preview(5));
    expect(cache.get('third')).toBeNull();
    expect(cache.get('second')?.rgba[0]).toBe(2);
    expect(cache.get('fourth')?.rgba[0]).toBe(5);

    cache.set('oversized', preview(4, 2, 2));
    expect(cache.get('oversized')).toBeNull();
    expect(cache.stats()).toMatchObject({ entries: 2, byteLength: 8 });
  });

  it('returns oversized rendered previews without retaining them', async () => {
    const cache = createVariationGalleryPreviewCache(2, 8);
    const render = vi.fn(async () => preview(4, 2, 2));
    const rendered = await resolveVariationGalleryPreview(cache, 'oversized', render);

    expect(rendered.fromCache).toBe(false);
    expect(rendered.preview).toEqual(preview(4, 2, 2));
    expect(cache.get('oversized')).toBeNull();
    expect(cache.stats()).toMatchObject({ entries: 0, byteLength: 0 });

    const regenerated = await resolveVariationGalleryPreview(cache, 'oversized', render);
    expect(regenerated.preview).toEqual(rendered.preview);
    expect(regenerated.fromCache).toBe(false);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('copies inserted previews and cold results defensively', async () => {
    const cache = createVariationGalleryPreviewCache(4, 1024);
    const inserted = preview(7);
    cache.set('inserted', inserted);
    inserted.rgba[0] = 99;
    inserted.width = 2;
    expect(cache.get('inserted')).toEqual(preview(7));

    const retrieved = cache.get('inserted')!;
    retrieved.rgba[0] = 88;
    retrieved.height = 2;
    expect(cache.get('inserted')).toEqual(preview(7));

    const rendered = preview(4);
    const cold = await resolveVariationGalleryPreview(cache, 'cold', async () => rendered);
    rendered.rgba[0] = 50;
    cold.preview.rgba[0] = 60;
    expect(cache.get('cold')).toEqual(preview(4));
  });

  it('reuses a warm preview, clears it, then regenerates from the recipe', async () => {
    const cache = createVariationGalleryPreviewCache(4, 1024);
    const render = vi.fn(async () => preview(7));

    const original = repository();
    const recipeKey = (value: VerifiedImageRepositoryState) =>
      variationGalleryPreviewCacheKey({
        sourceHash: value.sourceHash,
        snapshotId: buildVariationGalleryCards(value).find((card) => card.isCurrent)!.snapshotId,
        rendererSemanticsVersion: value.rendererSemanticsVersion,
      });
    const key = recipeKey(original);
    const cold = await resolveVariationGalleryPreview(cache, key, render);
    const renamed = {
      ...original,
      currentBranch: 'renamed',
      branches: { main: ROOT, renamed: TOPIC },
    };
    expect(recipeKey(renamed)).toBe(key);
    const warm = await resolveVariationGalleryPreview(cache, recipeKey(renamed), render);
    expect(cold.fromCache).toBe(false);
    expect(warm.fromCache).toBe(true);
    expect(render).toHaveBeenCalledTimes(1);

    warm.preview.rgba[0] = 99;
    expect(cache.get(key)?.rgba[0]).toBe(7);

    cache.clear();
    expect(cache.stats()).toMatchObject({ entries: 0, byteLength: 0 });
    const regenerated = await resolveVariationGalleryPreview(cache, key, render);
    expect(regenerated.fromCache).toBe(false);
    expect(regenerated.preview.rgba[0]).toBe(7);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('does not retain a render that becomes stale before completion', async () => {
    const cache = createVariationGalleryPreviewCache(4, 1024);
    const controller = new AbortController();
    const gate = deferred<ReturnType<typeof preview>>();
    const rendered = resolveVariationGalleryPreview(
      cache,
      'stale',
      async () => gate.promise,
      controller.signal,
    );

    controller.abort();
    gate.resolve(preview(5));

    await expect(rendered).rejects.toMatchObject({ name: 'AbortError' });
    expect(cache.get('stale')).toBeNull();
  });

  it('rejects invalid cache bounds, preview shapes and edges', () => {
    expect(() => createVariationGalleryPreviewCache(0, 10)).toThrow(/entries/i);
    expect(() => createVariationGalleryPreviewCache(1, 0)).toThrow(/bytes/i);
    expect(() =>
      variationGalleryPreviewCacheKey({
        sourceHash: `sha256:${'c'.repeat(64)}`,
        snapshotId: TOPIC_SNAPSHOT,
        rendererSemanticsVersion: 'imagevc-rgba-v5',
        maxEdge: 0,
      }),
    ).toThrow(/edge/i);

    const cache = createVariationGalleryPreviewCache(2, 1024);
    expect(() =>
      cache.set('bad', {
        width: 2,
        height: 2,
        rgba: new Uint8ClampedArray(4),
      }),
    ).toThrow(/RGBA length/i);
  });
});

describe('variation gallery comparison selection', () => {
  it('swaps A/B only when exactly two branches are selected', () => {
    expect(swapVariationCompareBranches([])).toEqual([]);
    expect(swapVariationCompareBranches(['main'])).toEqual(['main']);
    expect(swapVariationCompareBranches(['main', 'topic'])).toEqual(['topic', 'main']);
    expect(swapVariationCompareBranches(['topic', 'main'])).toEqual(['main', 'topic']);
  });

  it('caps selection at two branches and allows deselection', () => {
    expect(toggleVariationCompareBranch([], 'main')).toEqual(['main']);
    expect(toggleVariationCompareBranch(['main'], 'topic')).toEqual(['main', 'topic']);
    expect(toggleVariationCompareBranch(['main', 'topic'], 'third')).toEqual(['main', 'topic']);
    expect(toggleVariationCompareBranch(['main', 'topic'], 'main')).toEqual(['topic']);
  });

  it('projects A/B order and current heads without storing another comparison model', () => {
    const value = repository();
    expect(variationCompareSideForBranch(['main', 'topic'], 'main')).toBe('A');
    expect(variationCompareSideForBranch(['main', 'topic'], 'topic')).toBe('B');
    expect(variationCompareSideForBranch(['main', 'topic'], 'other')).toBeNull();
    expect(buildVariationCompareSelectionSlots(value, ['main', 'topic'])).toEqual([
      { side: 'A', direction: 'left', branch: 'main', headRevisionId: ROOT },
      { side: 'B', direction: 'right', branch: 'topic', headRevisionId: TOPIC },
    ]);

    value.branches.main = TOPIC;
    expect(buildVariationCompareSelectionSlots(value, ['main', 'topic'])).toEqual([
      { side: 'A', direction: 'left', branch: 'main', headRevisionId: TOPIC },
      { side: 'B', direction: 'right', branch: 'topic', headRevisionId: TOPIC },
    ]);
    expect(buildVariationCompareSelectionSlots(value, ['missing'])).toEqual([
      { side: 'A', direction: 'left', branch: null, headRevisionId: null },
      { side: 'B', direction: 'right', branch: null, headRevisionId: null },
    ]);
  });

  it('resolves selected branches to their current heads only when comparison starts', () => {
    const value = repository();
    expect(resolveVariationCompareRevisionPair(value, ['main', 'topic'])).toEqual({
      leftRevisionId: ROOT,
      rightRevisionId: TOPIC,
    });

    value.branches.main = TOPIC;
    expect(resolveVariationCompareRevisionPair(value, ['main', 'topic'])).toEqual({
      leftRevisionId: TOPIC,
      rightRevisionId: TOPIC,
    });
    expect(resolveVariationCompareRevisionPair(value, ['main'])).toBeNull();
    expect(resolveVariationCompareRevisionPair(value, ['main', 'missing'])).toBeNull();
  });
});

describe('variation gallery viewport lifecycle', () => {
  it('keeps the documented preview and cache bounds explicit', () => {
    expect(VARIATION_GALLERY_PREVIEW_CACHE_ENTRIES).toBe(16);
    expect(VARIATION_GALLERY_PREVIEW_CACHE_BYTES).toBe(4 * 1024 * 1024);
  });
});

describe('variation gallery preview scheduler', () => {
  it('bounds concurrent preview work', async () => {
    const scheduler = createVariationGalleryPreviewScheduler(2);
    const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
    let active = 0;
    let maximum = 0;

    const jobs = gates.map((gate, index) =>
      scheduler.schedule(async () => {
        active += 1;
        maximum = Math.max(maximum, active);
        await gate.promise;
        active -= 1;
        return index;
      }),
    );

    await Promise.resolve();
    expect(active).toBe(2);
    expect(maximum).toBe(2);

    gates[0]!.resolve();
    await jobs[0];
    await Promise.resolve();
    expect(active).toBe(2);

    gates[1]!.resolve();
    gates[2]!.resolve();
    await expect(Promise.all(jobs)).resolves.toEqual([0, 1, 2]);
    expect(maximum).toBe(2);
  });

  it('cancels queued preview work before it starts', async () => {
    const scheduler = createVariationGalleryPreviewScheduler(1);
    const firstGate = deferred<void>();
    const first = scheduler.schedule(async () => {
      await firstGate.promise;
      return 'first';
    });

    let secondStarted = false;
    const controller = new AbortController();
    const second = scheduler.schedule(async () => {
      secondStarted = true;
      return 'second';
    }, controller.signal);
    controller.abort();

    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    firstGate.resolve();
    await expect(first).resolves.toBe('first');
    expect(secondStarted).toBe(false);
  });

  it('rejects invalid concurrency bounds', () => {
    expect(() => createVariationGalleryPreviewScheduler(0)).toThrow(/concurrency/i);
    expect(() => createVariationGalleryPreviewScheduler(1.5)).toThrow(/concurrency/i);
  });
});
