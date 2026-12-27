import { describe, expect, it } from 'vitest';

import {
  MAX_RENDER_OUTPUT_EDGE,
  MAX_RENDER_OUTPUT_PIXELS,
  computeRgbaHistogram,
  copyRgbaHistogram,
} from '../src/index.js';

describe('exact RGBA and luma histograms', () => {
  it('counts all pixels into exact channel/luma bins and reports complete summaries', () => {
    const source = Uint8Array.from([0, 10, 20, 0, 255, 10, 30, 255, 128, 200, 30, 128]);
    const before = Uint8Array.from(source);
    const histogram = computeRgbaHistogram({ rgba: source, width: 3, height: 1 });

    expect(histogram).toMatchObject({ width: 3, height: 1, pixelCount: 3 });
    expect(histogram.red.bins).toBeInstanceOf(Uint32Array);
    expect([histogram.red.bins[0], histogram.red.bins[128], histogram.red.bins[255]]).toEqual([
      1, 1, 1,
    ]);
    expect(histogram.red).toMatchObject({
      sum: 383,
      mean: 383 / 3,
      minOccupied: 0,
      maxOccupied: 255,
      clippedLow: 1,
      clippedHigh: 1,
    });
    expect(histogram.green).toMatchObject({
      sum: 220,
      mean: 220 / 3,
      minOccupied: 10,
      maxOccupied: 200,
      clippedLow: 0,
      clippedHigh: 0,
    });
    expect(histogram.blue).toMatchObject({
      sum: 80,
      mean: 80 / 3,
      minOccupied: 20,
      maxOccupied: 30,
    });
    expect(histogram.alpha).toMatchObject({
      sum: 383,
      mean: 383 / 3,
      minOccupied: 0,
      maxOccupied: 255,
      clippedLow: 1,
      clippedHigh: 1,
    });
    expect([histogram.luma.bins[9], histogram.luma.bins[64], histogram.luma.bins[172]]).toEqual([
      1, 1, 1,
    ]);
    expect(histogram.luma).toMatchObject({
      sum: 245,
      mean: 245 / 3,
      minOccupied: 9,
      maxOccupied: 172,
      clippedLow: 0,
      clippedHigh: 0,
    });
    for (const channel of [
      histogram.red,
      histogram.green,
      histogram.blue,
      histogram.alpha,
      histogram.luma,
    ]) {
      expect(channel.bins.reduce((sum, count) => sum + count, 0)).toBe(3);
    }
    expect(source).toEqual(before);
  });

  it('includes fully transparent RGB bytes rather than discarding their pixel', () => {
    const histogram = computeRgbaHistogram({
      rgba: Uint8ClampedArray.from([200, 100, 50, 0]),
      width: 1,
      height: 1,
    });

    expect(histogram.red.bins[200]).toBe(1);
    expect(histogram.green.bins[100]).toBe(1);
    expect(histogram.blue.bins[50]).toBe(1);
    expect(histogram.alpha.bins[0]).toBe(1);
  });

  it('returns defensive bins from calculation and explicit copies', () => {
    const first = computeRgbaHistogram({
      rgba: Uint8Array.from([0, 1, 2, 3]),
      width: 1,
      height: 1,
    });
    const copied = copyRgbaHistogram(first);
    copied.red.bins[0] = 99;
    copied.luma.bins[1] = 99;

    expect(first.red.bins[0]).toBe(1);
    expect(first.luma.bins[1]).toBe(1);
    expect(copied.red.bins).not.toBe(first.red.bins);
    expect(
      computeRgbaHistogram({ rgba: Uint8Array.from([0, 1, 2, 3]), width: 1, height: 1 }).red
        .bins[0],
    ).toBe(1);
  });

  it('keeps maximum supported counts exact in Uint32 bins and Number sums', () => {
    expect(MAX_RENDER_OUTPUT_PIXELS).toBeLessThan(0x1_0000_0000);
    expect(Number.isSafeInteger(MAX_RENDER_OUTPUT_PIXELS * 255)).toBe(true);
    expect(MAX_RENDER_OUTPUT_EDGE).toBe(16_384);
    expect(MAX_RENDER_OUTPUT_PIXELS).toBe(67_108_864);
  });

  it('rejects invalid dimensions, resource limits, and mismatched RGBA lengths', () => {
    expect(() => computeRgbaHistogram({ rgba: new Uint8Array(), width: 0, height: 1 })).toThrow(
      /positive safe integers/,
    );
    expect(() =>
      computeRgbaHistogram({
        rgba: new Uint8Array(),
        width: MAX_RENDER_OUTPUT_EDGE + 1,
        height: 1,
      }),
    ).toThrow(/edge limit/);
    expect(() =>
      computeRgbaHistogram({ rgba: new Uint8Array(), width: 8_193, height: 8_192 }),
    ).toThrow(/pixel count/);
    expect(() => computeRgbaHistogram({ rgba: new Uint8Array(3), width: 1, height: 1 })).toThrow(
      /byte length/,
    );
  });
});
