import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  decodeSourceDataUrl,
  hashSourceDataUrl,
  validateDecodedImageDimensions,
} from './source-integrity';

const pngBytes = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('0000000049454e44ae426082', 'hex'),
]);
const jpegBytes = Buffer.from('ffd8ff00ffd9', 'hex');
const demoSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>';

const dataUrl = (mime: 'png' | 'jpeg', bytes: Buffer): string =>
  `data:image/${mime};base64,${bytes.toString('base64')}`;

const expectedHash = (bytes: Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

const alternateBase64Spelling = (sourceDataUrl: string): string => {
  const splitAt = sourceDataUrl.indexOf(',');
  const prefix = sourceDataUrl.slice(0, splitAt + 1);
  const payload = sourceDataUrl.slice(splitAt + 1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const paddingIndex = payload.indexOf('=');
  if (paddingIndex <= 0) throw new Error('Fixture must contain base64 padding.');
  const index = paddingIndex - 1;
  const value = alphabet.indexOf(payload[index]!);
  return `${prefix}${payload.slice(0, index)}${alphabet[value + 1]}${payload.slice(index + 1)}`;
};

describe('source identity', () => {
  it.each([
    ['PNG', dataUrl('png', pngBytes), pngBytes],
    ['JPEG', dataUrl('jpeg', jpegBytes), jpegBytes],
    [
      'demo SVG',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(demoSvg)}`,
      Buffer.from(demoSvg, 'utf8'),
    ],
  ])('hashes exact decoded %s bytes', async (_label, sourceDataUrl, bytes) => {
    await expect(hashSourceDataUrl(sourceDataUrl)).resolves.toBe(expectedHash(bytes));
  });

  it('hashes decoded bytes rather than the base64 spelling', async () => {
    const canonical = dataUrl('png', pngBytes);
    const alternate = alternateBase64Spelling(canonical);

    expect(alternate).not.toBe(canonical);
    expect(decodeSourceDataUrl(alternate).bytes).toEqual(decodeSourceDataUrl(canonical).bytes);
    await expect(hashSourceDataUrl(alternate)).resolves.toBe(await hashSourceDataUrl(canonical));
  });
});

describe('decoded image dimension contract', () => {
  it('accepts valid boundary dimensions', () => {
    expect(validateDecodedImageDimensions(MAX_IMAGE_EDGE, 1)).toEqual({
      width: MAX_IMAGE_EDGE,
      height: 1,
    });
    expect(validateDecodedImageDimensions(8192, MAX_IMAGE_PIXELS / 8192)).toEqual({
      width: 8192,
      height: MAX_IMAGE_PIXELS / 8192,
    });
  });

  it('rejects zero dimensions', () => {
    expect(() => validateDecodedImageDimensions(0, 1)).toThrow(/greater than zero/);
    expect(() => validateDecodedImageDimensions(1, 0)).toThrow(/greater than zero/);
  });

  it('rejects dimensions above either edge limit', () => {
    expect(() => validateDecodedImageDimensions(MAX_IMAGE_EDGE + 1, 1)).toThrow(/width exceeds/);
    expect(() => validateDecodedImageDimensions(1, MAX_IMAGE_EDGE + 1)).toThrow(/height exceeds/);
  });

  it('rejects total decoded pixels above the limit', () => {
    expect(() => validateDecodedImageDimensions(8193, 8192)).toThrow(/pixel count exceeds/);
  });

  it.each([
    [Number.POSITIVE_INFINITY, 1],
    [Number.NaN, 1],
    [Number.MAX_SAFE_INTEGER + 1, 1],
    [1.5, 1],
  ])('rejects non-finite or unsafe dimensions (%s × %s)', (width, height) => {
    expect(() => validateDecodedImageDimensions(width, height)).toThrow(/finite safe integers/);
  });
});
