import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  applyChannelGainsToRgba,
  applyImageEditsToRgbaFrame,
  applyLevelsToRgba,
  applyToneEditsToRgba,
  buildLevelsLut,
} from '../src/index.js';

describe('deterministic byte-domain tone edits', () => {
  it('builds the exact identity LUT for canonical disabled levels', () => {
    expect([...buildLevelsLut(DEFAULT_EDITS)]).toEqual(
      Array.from({ length: 256 }, (_, value) => value),
    );
  });

  it('clips every levels endpoint and rounds expanded and compressed ranges half up', () => {
    const expanded = buildLevelsLut({
      levelsEnabled: 1,
      inputBlack: 64,
      inputWhite: 192,
      outputBlack: 0,
      outputWhite: 255,
    });
    expect([
      expanded[0],
      expanded[63],
      expanded[64],
      expanded[128],
      expanded[192],
      expanded[255],
    ]).toEqual([0, 0, 0, 128, 255, 255]);

    const compressed = buildLevelsLut({
      levelsEnabled: 1,
      inputBlack: 0,
      inputWhite: 255,
      outputBlack: 50,
      outputWhite: 200,
    });
    expect([compressed[0], compressed[128], compressed[255]]).toEqual([50, 125, 200]);

    const constantOutput = buildLevelsLut({
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 20,
      outputBlack: 77,
      outputWhite: 77,
    });
    expect([
      constantOutput[0],
      constantOutput[10],
      constantOutput[15],
      constantOutput[255],
    ]).toEqual([77, 77, 77, 77]);
  });

  it('applies levels defensively without changing input or alpha', () => {
    const source = Uint8ClampedArray.from([9, 15, 21, 7, 10, 20, 100, 211]);
    const before = Uint8ClampedArray.from(source);
    const output = applyLevelsToRgba(source, {
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 20,
      outputBlack: 0,
      outputWhite: 255,
    });

    expect(output).toEqual(Uint8Array.from([0, 128, 255, 7, 0, 255, 255, 211]));
    expect(source).toEqual(before);
    expect(output).not.toBe(source);
  });

  it('applies exact 0, 100, and 400 percent channel gains with byte clamping', () => {
    const source = Uint8Array.from([1, 2, 100, 7, 255, 128, 64, 8]);
    const before = Uint8Array.from(source);

    expect(
      applyChannelGainsToRgba(source, {
        channelGainsEnabled: 1,
        redGain: 0,
        greenGain: 100,
        blueGain: 400,
      }),
    ).toEqual(Uint8Array.from([0, 2, 255, 7, 0, 128, 255, 8]));
    expect(
      applyChannelGainsToRgba(source, {
        channelGainsEnabled: 1,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
      }),
    ).toEqual(source);
    expect(source).toEqual(before);
  });

  it('applies levels before channel gains', () => {
    const source = Uint8Array.from([75, 75, 75, 33]);
    const output = applyToneEditsToRgba(
      source,
      {
        levelsEnabled: 1,
        inputBlack: 100,
        inputWhite: 200,
        outputBlack: 0,
        outputWhite: 255,
      },
      {
        channelGainsEnabled: 1,
        redGain: 200,
        greenGain: 200,
        blueGain: 200,
      },
    );

    expect(output).toEqual(Uint8Array.from([0, 0, 0, 33]));
    expect(source).toEqual(Uint8Array.from([75, 75, 75, 33]));
  });

  it('applies crop, flips, rotation, resize, levels, gains, then legacy color', () => {
    const pixel = (value: number, alpha: number): number[] => [value, value, value, alpha];
    const source = Uint8Array.from([
      ...pixel(10, 10),
      ...pixel(20, 20),
      ...pixel(30, 30),
      ...pixel(40, 40),
      ...pixel(75, 77),
      ...pixel(60, 60),
    ]);
    const before = Uint8Array.from(source);
    const rendered = applyImageEditsToRgbaFrame(
      { width: 3, height: 2, rgba: source },
      {
        ...DEFAULT_EDITS,
        cropEnabled: 1,
        cropX: 1,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 2,
        flipHorizontal: 1,
        flipVertical: 1,
        rotationQuarterTurns: 1,
        resizeEnabled: 1,
        resizeWidth: 1,
        resizeHeight: 1,
        levelsEnabled: 1,
        inputBlack: 50,
        inputWhite: 100,
        outputBlack: 0,
        outputWhite: 200,
        channelGainsEnabled: 1,
        redGain: 200,
        greenGain: 100,
        blueGain: 0,
        invert: 100,
      },
    );

    expect(rendered).toEqual({
      width: 1,
      height: 1,
      rgba: Uint8Array.from([55, 155, 255, 77]),
    });
    expect(source).toEqual(before);
  });

  it('rejects malformed groups and incomplete RGBA pixels without mutation', () => {
    expect(() =>
      buildLevelsLut({
        levelsEnabled: 0,
        inputBlack: 1,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
      }),
    ).toThrow(/Levels settings/);
    expect(() =>
      applyChannelGainsToRgba(Uint8Array.from([1, 2, 3, 4]), {
        channelGainsEnabled: 1,
        redGain: 401,
        greenGain: 100,
        blueGain: 100,
      }),
    ).toThrow(/Channel-gain settings/);
    expect(() => applyLevelsToRgba(Uint8Array.from([1, 2, 3]), DEFAULT_EDITS)).toThrow(
      /divisible by four/,
    );
  });
});
