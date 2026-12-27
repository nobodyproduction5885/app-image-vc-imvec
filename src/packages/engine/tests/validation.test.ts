import { describe, expect, it } from 'vitest';

import {
  assertTileKey,
  formatValidationErrors,
  normalizeTileKey,
  resolveRenderTarget,
  safeParseManifest,
} from '../src';
import type { Manifest } from '../src';

describe('validation utilities', () => {
  const manifest: Manifest = {
    version: 1,
    baseImage: {
      blob: `sha256:${'a'.repeat(64)}`,
      colorSpace: 'srgb',
      dimensions: [128, 96],
    },
    layers: [
      { id: 'bg', type: 'raster', source: '@base' },
      { id: 'fg', type: 'vector', source: `sha256:${'b'.repeat(64)}` },
    ],
  };

  it('parses valid manifests and reports structural errors', () => {
    const result = safeParseManifest(manifest);
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('unexpected failure');
    expect(result.data.layers).not.toBe(manifest.layers);

    const failure = safeParseManifest(null);
    expect(failure.success).toBe(false);
    if (failure.success) throw new Error('expected failure');
    const messages = formatValidationErrors(failure.error);
    expect(messages[0]).toMatch(/manifest must be an object/);
  });

  it('normalizes every supported manifest field and rejects malformed nested values', () => {
    const richManifest = {
      ...manifest,
      layers: [
        {
          id: 'adjust',
          type: 'adjustment',
          op: 'color.balance',
          params: {
            enabled: true,
            label: 'warm',
            amount: 0.5,
            nullable: null,
            values: [1, 'two', false],
            nested: { ignored: undefined },
          },
          blend: {
            mode: 'overlay',
            opacity: 0.75,
            mask: `sha256:${'c'.repeat(64)}`,
          },
          source: '@base',
        },
      ],
    };
    const parsed = safeParseManifest(richManifest);
    expect(parsed.success).toBe(true);
    if (!parsed.success) throw new Error('unexpected failure');
    expect(parsed.data.layers[0]).toMatchObject({
      id: 'adjust',
      op: 'color.balance',
      source: '@base',
      blend: { mode: 'overlay', opacity: 0.75 },
    });

    const malformed = safeParseManifest({
      version: 2,
      baseImage: {
        blob: `sha256:${'A'.repeat(64)}`,
        colorSpace: ' ',
        dimensions: [0.5, Number.POSITIVE_INFINITY],
      },
      layers: [
        null,
        {
          id: '',
          type: 'unknown',
          op: '',
          params: {
            infinite: Number.NaN,
            invalid: Symbol('invalid'),
            invalidArray: [Symbol('invalid')],
          },
          blend: { mode: 'unknown', opacity: 2, mask: 'not-a-hash' },
          source: '',
        },
        { id: 'bad-blend', type: 'raster', blend: 'normal' },
        { id: 'missing-opacity', type: 'vector', blend: { mode: 'screen' } },
      ],
    });
    expect(malformed.success).toBe(false);
    if (malformed.success) throw new Error('expected failure');
    const paths = malformed.error.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(
      expect.arrayContaining([
        'version',
        'baseImage.blob',
        'baseImage.colorSpace',
        'baseImage.dimensions.0',
        'baseImage.dimensions.1',
        'layers.0',
        'layers.1.id',
        'layers.1.type',
        'layers.1.op',
        'layers.1.params.infinite',
        'layers.1.params.invalid',
        'layers.1.params.invalidArray.0',
        'layers.1.blend.mode',
        'layers.1.blend.opacity',
        'layers.1.blend.mask',
        'layers.1.source',
        'layers.2.blend',
        'layers.3.blend.opacity',
      ]),
    );

    for (const invalidBaseImage of [undefined, [], { dimensions: [1] }]) {
      const invalid = safeParseManifest({ version: 1, baseImage: invalidBaseImage, layers: [] });
      expect(invalid.success).toBe(false);
    }
  });

  it('resolves render target overrides with validation', () => {
    const overrides = { width: 256, format: 'webp' };
    const resolved = resolveRenderTarget(manifest, overrides);
    expect(resolved).toEqual({ width: 256, height: 96, format: 'webp' });

    try {
      resolveRenderTarget(manifest, { format: 'gif' });
      expect.fail('Expected ValidationError to be thrown');
    } catch (err) {
      expect(err).toHaveProperty('issues');
      const validationError = err as { issues: Array<{ path: string[]; message: string }> };
      expect(validationError.issues[0]!.message).toMatch(/must be one of/);
    }
  });

  it('coerces valid target dimensions and reports every invalid override', () => {
    expect(resolveRenderTarget(manifest)).toEqual({ width: 128, height: 96, format: 'png' });
    expect(resolveRenderTarget(manifest, null)).toEqual({ width: 128, height: 96, format: 'png' });
    expect(resolveRenderTarget(manifest, { width: '320', height: '240', format: 'avif' })).toEqual({
      width: 320,
      height: 240,
      format: 'avif',
    });

    for (const overrides of [
      { width: 0 },
      { width: 1.5 },
      { height: Number.NaN },
      { height: 'not-a-number' },
    ]) {
      expect(() => resolveRenderTarget(manifest, overrides)).toThrow();
    }
  });

  it('normalizes and asserts tile keys', () => {
    const normalized = normalizeTileKey({ x: '2', y: '3', mip: '1' });
    expect(normalized).toEqual({ x: 2, y: 3, mip: 1 });

    try {
      normalizeTileKey({ x: -1, y: 0 });
      expect.fail('Expected ValidationError to be thrown');
    } catch (err) {
      expect(err).toHaveProperty('issues');
      const validationError = err as { issues: Array<{ path: string[]; message: string }> };
      expect(validationError.issues[0]!.message).toMatch(/must be a non-negative integer/);
    }

    try {
      assertTileKey({ x: 1 });
      expect.fail('Expected ValidationError to be thrown');
    } catch (err) {
      expect(err).toHaveProperty('issues');
      const validationError = err as { issues: Array<{ path: string[]; message: string }> };
      expect(validationError.issues[0]!.message).toMatch(/x and y are required/);
    }
  });

  it('covers explicit and default tile-coordinate validation paths', () => {
    expect(normalizeTileKey({ x: 0, y: 1 })).toEqual({ x: 0, y: 1, mip: 0 });
    expect(assertTileKey({ x: '4', y: '5', mip: '2' })).toEqual({ x: 4, y: 5, mip: 2 });

    for (const invalid of [null, [], 'tile']) {
      expect(() => assertTileKey(invalid)).toThrow();
      expect(() => normalizeTileKey(invalid)).toThrow();
    }
    for (const invalid of [
      { x: 0, y: -1 },
      { x: 0, y: 1.25 },
      { x: 0, y: 1, mip: Number.POSITIVE_INFINITY },
    ]) {
      expect(() => assertTileKey(invalid)).toThrow();
      expect(() => normalizeTileKey(invalid)).toThrow();
    }
  });
});
