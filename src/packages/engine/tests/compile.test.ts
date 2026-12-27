import { describe, it, expect } from 'vitest';

import { compile, ManifestCompileError } from '../src';
import type { Manifest } from '../src';

describe('compile', () => {
  it('produces stable hash for equivalent manifests', () => {
    const m: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:abc', colorSpace: 'srgb', dimensions: [100, 100] },
      layers: [{ id: 'bg', type: 'raster', source: '@base' }],
    };
    const a = compile(m);
    const b = compile(JSON.parse(JSON.stringify(m)));
    expect(a.hash).toBe(b.hash);
    expect(a.base).toEqual(m.baseImage);
    expect(a.base).not.toBe(m.baseImage);
    expect(a.base.dimensions).not.toBe(m.baseImage.dimensions);
    expect(b.layers).toHaveLength(m.layers.length);
  });

  it('sorts layers respecting dependency references', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [64, 64] },
      layers: [
        { id: 'final', type: 'vector', source: '@grade' },
        { id: 'texture', type: 'raster', source: `sha256:${'f'.repeat(64)}` },
        {
          id: 'grade',
          type: 'adjustment',
          op: 'adjust.curves',
          params: { gamma: 1.2 },
          source: '@base',
        },
      ],
    };

    const plan = compile(manifest);
    expect(plan.layers.map((layer) => layer.id)).toEqual(['texture', 'grade', 'final']);
    expect(plan.layers[0]).not.toBe(manifest.layers[1]);
  });

  it('throws for missing dependencies', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [32, 32] },
      layers: [{ id: 'composite', type: 'vector', source: '@missing' }],
    };

    expect(() => compile(manifest)).toThrow(/unknown layer/i);
  });

  it('throws for cyclic dependencies', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [32, 32] },
      layers: [
        { id: 'a', type: 'raster', source: '@b' },
        { id: 'b', type: 'adjustment', op: 'adjust.curves', params: { gamma: 1.1 }, source: '@a' },
      ],
    };

    expect(() => compile(manifest)).toThrow(/a -> b -> a/);
  });

  it('throws for duplicate layer identifiers', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [16, 16] },
      layers: [
        { id: 'layer', type: 'raster', source: '@base' },
        { id: 'layer', type: 'vector', source: '@base' },
      ],
    };

    expect(() => compile(manifest)).toThrow(/duplicate layer id/i);
  });

  it('throws for self-referential dependencies', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [16, 16] },
      layers: [{ id: 'self', type: 'vector', source: '@self' }],
    };

    expect(() => compile(manifest)).toThrow(/cannot depend on itself/i);
  });

  it('deep clones layer params to keep plans immutable', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [48, 48] },
      layers: [
        {
          id: 'adjust',
          type: 'adjustment',
          op: 'adjust.curves',
          params: { gamma: 1.3, lift: { r: 1.1 } },
          source: '@base',
        },
      ],
    };

    const plan = compile(manifest);
    expect(plan.layers[0]!.params).toEqual(manifest.layers[0]!.params);
    expect(plan.layers[0]!.params).not.toBe(manifest.layers[0]!.params);
  });

  it('includes base image metadata in the plan hash', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [120, 80] },
      layers: [{ id: 'bg', type: 'raster', source: '@base' }],
    };

    const planA = compile(manifest);
    const planB = compile({
      ...manifest,
      baseImage: { ...manifest.baseImage, colorSpace: 'display-p3' },
    });

    expect(planA.hash).not.toBe(planB.hash);
  });

  it('allows overriding dependencies for hashing', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [64, 64] },
      layers: [{ id: 'bg', type: 'raster', source: '@base' }],
    };

    const plan = compile(manifest, {
      hashPlan: () => 'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    });

    expect(plan.hash).toBe(
      'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    );
  });

  it('throws when overridden dependencies break invariants', () => {
    const manifest: Manifest = {
      version: 1,
      baseImage: { blob: 'sha256:base', colorSpace: 'srgb', dimensions: [64, 64] },
      layers: [{ id: 'bg', type: 'raster', source: '@base' }],
    };

    expect(() =>
      compile(manifest, {
        hashPlan: () => 'invalid-hash' as Manifest['baseImage']['blob'],
      }),
    ).toThrow(ManifestCompileError);
  });
});
