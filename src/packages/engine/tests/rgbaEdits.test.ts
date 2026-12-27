import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  IMAGE_EDIT_SEMANTICS_VERSION,
  applyImageEditsToRgba,
  applyImageEditsToRgbaInPlace,
  type EditSettings,
} from '../src';

const pixel = (red = 100, green = 150, blue = 200, alpha = 128) =>
  Uint8Array.from([red, green, blue, alpha]);

const edit = (values: Partial<EditSettings>): EditSettings => ({
  ...DEFAULT_EDITS,
  ...values,
});

describe('browser-safe RGBA edit semantics', () => {
  it('publishes the versioned canonical semantics identifier', () => {
    expect(IMAGE_EDIT_SEMANTICS_VERSION).toBe('imagevc-rgba-v5');
  });

  it('copies Uint8Array input without mutating it', () => {
    const source = pixel(10, 20, 30, 40);
    const before = Uint8Array.from(source);
    const output = applyImageEditsToRgba(source, edit({ invert: 100 }));

    expect(output).toEqual(Uint8Array.from([245, 235, 225, 40]));
    expect(source).toEqual(before);
    expect(output).not.toBe(source);
  });

  it('copies Uint8ClampedArray input into Uint8Array output', () => {
    const source = Uint8ClampedArray.from([10, 20, 30, 64]);
    const output = applyImageEditsToRgba(source, edit({ brightness: 150 }));

    expect(output).toBeInstanceOf(Uint8Array);
    expect(output).not.toBeInstanceOf(Uint8ClampedArray);
    expect(output).toEqual(Uint8Array.from([15, 30, 45, 64]));
    expect(source).toEqual(Uint8ClampedArray.from([10, 20, 30, 64]));
  });

  it.each([Uint8Array.from([10, 20, 30, 40]), Uint8ClampedArray.from([10, 20, 30, 40])])(
    'mutates and returns the identical typed-array object',
    (source) => {
      const output = applyImageEditsToRgbaInPlace(source, edit({ invert: 100 }));

      expect(output).toBe(source);
      expect(Array.from(output)).toEqual([245, 235, 225, 40]);
    },
  );

  it('preserves identity settings and every alpha byte', () => {
    const source = Uint8Array.from([10, 20, 30, 0, 100, 150, 200, 127, 5, 6, 7, 255]);

    expect(applyImageEditsToRgba(source, DEFAULT_EDITS)).toEqual(source);
  });

  it.each([
    ['brightness', edit({ brightness: 150 }), [150, 225, 255, 128]],
    ['contrast', edit({ contrast: 150 }), [86, 161, 236, 128]],
    ['saturation', edit({ saturation: 0 }), [143, 143, 143, 128]],
    ['grayscale', edit({ grayscale: 100 }), [143, 143, 143, 128]],
    ['sepia', edit({ sepia: 100 }), [192, 171, 134, 128]],
    ['invert', edit({ invert: 100 }), [155, 105, 55, 128]],
    ['hue rotation', edit({ hue: 90 }), [200, 122, 186, 128]],
  ] as const)('applies %s using exact rounded channel values', (_name, edits, expected) => {
    expect(Array.from(applyImageEditsToRgba(pixel(), edits))).toEqual(expected);
  });

  it('applies the fixed combined operation order', () => {
    const output = applyImageEditsToRgba(
      pixel(10, 20, 30, 40),
      edit({
        brightness: 200,
        contrast: 75,
        saturation: 120,
        grayscale: 25,
        sepia: 30,
        invert: 100,
        hue: 15,
      }),
    );

    expect(Array.from(output)).toEqual([195, 191, 184, 40]);
  });

  it('uses explicit Math.round semantics for final RGB channels', () => {
    expect(Array.from(applyImageEditsToRgba(pixel(1, 3, 5, 17), edit({ brightness: 50 })))).toEqual(
      [1, 2, 3, 17],
    );
  });

  it('rejects non-RGBA byte lengths', () => {
    expect(() => applyImageEditsToRgba(Uint8Array.from([1, 2, 3]), DEFAULT_EDITS)).toThrow(
      /divisible by four/,
    );
  });

  it('rejects edit settings outside the canonical ranges', () => {
    expect(() =>
      applyImageEditsToRgba(pixel(), {
        ...DEFAULT_EDITS,
        hue: 181,
      }),
    ).toThrow(/outside the supported ranges/);
  });
});
