import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  applyImageEditsToRgba,
  applyImageEditsToRgbaFrame,
  mapSourceCropRectangleToFrame,
  nearestCenterSourceIndex,
  orientationOutputDimensions,
  projectResizeDimensionsForPreview,
  resizeRgbaFrameNearest,
  renderedOutputDimensions,
  resolveCropRectangle,
  type EditSettings,
} from '../src';

const source = Uint8Array.from([
  1, 11, 21, 31, 2, 12, 22, 32, 3, 13, 23, 33, 4, 14, 24, 34, 5, 15, 25, 35, 6, 16, 26, 36,
]);

const pixelOrder = (rgba: Uint8Array): string =>
  Array.from({ length: rgba.byteLength / 4 }, (_, index) =>
    String.fromCharCode(64 + rgba[index * 4]!),
  ).join('');

const orientation = (
  rotationQuarterTurns: 0 | 1 | 2 | 3,
  flipHorizontal: 0 | 1,
  flipVertical: 0 | 1,
): EditSettings => ({
  ...DEFAULT_EDITS,
  rotationQuarterTurns,
  flipHorizontal,
  flipVertical,
});

describe('deterministic nearest-center resize semantics', () => {
  it('maps destination pixel centers with the exact integer contract', () => {
    expect([0, 1, 2, 3].map((index) => nearestCenterSourceIndex(index, 2, 4))).toEqual([
      0, 0, 1, 1,
    ]);
    expect([0, 1].map((index) => nearestCenterSourceIndex(index, 4, 2))).toEqual([1, 3]);
  });

  it('matches exact upscale and downscale golden vectors without mutating input', () => {
    const row = Uint8Array.from([1, 2, 3, 41, 9, 8, 7, 49]);
    const before = Uint8Array.from(row);
    const upscaled = resizeRgbaFrameNearest(
      { width: 2, height: 1, rgba: row },
      { width: 4, height: 1 },
    );
    expect(Array.from(upscaled.rgba)).toEqual([1, 2, 3, 41, 1, 2, 3, 41, 9, 8, 7, 49, 9, 8, 7, 49]);
    const downscaled = resizeRgbaFrameNearest(
      { width: 4, height: 1, rgba: upscaled.rgba },
      { width: 2, height: 1 },
    );
    expect(downscaled.rgba).toEqual(row);
    expect(row).toEqual(before);
  });

  it('applies crop, orientation, resize, then color in canonical order', () => {
    const edits: EditSettings = {
      ...DEFAULT_EDITS,
      cropEnabled: 1,
      cropX: 1,
      cropY: 0,
      cropWidth: 2,
      cropHeight: 2,
      rotationQuarterTurns: 1,
      resizeEnabled: 1,
      resizeWidth: 4,
      resizeHeight: 2,
      invert: 100,
    };
    const result = applyImageEditsToRgbaFrame({ width: 3, height: 2, rgba: source }, edits);
    expect([result.width, result.height]).toEqual([4, 2]);
    expect(pixelOrder(result.rgba)).toHaveLength(8);
    expect(Array.from(result.rgba.filter((_, index) => index % 4 === 3))).toEqual([
      35, 35, 32, 32, 36, 36, 33, 33,
    ]);
  });

  it('projects huge persisted targets into deterministic preview budgets', () => {
    expect(projectResizeDimensionsForPreview(8_192, 4_096, 1_024, 1_048_576)).toEqual({
      width: 1_024,
      height: 512,
    });
    expect(projectResizeDimensionsForPreview(4_096, 16_384, 1_024, 300_000)).toEqual({
      width: 256,
      height: 1_024,
    });
  });

  it.each([
    { ...DEFAULT_EDITS, resizeEnabled: 0, resizeWidth: 1 },
    { ...DEFAULT_EDITS, resizeEnabled: 1, resizeWidth: 0, resizeHeight: 1 },
    { ...DEFAULT_EDITS, resizeEnabled: 1, resizeWidth: 16_385, resizeHeight: 1 },
    { ...DEFAULT_EDITS, resizeEnabled: 1, resizeWidth: 16_384, resizeHeight: 16_384 },
  ])('rejects non-canonical or unsafe resize settings %#', (edits) => {
    expect(() =>
      applyImageEditsToRgbaFrame({ width: 3, height: 2, rgba: source }, edits as EditSettings),
    ).toThrow();
  });
});

