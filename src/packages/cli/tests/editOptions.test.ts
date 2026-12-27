import { describe, expect, it } from 'vitest';

import { MAX_RENDER_OUTPUT_PIXELS } from '@imagevc/engine';

import {
  CLI_MAX_RENDER_OUTPUT_PIXELS,
  parseChannelGainsOption,
  parseCropOption,
  parseEditOptions,
  parseLevelsOption,
  parseResizeOption,
  planCliEditOutputDimensions,
  rotationQuarterTurnsForDegrees,
} from '../src/editOptions';

const options = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  rotate: '0',
  brightness: '100',
  contrast: '100',
  saturation: '100',
  grayscale: '0',
  sepia: '0',
  invert: '0',
  hue: '0',
  ...overrides,
});

describe('CLI exact tone options', () => {
  it('uses canonical disabled tuples when tone options are absent', () => {
    expect(parseLevelsOption(undefined)).toEqual({
      levelsEnabled: 0,
      inputBlack: 0,
      inputWhite: 255,
      outputBlack: 0,
      outputWhite: 255,
    });
    expect(parseChannelGainsOption(undefined)).toEqual({
      channelGainsEnabled: 0,
      redGain: 100,
      greenGain: 100,
      blueGain: 100,
    });
  });

  it('parses complete endpoint-bearing integer tuples', () => {
    expect(parseLevelsOption('0,255,0,255')).toEqual({
      levelsEnabled: 1,
      inputBlack: 0,
      inputWhite: 255,
      outputBlack: 0,
      outputWhite: 255,
    });
    expect(parseLevelsOption('10,200,240,240')).toEqual({
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 200,
      outputBlack: 240,
      outputWhite: 240,
    });
    expect(parseChannelGainsOption('0,100,400')).toEqual({
      channelGainsEnabled: 1,
      redGain: 0,
      greenGain: 100,
      blueGain: 400,
    });
  });

  it.each([
    '',
    '0,255,0',
    '0,255,0,255,1',
    '-1,255,0,255',
    '0,255,0.5,255',
    '0, 255,0,255',
    '0;255;0;255',
    '0,9007199254740992,0,255',
    '10,10,0,255',
    '0,256,0,255',
    '0,255,200,199',
    '0,255,0,256',
  ])('rejects malformed, unsafe, or out-of-range levels %s', (value) => {
    expect(() => parseLevelsOption(value)).toThrow(/levels/);
  });

  it.each([
    '',
    '0,100',
    '0,100,200,300',
    '-1,100,100',
    '0.5,100,100',
    '0, 100,100',
    '0;100;100',
    '0,100,9007199254740992',
    '401,100,100',
  ])('rejects malformed, unsafe, or out-of-range channel gains %s', (value) => {
    expect(() => parseChannelGainsOption(value)).toThrow(/channel-gains/);
  });

  it('includes both complete tone groups in parsed edit settings', () => {
    expect(
      parseEditOptions(
        options({
          levels: '12,220,3,244',
          channelGains: '80,100,125',
        }),
      ),
    ).toMatchObject({
      levelsEnabled: 1,
      inputBlack: 12,
      inputWhite: 220,
      outputBlack: 3,
      outputWhite: 244,
      channelGainsEnabled: 1,
      redGain: 80,
      greenGain: 100,
      blueGain: 125,
    });
  });
});

describe('CLI orientation edit options', () => {
  it.each([
    [0, 0],
    [90, 1],
    [180, 2],
    [270, 3],
  ] as const)('maps %i degrees to %i quarter turns', (degrees, turns) => {
    expect(rotationQuarterTurnsForDegrees(degrees)).toBe(turns);
  });

  it.each([-90, 1, 45, 360, Number.NaN, '90.5'])('rejects unsupported rotation %s', (value) => {
    expect(() => rotationQuarterTurnsForDegrees(value)).toThrow(/exactly/);
  });

  it('preserves color options and maps flip switches to schema enums', () => {
    expect(
      parseEditOptions(
        options({
          rotate: '270',
          flipHorizontal: true,
          flipVertical: true,
          brightness: '120',
          hue: '-45',
        }),
      ),
    ).toMatchObject({
      rotationQuarterTurns: 3,
      flipHorizontal: 1,
      flipVertical: 1,
      brightness: 120,
      hue: -45,
    });
  });
});

