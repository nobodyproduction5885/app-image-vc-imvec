import { describe, expect, it } from 'vitest';

import { computeRgbaDifference } from '../src/rgbaDiff.js';

describe('computeRgbaDifference', () => {
  it('returns exact zero metrics and a transparent heatmap for identical input', () => {
    const left = Uint8ClampedArray.from([1, 2, 3, 4]);
    const right = left.slice();

    const result = computeRgbaDifference({
      left,
      right,
      width: 1,
      height: 1,
    });

    expect(result.metrics).toEqual({
      width: 1,
      height: 1,
      pixelCount: 1,
      changedPixelCount: 0,
      changedPixelRatio: 0,
      meanAbsoluteChannelDelta: 0,
      maxChannelDelta: 0,
      totalAbsoluteChannelDelta: 0,
    });
    expect([...result.heatmapRgba]).toEqual([0, 0, 0, 0]);
  });

  it('reports one changed RGB channel exactly', () => {
    const result = computeRgbaDifference({
      left: Uint8ClampedArray.from([10, 20, 30, 255]),
      right: Uint8ClampedArray.from([15, 20, 30, 255]),
      width: 1,
      height: 1,
    });

    expect(result.metrics).toMatchObject({
      changedPixelCount: 1,
      changedPixelRatio: 1,
      totalAbsoluteChannelDelta: 5,
      meanAbsoluteChannelDelta: 1.25,
      maxChannelDelta: 5,
    });
    expect([...result.heatmapRgba]).toEqual([5, 5, 5, 255]);
  });

  it('counts alpha-only changes', () => {
    const result = computeRgbaDifference({
      left: Uint8ClampedArray.from([10, 20, 30, 100]),
      right: Uint8ClampedArray.from([10, 20, 30, 120]),
      width: 1,
      height: 1,
    });

    expect(result.metrics.totalAbsoluteChannelDelta).toBe(20);
    expect(result.metrics.maxChannelDelta).toBe(20);
    expect([...result.heatmapRgba]).toEqual([20, 20, 20, 255]);
  });

  it('compares all channels across multiple pixels without mutating input', () => {
    const left = Uint8ClampedArray.from([0, 10, 20, 30, 255, 255, 255, 255]);
    const right = Uint8ClampedArray.from([255, 10, 20, 31, 255, 250, 255, 255]);
    const leftBefore = [...left];
    const rightBefore = [...right];

    const result = computeRgbaDifference({
      left,
      right,
      width: 2,
      height: 1,
    });

    expect(result.metrics).toMatchObject({
      pixelCount: 2,
      changedPixelCount: 2,
      changedPixelRatio: 1,
      totalAbsoluteChannelDelta: 261,
      meanAbsoluteChannelDelta: 261 / 8,
      maxChannelDelta: 255,
    });
    expect([...result.heatmapRgba]).toEqual([255, 255, 255, 255, 5, 5, 5, 255]);
    expect([...left]).toEqual(leftBefore);
    expect([...right]).toEqual(rightBefore);
    expect(result.heatmapRgba).not.toBe(left);
    expect(result.heatmapRgba).not.toBe(right);
  });

  it('rejects unsafe dimensions, overflow, and mismatched lengths', () => {
    expect(() =>
      computeRgbaDifference({
        left: new Uint8ClampedArray(),
        right: new Uint8ClampedArray(),
        width: 0,
        height: 1,
      }),
    ).toThrow(/positive safe/);
    expect(() =>
      computeRgbaDifference({
        left: new Uint8ClampedArray(),
        right: new Uint8ClampedArray(),
        width: Number.MAX_SAFE_INTEGER,
        height: 2,
      }),
    ).toThrow(/overflow/);
    expect(() =>
      computeRgbaDifference({
        left: new Uint8ClampedArray(3),
        right: new Uint8ClampedArray(4),
        width: 1,
        height: 1,
      }),
    ).toThrow(/exactly match/);
  });
});