describe('deterministic RGBA frame orientation', () => {
  it.each([
    [0, 0, 0, 'ABCDEF'],
    [0, 0, 1, 'DEFABC'],
    [0, 1, 0, 'CBAFED'],
    [0, 1, 1, 'FEDCBA'],
    [1, 0, 0, 'DAEBFC'],
    [1, 0, 1, 'ADBECF'],
    [1, 1, 0, 'FCEBDA'],
    [1, 1, 1, 'CFBEAD'],
    [2, 0, 0, 'FEDCBA'],
    [2, 0, 1, 'CBAFED'],
    [2, 1, 0, 'DEFABC'],
    [2, 1, 1, 'ABCDEF'],
    [3, 0, 0, 'CFBEAD'],
    [3, 0, 1, 'FCEBDA'],
    [3, 1, 0, 'ADBECF'],
    [3, 1, 1, 'DAEBFC'],
  ] as const)(
    'maps q=%i horizontal=%i vertical=%i with the golden pixel order %s',
    (quarterTurns, horizontal, vertical, expected) => {
      const before = Uint8Array.from(source);
      const result = applyImageEditsToRgbaFrame(
        { width: 3, height: 2, rgba: source },
        orientation(quarterTurns, horizontal, vertical),
      );

      expect(pixelOrder(result.rgba)).toBe(expected);
      expect([result.width, result.height]).toEqual(quarterTurns % 2 === 0 ? [3, 2] : [2, 3]);
      expect(Array.from(result.rgba.filter((_, index) => index % 4 === 3))).toEqual(
        Array.from(expected, (label: string) => 31 + label.charCodeAt(0) - 65),
      );
      expect(source).toEqual(before);
      expect(result.rgba).not.toBe(source);
    },
  );

  it.each([
    [0, 3, 2],
    [1, 2, 3],
    [2, 3, 2],
    [3, 2, 3],
  ] as const)('reports output dimensions for quarter turn %i', (quarterTurns, width, height) => {
    expect(orientationOutputDimensions(3, 2, orientation(quarterTurns, 0, 0))).toEqual({
      width,
      height,
    });
  });

  it('applies existing color operations after pixel relocation', () => {
    const result = applyImageEditsToRgbaFrame(
      { width: 3, height: 2, rgba: source },
      { ...orientation(1, 0, 0), invert: 100 },
    );
    expect(Array.from(result.rgba.slice(0, 4))).toEqual([251, 241, 231, 34]);
  });

  it('keeps default-orientation color bytes identical to the v1 color-only kernel', () => {
    const edits = { ...DEFAULT_EDITS, brightness: 135, contrast: 80, hue: -30, sepia: 15 };
    const frame = applyImageEditsToRgbaFrame({ width: 3, height: 2, rgba: source }, edits);
    expect(frame.rgba).toEqual(applyImageEditsToRgba(source, edits));
  });

  it.each([
    [{ width: 0, height: 1, rgba: new Uint8Array() }, DEFAULT_EDITS],
    [{ width: 1, height: 1, rgba: new Uint8Array(3) }, DEFAULT_EDITS],
    [{ width: Number.MAX_SAFE_INTEGER, height: 2, rgba: new Uint8Array() }, DEFAULT_EDITS],
    [
      { width: 1, height: 1, rgba: new Uint8Array(4) },
      { ...DEFAULT_EDITS, rotationQuarterTurns: 4 },
    ],
  ] as const)('rejects invalid dimensions, length, overflow, or enum values', (frame, edits) => {
    expect(() => applyImageEditsToRgbaFrame(frame, edits as EditSettings)).toThrow();
  });
});

