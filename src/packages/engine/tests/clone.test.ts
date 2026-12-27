import { describe, expect, it } from 'vitest';

import { cloneBaseImage, cloneLayer, cloneManifest } from '../src';
import type { Manifest } from '../src';

describe('clone utilities', () => {
  const manifest: Manifest = {
    version: 1,
    baseImage: { blob: `sha256:${'1'.repeat(64)}`, colorSpace: 'srgb', dimensions: [10, 20] },
    layers: [
      { id: 'bg', type: 'raster', source: '@base' },
      {
        id: 'adjust',
        type: 'adjustment',
        op: 'adjust.curves',
        params: { gamma: 1.2, lift: { r: 1 } },
      },
    ],
  };

  it('clones base image dimensions defensively', () => {
    const clone = cloneBaseImage(manifest.baseImage);
    expect(clone).toEqual(manifest.baseImage);
    expect(clone).not.toBe(manifest.baseImage);
    expect(clone.dimensions).not.toBe(manifest.baseImage.dimensions);
  });

  it('clones layers with nested params', () => {
    const layer = cloneLayer(manifest.layers[1]!);
    expect(layer).toEqual(manifest.layers[1]);
    expect(layer).not.toBe(manifest.layers[1]);
    expect(layer.params).not.toBe(manifest.layers[1]!.params);
  });

  it('clones entire manifests', () => {
    const cloned = cloneManifest(manifest);
    expect(cloned).toEqual(manifest);
    expect(cloned.layers[1]).not.toBe(manifest.layers[1]);
  });
});
