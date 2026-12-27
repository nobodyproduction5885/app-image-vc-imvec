export const MAX_IMAGE_EDGE = 16_384;
export const MAX_IMAGE_PIXELS = 64 * 1024 * 1024;
export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;

export type SourceHash = `sha256:${string}`;
export type SourceMimeType = 'image/png' | 'image/jpeg' | 'image/svg+xml';

export interface DecodedSource {
  bytes: Uint8Array;
  mimeType: SourceMimeType;
}

export interface DecodedImageDimensions {
  width: number;
  height: number;
}

const STRICT_SOURCE_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;
const BASE64_IMAGE_PATTERN = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]*={0,2})$/;
const DEMO_SVG_PREFIX = 'data:image/svg+xml;charset=utf-8,';
const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Uint8Array.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const JPEG_SIGNATURE = Uint8Array.from([0xff, 0xd8, 0xff]);
const JPEG_END = Uint8Array.from([0xff, 0xd9]);
const IHDR_NAME = Uint8Array.from([0x49, 0x48, 0x44, 0x52]);

const bytesMatch = (bytes: Uint8Array, offset: number, expected: Uint8Array): boolean =>
  offset >= 0 &&
  offset + expected.byteLength <= bytes.byteLength &&
  expected.every((byte, index) => bytes[offset + index] === byte);

const decodeBase64 = (payload: string): Uint8Array => {
  if (payload.length % 4 !== 0) {
    throw new Error('The embedded image uses invalid base64 encoding.');
  }

  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  const decodedLength = (payload.length / 4) * 3 - padding;
  if (
    !Number.isSafeInteger(decodedLength) ||
    decodedLength <= 0 ||
    decodedLength > MAX_SOURCE_BYTES
  ) {
    throw new Error('The embedded image must decode to between 1 byte and 32 MiB.');
  }

  let binary: string;
  try {
    binary = atob(payload);
  } catch (error) {
    throw new Error('The embedded image uses invalid base64 encoding.', { cause: error });
  }
  if (binary.length !== decodedLength) {
    throw new Error('The embedded image base64 length is inconsistent.');
  }

  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const validatePngBytes = (bytes: Uint8Array): void => {
  if (
    bytes.byteLength < PNG_SIGNATURE.byteLength + PNG_IEND.byteLength ||
    !bytesMatch(bytes, 0, PNG_SIGNATURE) ||
    !bytesMatch(bytes, bytes.byteLength - PNG_IEND.byteLength, PNG_IEND)
  ) {
    throw new Error('The embedded PNG is truncated or has invalid boundary markers.');
  }
};

const validateJpegBytes = (bytes: Uint8Array): void => {
  if (
    bytes.byteLength < JPEG_SIGNATURE.byteLength + JPEG_END.byteLength ||
    !bytesMatch(bytes, 0, JPEG_SIGNATURE) ||
    !bytesMatch(bytes, bytes.byteLength - JPEG_END.byteLength, JPEG_END)
  ) {
    throw new Error('The embedded JPEG is truncated or has invalid boundary markers.');
  }
};

const validateDemoSvg = (decoded: string, bytes: Uint8Array): void => {
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_SOURCE_BYTES) {
    throw new Error('The embedded demo SVG must decode to between 1 byte and 32 MiB.');
  }

  const normalized = decoded.toLowerCase();
  if (!/<svg(?:[\s/>])/.test(normalized)) {
    throw new Error('The embedded demo source is not an SVG document.');
  }
  if (
    /<script(?:[\s/>])/.test(normalized) ||
    /<foreignobject(?:[\s/>])/.test(normalized) ||
    /\son[a-z]+\s*=/.test(normalized) ||
    /(?:javascript|vbscript):/.test(normalized) ||
    /(?:href|xlink:href)\s*=\s*["']?https?:/.test(normalized)
  ) {
    throw new Error('The embedded demo SVG contains active or external content.');
  }
};

export const isSourceHash = (value: unknown): value is SourceHash =>
  typeof value === 'string' && STRICT_SOURCE_HASH_PATTERN.test(value);

export const assertSourceHash = (value: unknown): SourceHash => {
  if (!isSourceHash(value)) {
    throw new Error(
      'The project sourceHash must use the strict sha256:<64 lowercase hexadecimal characters> format.',
    );
  }
  return value;
};

export const decodeSourceDataUrl = (value: unknown): DecodedSource => {
  if (typeof value !== 'string') {
    throw new Error('The embedded source data URL is missing.');
  }

  if (value.startsWith(DEMO_SVG_PREFIX)) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(value.slice(DEMO_SVG_PREFIX.length));
    } catch (error) {
      throw new Error('The embedded demo SVG uses invalid percent encoding.', { cause: error });
    }
    const bytes = new TextEncoder().encode(decoded);
    validateDemoSvg(decoded, bytes);
    return { bytes, mimeType: 'image/svg+xml' };
  }

  const match = BASE64_IMAGE_PATTERN.exec(value);
  if (!match) {
    throw new Error('The embedded source must be a PNG, JPEG, or safe demo SVG data URL.');
  }

  const bytes = decodeBase64(match[2] ?? '');
  if (match[1] === 'png') {
    validatePngBytes(bytes);
    return { bytes, mimeType: 'image/png' };
  }

  validateJpegBytes(bytes);
  return { bytes, mimeType: 'image/jpeg' };
};