describe('deterministic source-coordinate crop semantics', () => {
  const crop = (x: number, y: number, width: number, height: number): EditSettings => ({
    ...DEFAULT_EDITS,
    cropEnabled: 1,
    cropX: x,
    cropY: y,
    cropWidth: width,
    cropHeight: height,
  });

  it('resolves disabled crop to the complete frame and validates exact bounds', () => {
    expect(resolveCropRectangle(3, 2, DEFAULT_EDITS)).toEqual({ x: 0, y: 0, width: 3, height: 2 });
    expect(resolveCropRectangle(3, 2, crop(2, 1, 1, 1))).toEqual({
      x: 2,
      y: 1,
      width: 1,
      height: 1,
    });
    expect(() => resolveCropRectangle(3, 2, crop(2, 1, 2, 1))).toThrow(/bounds/);
  });

  it.each([
    [crop(0, 0, 1, 2), 'AD'],
    [crop(2, 0, 1, 2), 'CF'],
    [crop(0, 0, 3, 1), 'ABC'],
    [crop(0, 1, 3, 1), 'DEF'],
    [crop(1, 0, 2, 2), 'BCEF'],
    [crop(1, 1, 1, 1), 'E'],
  ] as const)('selects exact crop pixels %#', (edits, expected) => {
    const before = Uint8Array.from(source);
    const result = applyImageEditsToRgbaFrame({ width: 3, height: 2, rgba: source }, edits);
    expect(pixelOrder(result.rgba)).toBe(expected);
    expect(source).toEqual(before);
  });

  it.each([
    [0, 0, 0, 'AB'],
    [0, 0, 1, 'AB'],
    [0, 1, 0, 'BA'],
    [0, 1, 1, 'BA'],
    [1, 0, 0, 'AB'],
    [1, 0, 1, 'AB'],
    [1, 1, 0, 'BA'],
    [1, 1, 1, 'BA'],
    [2, 0, 0, 'BA'],
    [2, 0, 1, 'BA'],
    [2, 1, 0, 'AB'],
    [2, 1, 1, 'AB'],
    [3, 0, 0, 'BA'],
    [3, 0, 1, 'BA'],
    [3, 1, 0, 'AB'],
    [3, 1, 1, 'AB'],
  ] as const)(
    'crops before q=%i horizontal=%i vertical=%i with order %s',
    (rotationQuarterTurns, flipHorizontal, flipVertical, expected) => {
      const edits = {
        ...crop(0, 0, 2, 1),
        flipHorizontal,
        flipVertical,
        rotationQuarterTurns,
      };
      const result = applyImageEditsToRgbaFrame({ width: 3, height: 2, rgba: source }, edits);
      expect(pixelOrder(result.rgba)).toBe(expected);
      expect(Array.from(result.rgba.filter((_, index) => index % 4 === 3))).toEqual(
        Array.from(expected, (label) => 31 + label.charCodeAt(0) - 65),
      );
      expect(result.rgba.byteLength).toBe(8);
      expect(renderedOutputDimensions(3, 2, edits)).toEqual({
        width: rotationQuarterTurns % 2 === 0 ? 2 : 1,
        height: rotationQuarterTurns % 2 === 0 ? 1 : 2,
      });
    },
  );

  it('maps source edges into a bounded frame with floor left/top and ceil right/bottom', () => {
    expect(mapSourceCropRectangleToFrame(10, 7, 5, 4, crop(1, 1, 7, 5))).toEqual({
      x: 0,
      y: 0,
      width: 4,
      height: 4,
    });
  });

  it.each([
    { ...DEFAULT_EDITS, cropEnabled: 0, cropWidth: 1 },
    { ...DEFAULT_EDITS, cropEnabled: 1, cropWidth: 0, cropHeight: 1 },
    { ...DEFAULT_EDITS, cropEnabled: 1, cropX: -1, cropWidth: 1, cropHeight: 1 },
  ])('rejects malformed crop settings %#', (edits) => {
    expect(() => resolveCropRectangle(3, 2, edits as EditSettings)).toThrow();
  });
});
