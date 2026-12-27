import { describe, expect, it } from 'vitest';

import { alignRevisionCompareFrames } from './rgba-frame-alignment';

describe('revision comparison frame alignment', () => {
  it('centers unequal frames on a transparent maximum-size canvas without resampling', () => {
    const result = alignRevisionCompareFrames(
      {
        width: 1,
        height: 3,
        rgba: Uint8ClampedArray.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
      },
      {
        width: 3,
        height: 1,
        rgba: Uint8ClampedArray.from([21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]),
      },
    );

    expect(result.alignment).toEqual({
      canvasWidth: 3,
      canvasHeight: 3,
      leftX: 1,
      leftY: 0,
      rightX: 0,
      rightY: 1,
    });
    expect(Array.from(result.left.rgba)).toEqual([
      0, 0, 0, 0, 1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0, 5, 6, 7, 8, 0, 0, 0, 0, 0, 0, 0, 0, 9, 10, 11,
      12, 0, 0, 0, 0,
    ]);
    expect(Array.from(result.right.rgba)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it('returns defensive buffers and rejects malformed frames', () => {
    const frame = { width: 1, height: 1, rgba: Uint8ClampedArray.from([1, 2, 3, 4]) };
    const result = alignRevisionCompareFrames(frame, frame);
    result.left.rgba[0] = 99;
    expect(frame.rgba[0]).toBe(1);
    expect(() =>
      alignRevisionCompareFrames({ width: 1, height: 1, rgba: new Uint8ClampedArray(3) }, frame),
    ).toThrow(/length/);
  });
});
