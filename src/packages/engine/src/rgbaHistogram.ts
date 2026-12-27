import { MAX_RENDER_OUTPUT_EDGE, MAX_RENDER_OUTPUT_PIXELS } from './imageVersioning.js';
import { deterministicLumaByte } from './rgbaEdits.js';

export interface HistogramChannel {
  bins: Uint32Array;
  sum: number;
  mean: number;
  minOccupied: number | null;
  maxOccupied: number | null;
  clippedLow: number;
  clippedHigh: number;
}

export interface RgbaHistogram {
  width: number;
  height: number;
  pixelCount: number;
  red: HistogramChannel;
  green: HistogramChannel;
  blue: HistogramChannel;
  alpha: HistogramChannel;
  luma: HistogramChannel;
}

const summarize = (bins: Uint32Array, sum: number, pixelCount: number): HistogramChannel => {
  let minOccupied: number | null = null;
  let maxOccupied: number | null = null;
  for (let value = 0; value < bins.length; value += 1) {
    if (bins[value] === 0) continue;
    minOccupied ??= value;
    maxOccupied = value;
  }
  return {
    bins: Uint32Array.from(bins),
    sum,
    mean: sum / pixelCount,
    minOccupied,
    maxOccupied,
    clippedLow: bins[0]!,
    clippedHigh: bins[255]!,
  };
};

const copyChannel = (channel: HistogramChannel): HistogramChannel => ({
  ...channel,
  bins: Uint32Array.from(channel.bins),
});

export const copyRgbaHistogram = (histogram: RgbaHistogram): RgbaHistogram => ({
  width: histogram.width,
  height: histogram.height,
  pixelCount: histogram.pixelCount,
  red: copyChannel(histogram.red),
  green: copyChannel(histogram.green),
  blue: copyChannel(histogram.blue),
  alpha: copyChannel(histogram.alpha),
  luma: copyChannel(histogram.luma),
});

export const computeRgbaHistogram = (input: {
  rgba: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}): RgbaHistogram => {
  if (!(input.rgba instanceof Uint8Array || input.rgba instanceof Uint8ClampedArray)) {
    throw new Error('Histogram RGBA input must be an unsigned byte array.');
  }
  if (
    !Number.isSafeInteger(input.width) ||
    input.width <= 0 ||
    !Number.isSafeInteger(input.height) ||
    input.height <= 0
  ) {
    throw new Error('Histogram dimensions must be positive safe integers.');
  }
  if (input.width > MAX_RENDER_OUTPUT_EDGE || input.height > MAX_RENDER_OUTPUT_EDGE) {
    throw new Error(
      `Histogram dimensions exceed the ${MAX_RENDER_OUTPUT_EDGE.toString()}-pixel edge limit.`,
    );
  }
  const pixelCount = input.width * input.height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount > MAX_RENDER_OUTPUT_PIXELS) {
    throw new Error(
      `Histogram pixel count exceeds the ${MAX_RENDER_OUTPUT_PIXELS.toString()}-pixel limit.`,
    );
  }
  if (input.rgba.byteLength !== pixelCount * 4) {
    throw new Error('Histogram RGBA byte length does not match its dimensions.');
  }

  const bins = Array.from({ length: 5 }, () => new Uint32Array(256));
  const sums = [0, 0, 0, 0, 0];
  for (let index = 0; index < input.rgba.length; index += 4) {
    const red = input.rgba[index]!;
    const green = input.rgba[index + 1]!;
    const blue = input.rgba[index + 2]!;
    const alpha = input.rgba[index + 3]!;
    const luma = deterministicLumaByte(red, green, blue);
    bins[0]![red] = bins[0]![red]! + 1;
    bins[1]![green] = bins[1]![green]! + 1;
    bins[2]![blue] = bins[2]![blue]! + 1;
    bins[3]![alpha] = bins[3]![alpha]! + 1;
    bins[4]![luma] = bins[4]![luma]! + 1;
    sums[0]! += red;
    sums[1]! += green;
    sums[2]! += blue;
    sums[3]! += alpha;
    sums[4]! += luma;
  }

  return {
    width: input.width,
    height: input.height,
    pixelCount,
    red: summarize(bins[0]!, sums[0]!, pixelCount),
    green: summarize(bins[1]!, sums[1]!, pixelCount),
    blue: summarize(bins[2]!, sums[2]!, pixelCount),
    alpha: summarize(bins[3]!, sums[3]!, pixelCount),
    luma: summarize(bins[4]!, sums[4]!, pixelCount),
  };
};
