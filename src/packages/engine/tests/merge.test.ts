import { describe, expect, it } from 'vitest';

import { mergeManifests } from '../src';
import type { Manifest } from '../src';

const manifest = (layers: Manifest['layers']): Manifest => ({
  version: 1,
  baseImage: { blob: `sha256:${'0'.repeat(64)}`, colorSpace: 'srgb', dimensions: [32, 32] },
  layers,
});

describe('mergeManifests', () => {
  it('merges non-conflicting layer changes', () => {
    const base = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);
    const ours = manifest([
      { id: 'bg', type: 'raster', source: '@base' },
      { id: 'grade', type: 'adjustment', op: 'adjust.curves', source: '@bg' },
    ]);
    const theirs = manifest([
      { id: 'bg', type: 'raster', source: '@base', blend: { mode: 'normal', opacity: 1 } },
    ]);

    const result = mergeManifests(base, ours, theirs);
    expect(result.conflicts).toHaveLength(0);
    expect(result.result.layers).toHaveLength(2);
    expect(result.result.layers[0]).not.toBe(ours.layers[0]);
    expect(result.result.baseImage).not.toBe(base.baseImage);
  });

  it('reports conflicts for divergent edits', () => {
    const base = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);
    const ours = manifest([{ id: 'bg', type: 'raster', source: '@theirs' }]);
    const theirs = manifest([{ id: 'bg', type: 'raster', source: '@ours' }]);

    const result = mergeManifests(base, ours, theirs);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({ path: 'layers.bg', reason: 'diverged' });
  });

  it('prefers deletions when base is unchanged', () => {
    const base = manifest([
      { id: 'bg', type: 'raster', source: '@base' },
      { id: 'overlay', type: 'vector', source: '@bg' },
    ]);
    const ours = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);
    const theirs = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);

    const result = mergeManifests(base, ours, theirs);
    expect(result.result.layers).toHaveLength(1);
  });

  it('reports deletion-versus-modification and base-image divergence', () => {
    const base = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);
    const ours = manifest([]);
    const theirs = manifest([{ id: 'bg', type: 'raster', source: '@changed' }]);
    ours.baseImage = { ...ours.baseImage, dimensions: [64, 64] };
    theirs.baseImage = { ...theirs.baseImage, dimensions: [96, 96] };

    const result = mergeManifests(base, ours, theirs);
    expect(result.result.layers).toEqual([{ id: 'bg', type: 'raster', source: '@changed' }]);
    expect(result.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'layers.bg', reason: 'deleted-vs-modified' }),
        expect.objectContaining({ path: 'baseImage', reason: 'diverged' }),
      ]),
    );
  });

  it('supports dependency overrides for cloning', () => {
    const base = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);
    const ours = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);
    const theirs = manifest([{ id: 'bg', type: 'raster', source: '@base' }]);

    const result = mergeManifests(base, ours, theirs, {
      cloneLayer: (layer) => ({ ...layer, id: `${layer.id}-clone` }),
    });

    expect(result.result.layers[0]?.id).toBe('bg-clone');
  });
});
