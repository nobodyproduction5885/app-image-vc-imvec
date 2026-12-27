import { PNG } from 'pngjs';

import type { Hash } from './types.js';
import { MAX_RENDER_OUTPUT_PIXELS, type EditSettings } from './imageVersioning.js';
import { encodePng } from './infrastructure/rendering/png.js';
import {
  applyImageEditsToRgbaFrame,
  renderedOutputDimensions,
  type RenderedRgbaFrame,
  type RgbaFrame,
} from './rgbaFrameEdits.js';

export interface ImageBlobResolver {
  get(hash: Hash): Promise<Uint8Array>;
}

export interface PngBitmapRendererOptions {
  maxPixels?: number;
  maxSourcePixels?: number;
  maxOutputPixels?: number;
  frameTransform?: (frame: RgbaFrame, edits: EditSettings) => RenderedRgbaFrame;
}

export interface ValidatePngSourceOptions {
  maxPixels?: number;
}

export interface ValidatedPngSource {
  width: number;
  height: number;
}

export interface DecodedPngSource extends ValidatedPngSource {
  rgba: Uint8Array;
}

const DEFAULT_MAX_SOURCE_PIXELS = 40_000_000;
const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_CHUNK_LENGTH = 13;
const PNG_IHDR_TOTAL_BYTES = 33;
const PNG_IHDR_TYPE_OFFSET = 12;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;

type DecodedPng = ReturnType<typeof PNG.sync.read>;

const validateMaxPixels = (maxPixels: number): number => {
  if (!Number.isSafeInteger(maxPixels) || maxPixels <= 0) {
    throw new Error('maxPixels must be a positive safe integer.');
  }
  return maxPixels;
};

const invalidPngSource = (cause?: unknown): Error =>
  new Error('The source blob is not a supported PNG image.', cause === undefined ? {} : { cause });

const validatePngDimensions = (
  width: number,
  height: number,
  maxPixels: number,
): ValidatedPngSource => {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw invalidPngSource();
  }

  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > maxPixels) {
    throw new Error(`PNG pixel count ${pixels} exceeds the configured limit ${maxPixels}.`);
  }

  return { width, height };
};

const preflightPngSource = (bytes: Uint8Array, maxPixels: number): ValidatedPngSource => {
  if (bytes.byteLength < PNG_IHDR_TOTAL_BYTES) {
    throw invalidPngSource();
  }
  for (let index = 0; index < PNG_SIGNATURE.byteLength; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) {
      throw invalidPngSource();
    }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(PNG_SIGNATURE.byteLength, false) !== PNG_IHDR_CHUNK_LENGTH) {
    throw invalidPngSource();
  }
  if (
    bytes[PNG_IHDR_TYPE_OFFSET] !== 0x49 ||
    bytes[PNG_IHDR_TYPE_OFFSET + 1] !== 0x48 ||
    bytes[PNG_IHDR_TYPE_OFFSET + 2] !== 0x44 ||
    bytes[PNG_IHDR_TYPE_OFFSET + 3] !== 0x52
  ) {
    throw invalidPngSource();
  }

  return validatePngDimensions(
    view.getUint32(PNG_WIDTH_OFFSET, false),
    view.getUint32(PNG_HEIGHT_OFFSET, false),
    maxPixels,
  );
};

const decodeValidatedPngSource = (
  bytes: Uint8Array,
  options: ValidatePngSourceOptions = {},
): DecodedPng => {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('PNG source bytes must be a Uint8Array.');
  }
  if (bytes.byteLength === 0) {
    throw new Error('PNG source bytes must not be empty.');
  }

  const maxPixels = validateMaxPixels(options.maxPixels ?? DEFAULT_MAX_SOURCE_PIXELS);
  const preflight = preflightPngSource(bytes, maxPixels);
  let decoded: DecodedPng;
  try {
    decoded = PNG.sync.read(Buffer.from(bytes));
  } catch (error) {
    throw invalidPngSource(error);
  }

  const decodedDimensions = validatePngDimensions(decoded.width, decoded.height, maxPixels);
  if (
    decodedDimensions.width !== preflight.width ||
    decodedDimensions.height !== preflight.height
  ) {
    throw invalidPngSource();
  }

  return decoded;
};

export const validatePngSourceBytes = (
  bytes: Uint8Array,
  options: ValidatePngSourceOptions = {},
): ValidatedPngSource => {
  const { width, height } = decodeValidatedPngSource(bytes, options);
  return { width, height };
};

export const decodePngSourceBytes = (
  bytes: Uint8Array,
  options: ValidatePngSourceOptions = {},
): DecodedPngSource => {
  const { width, height, data } = decodeValidatedPngSource(bytes, options);
  return { width, height, rgba: Uint8Array.from(data) };
};

export class PngBitmapRenderer {
  private readonly maxSourcePixels: number;
  private readonly maxOutputPixels: number;
  private readonly frameTransform: (frame: RgbaFrame, edits: EditSettings) => RenderedRgbaFrame;

  constructor(
    private readonly blobs: ImageBlobResolver,
    options: PngBitmapRendererOptions = {},
  ) {
    this.maxSourcePixels = validateMaxPixels(
      options.maxSourcePixels ?? options.maxPixels ?? DEFAULT_MAX_SOURCE_PIXELS,
    );
    this.maxOutputPixels = validateMaxPixels(
      options.maxOutputPixels ?? options.maxPixels ?? MAX_RENDER_OUTPUT_PIXELS,
    );
    this.frameTransform = options.frameTransform ?? applyImageEditsToRgbaFrame;
  }

  async render(sourceHash: Hash, edits: EditSettings): Promise<Uint8Array> {
    const sourceBytes = await this.blobs.get(sourceHash);
    const decoded = decodeValidatedPngSource(sourceBytes, {
      maxPixels: this.maxSourcePixels,
    });
    const planned = renderedOutputDimensions(decoded.width, decoded.height, edits);
    validatePngDimensions(planned.width, planned.height, this.maxOutputPixels);

    const rgba = new Uint8Array(
      decoded.data.buffer,
      decoded.data.byteOffset,
      decoded.data.byteLength,
    );
    const edited = this.frameTransform(
      { width: decoded.width, height: decoded.height, rgba },
      edits,
    );
    if (edited.width !== planned.width || edited.height !== planned.height) {
      throw new Error('The rendered PNG dimensions do not match the validated render plan.');
    }
    validatePngDimensions(edited.width, edited.height, this.maxOutputPixels);
    return encodePng({
      width: edited.width,
      height: edited.height,
      data: edited.rgba,
      textMetadata: `ImageVC source=${sourceHash}`,
    });
  }
}
