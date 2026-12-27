import { isEditSettings, type EditSettings } from './imageVersioning.js';

export const IMAGE_EDIT_SEMANTICS_VERSION = 'imagevc-rgba-v5' as const;

export const deterministicLuminance = (red: number, green: number, blue: number): number =>
  red * 0.213 + green * 0.715 + blue * 0.072;

export const deterministicLumaByte = (red: number, green: number, blue: number): number =>
  Math.floor((213 * red + 715 * green + 72 * blue + 500) / 1000);

export type MutableRgbaBytes = Uint8Array | Uint8ClampedArray;

type Rgb = [number, number, number];

const clampChannel = (value: number): number => Math.min(255, Math.max(0, value));
const interpolate = (from: number, to: number, amount: number): number =>
  from + (to - from) * amount;

const applyBrightness = (rgb: Rgb, amount: number): Rgb => {
  const factor = amount / 100;
  return rgb.map((value) => clampChannel(value * factor)) as Rgb;
};

const applyContrast = (rgb: Rgb, amount: number): Rgb => {
  const factor = amount / 100;
  return rgb.map((value) => clampChannel((value - 128) * factor + 128)) as Rgb;
};

const applySaturation = (rgb: Rgb, amount: number): Rgb => {
  const factor = amount / 100;
  const luminance = deterministicLuminance(rgb[0], rgb[1], rgb[2]);
  return rgb.map((value) => clampChannel(interpolate(luminance, value, factor))) as Rgb;
};

const applyGrayscale = (rgb: Rgb, amount: number): Rgb => {
  const factor = amount / 100;
  const luminance = deterministicLuminance(rgb[0], rgb[1], rgb[2]);
  return rgb.map((value) => clampChannel(interpolate(value, luminance, factor))) as Rgb;
};

const applySepia = (rgb: Rgb, amount: number): Rgb => {
  const factor = amount / 100;
  const sepia: Rgb = [
    rgb[0] * 0.393 + rgb[1] * 0.769 + rgb[2] * 0.189,
    rgb[0] * 0.349 + rgb[1] * 0.686 + rgb[2] * 0.168,
    rgb[0] * 0.272 + rgb[1] * 0.534 + rgb[2] * 0.131,
  ];
  return rgb.map((value, index) => clampChannel(interpolate(value, sepia[index]!, factor))) as Rgb;
};

const applyInvert = (rgb: Rgb, amount: number): Rgb => {
  const factor = amount / 100;
  return rgb.map((value) => clampChannel(interpolate(value, 255 - value, factor))) as Rgb;
};

const applyHueRotation = (rgb: Rgb, degrees: number): Rgb => {
  if (degrees === 0) return rgb;
  const radians = (degrees * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const [red, green, blue] = rgb;

  return [
    clampChannel(
      red * (0.213 + cosine * 0.787 - sine * 0.213) +
        green * (0.715 - cosine * 0.715 - sine * 0.715) +
        blue * (0.072 - cosine * 0.072 + sine * 0.928),
    ),
    clampChannel(
      red * (0.213 - cosine * 0.213 + sine * 0.143) +
        green * (0.715 + cosine * 0.285 + sine * 0.14) +
        blue * (0.072 - cosine * 0.072 - sine * 0.283),
    ),
    clampChannel(
      red * (0.213 - cosine * 0.213 - sine * 0.787) +
        green * (0.715 - cosine * 0.715 + sine * 0.715) +
        blue * (0.072 + cosine * 0.928 + sine * 0.072),
    ),
  ];
};

export function applyImageEditsToRgbaInPlace<T extends MutableRgbaBytes>(
  rgba: T,
  edits: EditSettings,
): T {
  if (rgba.length % 4 !== 0) throw new Error('RGBA source length must be divisible by four.');
  if (!isEditSettings(edits)) throw new Error('Edit settings are outside the supported ranges.');

  for (let index = 0; index < rgba.length; index += 4) {
    let rgb: Rgb = [rgba[index]!, rgba[index + 1]!, rgba[index + 2]!];
    if (edits.brightness !== 100) rgb = applyBrightness(rgb, edits.brightness);
    rgb = applyContrast(rgb, edits.contrast);
    rgb = applySaturation(rgb, edits.saturation);
    if (edits.grayscale !== 0) rgb = applyGrayscale(rgb, edits.grayscale);
    if (edits.sepia !== 0) rgb = applySepia(rgb, edits.sepia);
    if (edits.invert !== 0) rgb = applyInvert(rgb, edits.invert);
    rgb = applyHueRotation(rgb, edits.hue);

    rgba[index] = Math.round(rgb[0]);
    rgba[index + 1] = Math.round(rgb[1]);
    rgba[index + 2] = Math.round(rgb[2]);
  }
  return rgba;
}

export const applyImageEditsToRgba = (
  source: Uint8Array | Uint8ClampedArray,
  edits: EditSettings,
): Uint8Array => applyImageEditsToRgbaInPlace(Uint8Array.from(source), edits);
