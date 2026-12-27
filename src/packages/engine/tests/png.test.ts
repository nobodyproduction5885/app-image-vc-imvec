import { Buffer } from 'node:buffer';
import { inflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { encodePng } from '../src';

describe('encodePng', () => {
  it('encodes RGBA data into a PNG with optional metadata', () => {
    const data = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255;
      data[i + 3] = 255;
    }

    const png = encodePng({ width: 4, height: 4, data, textMetadata: 'hello world' });
    expect(png.subarray(0, 8)).toEqual(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));

    // sanity check inflate length
    let offset = 8;
    const idat: Buffer[] = [];
    let textFound = false;
    while (offset < png.length) {
      const length = Buffer.from(png.buffer, png.byteOffset + offset, 4).readUInt32BE(0);
      const type = Buffer.from(png.buffer, png.byteOffset + offset + 4, 4).toString('ascii');
      if (type === 'IDAT') {
        const chunk = Buffer.from(png.buffer, png.byteOffset + offset + 8, length);
        idat.push(chunk);
      } else if (type === 'tEXt') {
        textFound = true;
      }
      offset += 12 + length;
    }
    expect(textFound).toBe(true);
    const inflated = inflateSync(Buffer.concat(idat));
    expect(inflated.length).toBe((4 * 4 + 1) * 4);
  });

  it('validates options', () => {
    expect(() => encodePng({ width: 0, height: 1, data: new Uint8Array() })).toThrow(/width/);
    expect(() => encodePng({ width: 1, height: 1, data: new Uint8Array(3) })).toThrow(/mismatch/);
  });
});
