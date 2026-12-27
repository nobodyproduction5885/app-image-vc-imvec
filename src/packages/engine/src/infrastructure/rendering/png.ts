import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const textEncoder = new TextEncoder();

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
};

const writeChunk = (type: string, data: Uint8Array): Uint8Array => {
  if (type.length !== 4) throw new Error(`PNG chunk type must be 4 characters, got ${type}`);
  const chunk = new Uint8Array(8 + data.length + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(textEncoder.encode(type), 4);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc);
  return chunk;
};

const writeIHDR = (width: number, height: number): Uint8Array => {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = 8; // bit depth
  data[9] = 6; // color type RGBA
  data[10] = 0; // compression method
  data[11] = 0; // filter method
  data[12] = 0; // no interlace
  return writeChunk('IHDR', data);
};

const writeIDAT = (rgba: Uint8Array, width: number, height: number): Uint8Array => {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * stride, y * stride + stride), rowStart + 1);
  }
  const compressed = deflateSync(raw, { level: 1 });
  return writeChunk(
    'IDAT',
    new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength),
  );
};

const writeText = (keyword: string, text: string): Uint8Array => {
  const keywordBytes = textEncoder.encode(keyword);
  if (keywordBytes.length === 0 || keywordBytes.length > 79) {
    throw new Error('PNG text keyword must be 1-79 bytes');
  }
  const textBytes = textEncoder.encode(text);
  const payload = new Uint8Array(keywordBytes.length + 1 + textBytes.length);
  payload.set(keywordBytes, 0);
  payload[keywordBytes.length] = 0;
  payload.set(textBytes, keywordBytes.length + 1);
  return writeChunk('tEXt', payload);
};

const IEND = writeChunk('IEND', new Uint8Array());

/** Configuration for the lightweight PNG encoder. */
export interface EncodePngOptions {
  width: number;
  height: number;
  data: Uint8Array; // RGBA8, row-major
  textMetadata?: string;
}

/**
 * Encode an RGBA8 buffer into a fully self-contained PNG.
 *
 * The encoder is intentionally simple—no interlacing or advanced filtering—so
 * deterministic builds are easy to reason about during testing.
 */
export const encodePng = ({ width, height, data, textMetadata }: EncodePngOptions): Uint8Array => {
  if (!Number.isInteger(width) || width <= 0) {
    throw new Error(`PNG width must be a positive integer, received ${width}`);
  }
  if (!Number.isInteger(height) || height <= 0) {
    throw new Error(`PNG height must be a positive integer, received ${height}`);
  }
  const expectedLength = width * height * 4;
  if (data.length !== expectedLength) {
    throw new Error(
      `PNG data length mismatch: expected ${expectedLength}, received ${data.length}`,
    );
  }

  const ihdr = writeIHDR(width, height);
  const idat = writeIDAT(data, width, height);
  const chunks = textMetadata ? [writeText('Comment', textMetadata)] : [];
  const payload = concat(PNG_SIGNATURE, ihdr, ...chunks, idat, IEND);
  return payload;
};
