import { PNG } from 'pngjs';
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_EDITS,
  PngBitmapRenderer,
  applyImageEditsToRgba,
  applyImageEditsToRgbaFrame,
  decodePngSourceBytes,
  validatePngSourceBytes,
  type Hash,
  type ImageBlobResolver,
} from '../src';
import { encodePng } from '../src/infrastructure/rendering/png';

const sourceHash = `sha256:${'a'.repeat(64)}` as Hash;

class StaticBlobResolver implements ImageBlobResolver {
  constructor(private readonly bytes: Uint8Array) {}

  async get(hash: Hash): Promise<Uint8Array> {
    if (hash !== sourceHash) throw new Error(`missing blob ${hash}`);
    return new Uint8Array(this.bytes);
  }
}

describe('content-addressed PNG bitmap rendering', () => {
  it('validates PNG source bytes and returns only bounded dimensions', () => {
    const source = encodePng({
      width: 2,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255, 100, 150, 200, 128]),
    });

    expect(validatePngSourceBytes(source, { maxPixels: 2 })).toEqual({
      width: 2,
      height: 1,
    });
  });

  it('decodes PNG source bytes through the engine-owned codec boundary', () => {
    const source = encodePng({
      width: 2,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 40, 100, 150, 200, 250]),
    });

    expect(decodePngSourceBytes(source, { maxPixels: 2 })).toEqual({
      width: 2,
      height: 1,
      rgba: Uint8Array.from([10, 20, 30, 40, 100, 150, 200, 250]),
    });
  });

  it('returns isolated RGBA bytes for each decoded PNG result', () => {
    const source = encodePng({
      width: 1,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 40]),
    });
    const first = decodePngSourceBytes(source);
    first.rgba[0] = 255;

    expect(decodePngSourceBytes(source).rgba).toEqual(Uint8Array.from([10, 20, 30, 40]));
  });

  it('requires non-empty Uint8Array PNG source bytes', () => {
    expect(() => validatePngSourceBytes(new Uint8Array())).toThrow(/must not be empty/);
    expect(() => validatePngSourceBytes([1, 2, 3] as unknown as Uint8Array)).toThrow(/Uint8Array/);
  });

  it('rejects malformed PNG source bytes', () => {
    expect(() => validatePngSourceBytes(Uint8Array.from([1, 2, 3, 4]))).toThrow(/supported PNG/);
  });

  it('rejects oversized IHDR dimensions before decoding or checking the stale CRC', () => {
    const source = encodePng({
      width: 1,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255]),
    });
    const oversizedHeader = new Uint8Array(source);
    const view = new DataView(
      oversizedHeader.buffer,
      oversizedHeader.byteOffset,
      oversizedHeader.byteLength,
    );
    view.setUint32(16, 3, false);
    view.setUint32(20, 2, false);

    expect(() => validatePngSourceBytes(oversizedHeader, { maxPixels: 5 })).toThrow(
      /PNG pixel count 6 exceeds/,
    );
  });

  it('rejects malformed PNG signatures and IHDR framing with product-level errors', () => {
    const source = encodePng({
      width: 1,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255]),
    });
    const invalidSignature = new Uint8Array(source);
    invalidSignature[0] = 0;
    const invalidIhdrLength = new Uint8Array(source);
    new DataView(
      invalidIhdrLength.buffer,
      invalidIhdrLength.byteOffset,
      invalidIhdrLength.byteLength,
    ).setUint32(8, 12, false);
    const invalidIhdrType = new Uint8Array(source);
    invalidIhdrType[12] = 0;

    for (const malformed of [
      source.subarray(0, 32),
      invalidSignature,
      invalidIhdrLength,
      invalidIhdrType,
    ]) {
      expect(() => validatePngSourceBytes(malformed)).toThrow(/supported PNG/);
    }
  });

  it.each([0, -1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid maxPixels value %s',
    (maxPixels) => {
      const source = encodePng({
        width: 1,
        height: 1,
        data: Uint8Array.from([10, 20, 30, 255]),
      });

      expect(() => validatePngSourceBytes(source, { maxPixels })).toThrow(/positive safe integer/);
      expect(() => new PngBitmapRenderer(new StaticBlobResolver(source), { maxPixels })).toThrow(
        /positive safe integer/,
      );
    },
  );

  it('rejects decoded PNGs over the configured pixel limit', () => {
    const source = encodePng({
      width: 2,
      height: 2,
      data: Uint8Array.from([
        10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255,
      ]),
    });

    expect(() => validatePngSourceBytes(source, { maxPixels: 3 })).toThrow(/pixel count 4/);
  });

  it('preserves identity edits and alpha without mutating source bytes', () => {
    const source = Uint8Array.from([10, 20, 30, 40, 100, 150, 200, 250]);
    const output = applyImageEditsToRgba(source, DEFAULT_EDITS);

    expect(Array.from(output)).toEqual(Array.from(source));
    expect(output).not.toBe(source);
  });

  it('applies adjustments in a deterministic order', () => {
    const source = Uint8Array.from([10, 20, 30, 40]);
    const output = applyImageEditsToRgba(source, {
      ...DEFAULT_EDITS,
      brightness: 200,
      invert: 100,
    });

    expect(Array.from(output)).toEqual([235, 215, 195, 40]);
  });

  it('uses deterministic luminance for full grayscale', () => {
    const source = Uint8Array.from([100, 150, 200, 255]);
    const output = applyImageEditsToRgba(source, { ...DEFAULT_EDITS, grayscale: 100 });

    expect(Array.from(output)).toEqual([143, 143, 143, 255]);
  });

  it('decodes a stored PNG, edits its pixels, and emits a valid PNG', async () => {
    const source = encodePng({
      width: 2,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255, 100, 150, 200, 128]),
    });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source));

    const rendered = await renderer.render(sourceHash, { ...DEFAULT_EDITS, invert: 100 });
    const decoded = PNG.sync.read(Buffer.from(rendered));

    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect(Array.from(decoded.data)).toEqual([245, 235, 225, 255, 155, 105, 55, 128]);
  });

  it('emits byte-identical output for repeated renders', async () => {
    const source = encodePng({
      width: 2,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255, 100, 150, 200, 128]),
    });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source));
    const edits = { ...DEFAULT_EDITS, contrast: 140, hue: 45, sepia: 30 };

    const first = await renderer.render(sourceHash, edits);
    const second = await renderer.render(sourceHash, edits);

    expect(first).toEqual(second);
  });

  it('encodes transformed dimensions and exact alpha-preserving orientation pixels', async () => {
    const source = encodePng({
      width: 3,
      height: 2,
      data: Uint8Array.from([
        1, 11, 21, 31, 2, 12, 22, 32, 3, 13, 23, 33, 4, 14, 24, 34, 5, 15, 25, 35, 6, 16, 26, 36,
      ]),
    });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source));
    const rendered = await renderer.render(sourceHash, {
      ...DEFAULT_EDITS,
      rotationQuarterTurns: 1,
      flipHorizontal: 1,
    });
    const decoded = PNG.sync.read(Buffer.from(rendered));

    expect([decoded.width, decoded.height]).toEqual([2, 3]);
    expect(
      Array.from(decoded.data.filter((_value: number, index: number) => index % 4 === 0)),
    ).toEqual([6, 3, 5, 2, 4, 1]);
    expect(
      Array.from(decoded.data.filter((_value: number, index: number) => index % 4 === 3)),
    ).toEqual([36, 33, 35, 32, 34, 31]);
  });

  it('encodes exact source-crop pixels and cropped transformed dimensions', async () => {
    const rgba = Uint8Array.from({ length: 4 * 3 * 4 }, (_, index) => index + 1);
    const source = encodePng({ width: 4, height: 3, data: rgba });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source));
    const edits = {
      ...DEFAULT_EDITS,
      cropEnabled: 1 as const,
      cropX: 1,
      cropY: 0,
      cropWidth: 2,
      cropHeight: 3,
      rotationQuarterTurns: 1 as const,
    };

    const rendered = await renderer.render(sourceHash, edits);
    const decoded = PNG.sync.read(Buffer.from(rendered));
    const expected = applyImageEditsToRgbaFrame({ width: 4, height: 3, rgba }, edits);

    expect([decoded.width, decoded.height]).toEqual([3, 2]);
    expect(Array.from(decoded.data)).toEqual(Array.from(expected.rgba));
    expect(
      Array.from(decoded.data.filter((_value: number, index: number) => index % 4 === 0)),
    ).toEqual([37, 21, 5, 41, 25, 9]);
    expect(
      Array.from(decoded.data.filter((_value: number, index: number) => index % 4 === 3)),
    ).toEqual([40, 24, 8, 44, 28, 12]);
  });

  it('encodes deterministic nearest-center resize pixels and exact output dimensions', async () => {
    const rgba = Uint8Array.from([1, 11, 21, 31, 2, 12, 22, 32, 3, 13, 23, 33, 4, 14, 24, 34]);
    const source = encodePng({ width: 4, height: 1, data: rgba });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source));
    const edits = {
      ...DEFAULT_EDITS,
      resizeEnabled: 1 as const,
      resizeWidth: 2,
      resizeHeight: 1,
    };

    const rendered = await renderer.render(sourceHash, edits);
    const decoded = PNG.sync.read(Buffer.from(rendered));

    expect([decoded.width, decoded.height]).toEqual([2, 1]);
    expect(Array.from(decoded.data)).toEqual([2, 12, 22, 32, 4, 14, 24, 34]);
  });

  it('matches semantics-v5 tone ordering and bytes across the Node PNG adapter', async () => {
    const pixel = (value: number, alpha: number): number[] => [value, value, value, alpha];
    const rgba = Uint8Array.from([
      ...pixel(10, 10),
      ...pixel(20, 20),
      ...pixel(30, 30),
      ...pixel(40, 40),
      ...pixel(75, 77),
      ...pixel(60, 60),
    ]);
    const before = Uint8Array.from(rgba);
    const source = encodePng({ width: 3, height: 2, data: rgba });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source));
    const edits = {
      ...DEFAULT_EDITS,
      cropEnabled: 1 as const,
      cropX: 1,
      cropY: 0,
      cropWidth: 2,
      cropHeight: 2,
      flipHorizontal: 1 as const,
      flipVertical: 1 as const,
      rotationQuarterTurns: 1 as const,
      resizeEnabled: 1 as const,
      resizeWidth: 1,
      resizeHeight: 1,
      levelsEnabled: 1 as const,
      inputBlack: 50,
      inputWhite: 100,
      outputBlack: 0,
      outputWhite: 200,
      channelGainsEnabled: 1 as const,
      redGain: 200,
      greenGain: 100,
      blueGain: 0,
      invert: 100,
    };

    const first = await renderer.render(sourceHash, edits);
    const second = await renderer.render(sourceHash, edits);
    const decoded = PNG.sync.read(Buffer.from(first));

    expect([decoded.width, decoded.height, decoded.data.byteLength]).toEqual([1, 1, 4]);
    expect(Array.from(decoded.data)).toEqual([55, 155, 255, 77]);
    expect(first).toEqual(second);
    expect(rgba).toEqual(before);
  });

  it('enforces configured output pixel limits after resize', async () => {
    const source = encodePng({
      width: 1,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255]),
    });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source), { maxPixels: 4 });

    await expect(
      renderer.render(sourceHash, {
        ...DEFAULT_EDITS,
        resizeEnabled: 1,
        resizeWidth: 3,
        resizeHeight: 2,
      }),
    ).rejects.toThrow(/pixel count 6/);
  });

  it('rejects an oversized planned output before invoking the frame transform', async () => {
    const source = encodePng({
      width: 1,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255]),
    });
    const frameTransform = vi.fn(applyImageEditsToRgbaFrame);
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source), {
      maxSourcePixels: 1,
      maxOutputPixels: 4,
      frameTransform,
    });

    await expect(
      renderer.render(sourceHash, {
        ...DEFAULT_EDITS,
        resizeEnabled: 1,
        resizeWidth: 3,
        resizeHeight: 2,
      }),
    ).rejects.toThrow(/pixel count 6/);
    expect(frameTransform).not.toHaveBeenCalled();
  });

  it('supports independent source and output budgets', async () => {
    const source = encodePng({
      width: 2,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255, 40, 50, 60, 255]),
    });
    const outputLimited = new PngBitmapRenderer(new StaticBlobResolver(source), {
      maxSourcePixels: 2,
      maxOutputPixels: 1,
    });
    await expect(outputLimited.render(sourceHash, DEFAULT_EDITS)).rejects.toThrow(/pixel count 2/);

    const sourceLimited = new PngBitmapRenderer(new StaticBlobResolver(source), {
      maxSourcePixels: 1,
      maxOutputPixels: 2,
    });
    await expect(sourceLimited.render(sourceHash, DEFAULT_EDITS)).rejects.toThrow(/pixel count 2/);
  });

  it('keeps legacy maxPixels as the limit for both source and output', async () => {
    const source = encodePng({
      width: 1,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255]),
    });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source), { maxPixels: 1 });
    await expect(
      renderer.render(sourceHash, {
        ...DEFAULT_EDITS,
        resizeEnabled: 1,
        resizeWidth: 2,
        resizeHeight: 1,
      }),
    ).rejects.toThrow(/pixel count 2/);
  });

  it('matches the browser-safe engine frame kernel for all 16 orientation combinations', async () => {
    const rgba = Uint8Array.from([
      1, 11, 21, 31, 2, 12, 22, 32, 3, 13, 23, 33, 4, 14, 24, 34, 5, 15, 25, 35, 6, 16, 26, 36,
    ]);
    const source = encodePng({ width: 3, height: 2, data: rgba });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source));

    for (const rotationQuarterTurns of [0, 1, 2, 3] as const) {
      for (const flipHorizontal of [0, 1] as const) {
        for (const flipVertical of [0, 1] as const) {
          const edits = {
            ...DEFAULT_EDITS,
            rotationQuarterTurns,
            flipHorizontal,
            flipVertical,
          };
          const expected = applyImageEditsToRgbaFrame({ width: 3, height: 2, rgba }, edits);
          const rendered = await renderer.render(sourceHash, edits);
          const decoded = PNG.sync.read(Buffer.from(rendered));
          expect([decoded.width, decoded.height]).toEqual([expected.width, expected.height]);
          expect(Array.from(decoded.data)).toEqual(Array.from(expected.rgba));
        }
      }
    }
  });

  it('enforces configured pixel limits before processing', async () => {
    const source = encodePng({
      width: 2,
      height: 1,
      data: Uint8Array.from([10, 20, 30, 255, 100, 150, 200, 128]),
    });
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(source), { maxPixels: 1 });

    await expect(renderer.render(sourceHash, DEFAULT_EDITS)).rejects.toThrow(/pixel count/);
  });

  it('rejects invalid source bytes with a product-level error', async () => {
    const renderer = new PngBitmapRenderer(new StaticBlobResolver(Uint8Array.from([1, 2, 3, 4])));

    await expect(renderer.render(sourceHash, DEFAULT_EDITS)).rejects.toThrow(/supported PNG/);
  });
});
