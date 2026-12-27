import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { DEFAULT_EDITS } from '../src/imageVersioning';
import { applyImageEditsToRgba, applyImageEditsToRgbaInPlace } from '../src/rgbaEdits';

const golden = JSON.parse(
  readFileSync(new URL('./rgbaEdits.v5-vectors.json', import.meta.url), 'utf8'),
) as {
  sourceSeed: number;
  pixels: number;
  cases: Array<{ profile: number; mask: number; sha256: string }>;
};

const profiles = [
  {},
  { brightness: 50, contrast: 133, saturation: 67, hue: 37 },
  { brightness: 121, contrast: 50, saturation: 145, hue: -180 },
  { brightness: 200, contrast: 200, saturation: 0, hue: 180 },
];

const sourceBytes = (): Uint8Array => {
  let seed = golden.sourceSeed;
  return Uint8Array.from({ length: golden.pixels * 4 }, () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 24;
  });
};

const digest = (bytes: Uint8Array | Uint8ClampedArray): string =>
  createHash('sha256').update(bytes).digest('hex');

describe('v5 disabled-effect byte compatibility', () => {
  it.each(golden.cases)('preserves profile $profile / enabled mask $mask', (vector) => {
    const source = sourceBytes();
    const originalHash = digest(source);
    const edits = {
      ...DEFAULT_EDITS,
      ...profiles[vector.profile],
      grayscale: vector.mask & 1 ? 37 : 0,
      sepia: vector.mask & 2 ? 63 : 0,
      invert: vector.mask & 4 ? 41 : 0,
    };

    expect(digest(applyImageEditsToRgba(source, edits))).toBe(vector.sha256);
    expect(digest(source)).toBe(originalHash);
    const clamped = new Uint8ClampedArray(source);
    expect(applyImageEditsToRgbaInPlace(clamped, edits)).toBe(clamped);
    expect(digest(clamped)).toBe(vector.sha256);
  });
});