export const hashSourceBytes = async (bytes: Uint8Array): Promise<SourceHash> => {
  const input = Uint8Array.from(bytes);
  const digest = await crypto.subtle.digest('SHA-256', input);
  const hexadecimal = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  return `sha256:${hexadecimal}`;
};

export const hashSourceDataUrl = async (sourceDataUrl: string): Promise<SourceHash> =>
  hashSourceBytes(decodeSourceDataUrl(sourceDataUrl).bytes);

export const verifySourceHash = async (
  bytes: Uint8Array,
  expectedHash: unknown,
): Promise<SourceHash> => {
  const sourceHash = assertSourceHash(expectedHash);
  const actualHash = await hashSourceBytes(bytes);
  if (actualHash !== sourceHash) {
    throw new Error(
      'The embedded source hash does not match its decoded bytes; the project may be corrupted or tampered with.',
    );
  }
  return sourceHash;
};

export const validateDecodedImageDimensions = (
  width: number,
  height: number,
): DecodedImageDimensions => {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height)
  ) {
    throw new Error('Decoded image dimensions must be finite safe integers.');
  }
  if (width <= 0 || height <= 0) {
    throw new Error('Decoded image width and height must both be greater than zero.');
  }
  if (width > MAX_IMAGE_EDGE) {
    throw new Error(
      `Decoded image width exceeds the supported ${MAX_IMAGE_EDGE.toLocaleString('en-US')}-pixel edge limit.`,
    );
  }
  if (height > MAX_IMAGE_EDGE) {
    throw new Error(
      `Decoded image height exceeds the supported ${MAX_IMAGE_EDGE.toLocaleString('en-US')}-pixel edge limit.`,
    );
  }

  const pixels = width * height;
  if (!Number.isSafeInteger(pixels)) {
    throw new Error('Decoded image pixel count exceeds the safe integer range.');
  }
  if (pixels > MAX_IMAGE_PIXELS) {
    throw new Error(
      `Decoded image pixel count exceeds the supported ${MAX_IMAGE_PIXELS.toLocaleString('en-US')}-pixel limit.`,
    );
  }
  return { width, height };
};

export const preflightSourceDimensions = (source: DecodedSource): DecodedImageDimensions | null => {
  if (
    source.mimeType !== 'image/png' ||
    source.bytes.byteLength < 24 ||
    !bytesMatch(source.bytes, 12, IHDR_NAME)
  ) {
    return null;
  }

  const view = new DataView(source.bytes.buffer, source.bytes.byteOffset, source.bytes.byteLength);
  return validateDecodedImageDimensions(view.getUint32(16), view.getUint32(20));
};
