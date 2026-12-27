export interface RgbaDifferenceMetrics {
  width: number;
  height: number;
  pixelCount: number;
  changedPixelCount: number;
  changedPixelRatio: number;
  meanAbsoluteChannelDelta: number;
  maxChannelDelta: number;
  totalAbsoluteChannelDelta: number;
}

export interface RgbaDifferenceResult {
  metrics: RgbaDifferenceMetrics;
  heatmapRgba: Uint8ClampedArray;
}

/**
 * Ratio and mean fields are unrounded IEEE-754 quotients. Counts and absolute
 * channel-delta totals are exact integers.
 */
export const computeRgbaDifference = ({
  left,
  right,
  width,
  height,
}: {
  left: Uint8ClampedArray;
  right: Uint8ClampedArray;
  width: number;
  height: number;
}): RgbaDifferenceResult => {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError('RGBA dimensions must be positive safe integers.');
  }
  if (width > Math.floor(Number.MAX_SAFE_INTEGER / height)) {
    throw new RangeError('RGBA dimensions overflow the safe integer range.');
  }

  const pixelCount = width * height;
  if (pixelCount > Math.floor(Number.MAX_SAFE_INTEGER / 4)) {
    throw new RangeError('RGBA byte length overflows the safe integer range.');
  }
  const expectedLength = pixelCount * 4;
  if (left.length !== expectedLength || right.length !== expectedLength) {
    throw new RangeError('RGBA buffers must exactly match the supplied dimensions.');
  }

  const heatmapRgba = new Uint8ClampedArray(expectedLength);
  let changedPixelCount = 0;
  let totalAbsoluteChannelDelta = 0;
  let maxChannelDelta = 0;

  for (let offset = 0; offset < expectedLength; offset += 4) {
    let intensity = 0;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(left[offset + channel]! - right[offset + channel]!);
      totalAbsoluteChannelDelta += delta;
      intensity = Math.max(intensity, delta);
      maxChannelDelta = Math.max(maxChannelDelta, delta);
    }

    if (intensity > 0) {
      changedPixelCount += 1;
      heatmapRgba.set([intensity, intensity, intensity, 255], offset);
    }
  }

  return {
    metrics: {
      width,
      height,
      pixelCount,
      changedPixelCount,
      changedPixelRatio: changedPixelCount / pixelCount,
      meanAbsoluteChannelDelta: totalAbsoluteChannelDelta / expectedLength,
      maxChannelDelta,
      totalAbsoluteChannelDelta,
    },
    heatmapRgba,
  };
};