describe('CLI source-coordinate crop option', () => {
  it('uses the canonical disabled tuple when crop is absent', () => {
    expect(parseCropOption(undefined)).toEqual({
      cropEnabled: 0,
      cropX: 0,
      cropY: 0,
      cropWidth: 0,
      cropHeight: 0,
    });
  });

  it('parses exactly four safe integer fields', () => {
    expect(parseCropOption('12,7,30,20')).toEqual({
      cropEnabled: 1,
      cropX: 12,
      cropY: 7,
      cropWidth: 30,
      cropHeight: 20,
    });
  });

  it.each([
    '',
    '1,2,3',
    '1,2,3,4,5',
    '-1,0,1,1',
    '0,-1,1,1',
    '0,0,0,1',
    '0,0,1,0',
    '0,0,1.5,2',
    '0, 0,1,2',
    '0,0,9007199254740992,1',
  ])('rejects malformed crop %s', (value) => {
    expect(() => parseCropOption(value)).toThrow(/crop/);
  });
});

describe('CLI exact output resize option', () => {
  it('uses the canonical global output limit without the source decoder default', () => {
    expect(CLI_MAX_RENDER_OUTPUT_PIXELS).toBe(MAX_RENDER_OUTPUT_PIXELS);
    const edits = parseEditOptions(options({ resize: '7000,6000' }));
    expect(planCliEditOutputDimensions(1, 1, edits)).toEqual({
      width: 7000,
      height: 6000,
    });
  });

  it('rejects output above the global limit during deterministic planning', () => {
    const edits = {
      ...parseEditOptions(options()),
      resizeEnabled: 1 as const,
      resizeWidth: 8193,
      resizeHeight: 8192,
    };
    expect(() => planCliEditOutputDimensions(1, 1, edits)).toThrow(/pixel.*limit/);
  });

  it('reports the deterministic crop, orientation, and resize plan without mutation', () => {
    const edits = parseEditOptions(
      options({
        crop: '1,2,30,20',
        rotate: '90',
        flipHorizontal: true,
        resize: '640,480',
        brightness: '120',
      }),
    );
    const before = structuredClone(edits);
    expect(planCliEditOutputDimensions(100, 80, edits)).toEqual({
      width: 640,
      height: 480,
    });
    expect(edits).toEqual(before);
  });

  it('uses the canonical disabled tuple when resize is absent', () => {
    expect(parseResizeOption(undefined)).toEqual({
      resizeEnabled: 0,
      resizeWidth: 0,
      resizeHeight: 0,
    });
  });

  it('parses exactly two positive safe integers', () => {
    expect(parseResizeOption('640,480')).toEqual({
      resizeEnabled: 1,
      resizeWidth: 640,
      resizeHeight: 480,
    });
  });

  it.each([
    '',
    '1',
    '1,2,3',
    '0,1',
    '1,0',
    '-1,2',
    '1.5,2',
    '1, 2',
    '9007199254740992,1',
    '16385,1',
    '16384,16384',
  ])('rejects malformed or unsafe resize %s', (value) => {
    expect(() => parseResizeOption(value)).toThrow(/resize/);
  });

  it('preserves crop, orientation, and colors while enabling resize', () => {
    expect(
      parseEditOptions(options({ crop: '1,2,3,4', resize: '30,40', rotate: '90' })),
    ).toMatchObject({
      cropEnabled: 1,
      cropX: 1,
      resizeEnabled: 1,
      resizeWidth: 30,
      resizeHeight: 40,
      rotationQuarterTurns: 1,
    });
  });
});
