import {
  isChannelGainsEditSettings,
  isLevelsEditSettings,
  type ChannelGainsEditSettings,
  type LevelsEditSettings,
} from './imageVersioning.js';

export type MutableToneRgbaBytes = Uint8Array | Uint8ClampedArray;

const clampByte = (value: number): number => Math.min(255, Math.max(0, value));

const validateRgbaLength = (rgba: MutableToneRgbaBytes): void => {
  if (rgba.byteLength % 4 !== 0) {
    throw new Error('RGBA source length must be divisible by four.');
  }
};

export const buildLevelsLut = (levels: LevelsEditSettings): Uint8Array => {
  if (!isLevelsEditSettings(levels)) throw new Error('Levels settings are malformed.');
  const values = new Uint8Array(256);
  if (levels.levelsEnabled === 0) {
    for (let value = 0; value < values.length; value += 1) values[value] = value;
    return values;
  }

  const inputRange = levels.inputWhite - levels.inputBlack;
  const outputRange = levels.outputWhite - levels.outputBlack;
  for (let value = 0; value < values.length; value += 1) {
    if (value <= levels.inputBlack) {
      values[value] = levels.outputBlack;
    } else if (value >= levels.inputWhite) {
      values[value] = levels.outputWhite;
    } else {
      const numerator = (value - levels.inputBlack) * outputRange;
      values[value] = clampByte(
        levels.outputBlack + Math.floor((2 * numerator + inputRange) / (2 * inputRange)),
      );
    }
  }
  return values;
};

export const applyLevelsToRgbaInPlace = <T extends MutableToneRgbaBytes>(
  rgba: T,
  levels: LevelsEditSettings,
): T => {
  validateRgbaLength(rgba);
  const lut = buildLevelsLut(levels);
  for (let index = 0; index < rgba.length; index += 4) {
    rgba[index] = lut[rgba[index]!]!;
    rgba[index + 1] = lut[rgba[index + 1]!]!;
    rgba[index + 2] = lut[rgba[index + 2]!]!;
  }
  return rgba;
};

export const applyLevelsToRgba = (
  rgba: MutableToneRgbaBytes,
  levels: LevelsEditSettings,
): Uint8Array => applyLevelsToRgbaInPlace(Uint8Array.from(rgba), levels);

export const applyChannelGainsToRgbaInPlace = <T extends MutableToneRgbaBytes>(
  rgba: T,
  gains: ChannelGainsEditSettings,
): T => {
  validateRgbaLength(rgba);
  if (!isChannelGainsEditSettings(gains)) {
    throw new Error('Channel-gain settings are malformed.');
  }
  if (gains.channelGainsEnabled === 0) return rgba;

  const gainValues = [gains.redGain, gains.greenGain, gains.blueGain] as const;
  for (let index = 0; index < rgba.length; index += 4) {
    for (let channel = 0; channel < gainValues.length; channel += 1) {
      rgba[index + channel] = clampByte(
        Math.floor((rgba[index + channel]! * gainValues[channel]! + 50) / 100),
      );
    }
  }
  return rgba;
};

export const applyChannelGainsToRgba = (
  rgba: MutableToneRgbaBytes,
  gains: ChannelGainsEditSettings,
): Uint8Array => applyChannelGainsToRgbaInPlace(Uint8Array.from(rgba), gains);

export const applyToneEditsToRgbaInPlace = <T extends MutableToneRgbaBytes>(
  rgba: T,
  levels: LevelsEditSettings,
  gains: ChannelGainsEditSettings,
): T => {
  validateRgbaLength(rgba);
  const lut = buildLevelsLut(levels);
  if (!isChannelGainsEditSettings(gains)) {
    throw new Error('Channel-gain settings are malformed.');
  }
  const gainValues = [gains.redGain, gains.greenGain, gains.blueGain] as const;
  for (let index = 0; index < rgba.length; index += 4) {
    for (let channel = 0; channel < gainValues.length; channel += 1) {
      const leveled = lut[rgba[index + channel]!]!;
      rgba[index + channel] =
        gains.channelGainsEnabled === 0
          ? leveled
          : clampByte(Math.floor((leveled * gainValues[channel]! + 50) / 100));
    }
  }
  return rgba;
};

export const applyToneEditsToRgba = (
  rgba: MutableToneRgbaBytes,
  levels: LevelsEditSettings,
  gains: ChannelGainsEditSettings,
): Uint8Array => applyToneEditsToRgbaInPlace(Uint8Array.from(rgba), levels, gains);
