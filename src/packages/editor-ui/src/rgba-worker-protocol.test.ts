import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_EDITS } from './editor-model';
import { IMAGE_EDIT_SEMANTICS_VERSION, applyImageEditsToRgbaFrame } from './engine-rgba';
import {
  handleRgbaEditWorkerMessage,
  processRgbaEditWorkerRequest,
  type RgbaEditWorkerRequest,
  type RgbaEditWorkerResponse,
} from './rgba-worker-protocol';

const request = (
  rgba: ArrayBuffer = Uint8ClampedArray.from([10, 20, 30, 40]).buffer,
): RgbaEditWorkerRequest => ({
  type: 'process',
  requestId: 7,
  semanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
  width: 1,
  height: 1,
  sourceWidth: 1,
  sourceHeight: 1,
  edits: { ...DEFAULT_EDITS, invert: 100 },
  rgba,
});

describe('RGBA worker protocol', () => {
  it('processes the request into a defensive output buffer', () => {
    const source = request();
    const response = processRgbaEditWorkerRequest(source);

    expect(response.type).toBe('complete');
    if (response.type !== 'complete') throw new Error(response.message);
    expect(response.rgba).not.toBe(source.rgba);
    expect(response.semanticsVersion).toBe(IMAGE_EDIT_SEMANTICS_VERSION);
    expect(Array.from(new Uint8ClampedArray(response.rgba))).toEqual([245, 235, 225, 40]);
  });

  it('returns transformed dimensions and bytes for orientation edits', () => {
    const response = processRgbaEditWorkerRequest({
      ...request(
        Uint8ClampedArray.from([
          1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
        ]).buffer,
      ),
      width: 3,
      height: 2,
      sourceWidth: 3,
      sourceHeight: 2,
      edits: { ...DEFAULT_EDITS, rotationQuarterTurns: 1 },
    });

    expect(response.type).toBe('complete');
    if (response.type !== 'complete') throw new Error(response.message);
    expect([response.width, response.height]).toEqual([2, 3]);
    expect(Array.from(new Uint8Array(response.rgba).filter((_, index) => index % 4 === 0))).toEqual(
      [13, 1, 17, 5, 21, 9],
    );
  });

  it('matches the shared engine frame transform for all orientation combinations', () => {
    const source = Uint8ClampedArray.from([
      1, 11, 21, 31, 2, 12, 22, 32, 3, 13, 23, 33, 4, 14, 24, 34, 5, 15, 25, 35, 6, 16, 26, 36,
    ]);
    for (const rotationQuarterTurns of [0, 1, 2, 3] as const) {
      for (const flipHorizontal of [0, 1] as const) {
        for (const flipVertical of [0, 1] as const) {
          const edits = {
            ...DEFAULT_EDITS,
            rotationQuarterTurns,
            flipHorizontal,
            flipVertical,
          };
          const response = processRgbaEditWorkerRequest({
            ...request(Uint8ClampedArray.from(source).buffer),
            width: 3,
            height: 2,
            sourceWidth: 3,
            sourceHeight: 2,
            edits,
          });
          const expected = applyImageEditsToRgbaFrame({ width: 3, height: 2, rgba: source }, edits);
          expect(response.type).toBe('complete');
          if (response.type !== 'complete') throw new Error(response.message);
          expect([response.width, response.height]).toEqual([expected.width, expected.height]);
          expect(new Uint8Array(response.rgba)).toEqual(expected.rgba);
        }
      }
    }
  });

  it('maps original-source crop edges into the bounded preview frame', () => {
    const source = Uint8ClampedArray.from([
      1, 0, 0, 11, 2, 0, 0, 12, 3, 0, 0, 13, 4, 0, 0, 14, 5, 0, 0, 15, 6, 0, 0, 16,
    ]);
    const response = processRgbaEditWorkerRequest({
      ...request(source.buffer),
      width: 3,
      height: 2,
      sourceWidth: 6,
      sourceHeight: 4,
      edits: {
        ...DEFAULT_EDITS,
        cropEnabled: 1,
        cropX: 2,
        cropY: 0,
        cropWidth: 4,
        cropHeight: 2,
      },
    });

    expect(response.type).toBe('complete');
    if (response.type !== 'complete') throw new Error(response.message);
    expect([response.width, response.height]).toEqual([2, 1]);
    expect(Array.from(new Uint8Array(response.rgba))).toEqual([2, 0, 0, 12, 3, 0, 0, 13]);
  });

  it('distinguishes persisted exact resize from an approved projected target', () => {
    const source = Uint8ClampedArray.from([1, 0, 0, 11, 2, 0, 0, 12]);
    const response = processRgbaEditWorkerRequest({
      ...request(source.buffer),
      width: 2,
      height: 1,
      sourceWidth: 2,
      sourceHeight: 1,
      edits: {
        ...DEFAULT_EDITS,
        resizeEnabled: 1,
        resizeWidth: 4_000,
        resizeHeight: 2_000,
      },
      resizeTargetOverride: { width: 4, height: 2 },
    });
    expect(response.type).toBe('complete');
    if (response.type !== 'complete') throw new Error(response.message);
    expect([response.width, response.height, response.rgba.byteLength]).toEqual([4, 2, 32]);
  });

  it('propagates complete tone groups through crop, orientation, resize, and legacy color', () => {
    const pixel = (value: number, alpha: number): number[] => [value, value, value, alpha];
    const source = Uint8ClampedArray.from([
      ...pixel(10, 10),
      ...pixel(20, 20),
      ...pixel(30, 30),
      ...pixel(40, 40),
      ...pixel(75, 77),
      ...pixel(60, 60),
    ]);
    const before = Uint8ClampedArray.from(source);
    const edits = {
      ...DEFAULT_EDITS,
      cropEnabled: 1 as const,
      cropX: 1,
      cropY: 0,
      cropWidth: 2,
      cropHeight: 2,
      flipHorizontal: 1 as const,
      flipVertical: 1 as const,
      rotationQuarterTurns: 1 as const,
      resizeEnabled: 1 as const,
      resizeWidth: 1,
      resizeHeight: 1,
      levelsEnabled: 1 as const,
      inputBlack: 50,
      inputWhite: 100,
      outputBlack: 0,
      outputWhite: 200,
      channelGainsEnabled: 1 as const,
      redGain: 200,
      greenGain: 100,
      blueGain: 0,
      invert: 100,
    };

    const response = processRgbaEditWorkerRequest({
      ...request(source.buffer),
      width: 3,
      height: 2,
      sourceWidth: 3,
      sourceHeight: 2,
      edits,
    });

    expect(response.type).toBe('complete');
    if (response.type !== 'complete') throw new Error(response.message);
    expect(response.semanticsVersion).toBe('imagevc-rgba-v5');
    expect([response.width, response.height, response.rgba.byteLength]).toEqual([1, 1, 4]);
    expect(Array.from(new Uint8Array(response.rgba))).toEqual([55, 155, 255, 77]);
    expect(source).toEqual(before);
  });

  it('fails closed when either required tone group is partial or non-canonical', () => {
    const missingLevels = { ...DEFAULT_EDITS } as Record<string, unknown>;
    delete missingLevels.outputWhite;
    const nonCanonicalDisabledGains = {
      ...DEFAULT_EDITS,
      channelGainsEnabled: 0,
      redGain: 101,
    };

    for (const edits of [missingLevels, nonCanonicalDisabledGains]) {
      expect(processRgbaEditWorkerRequest({ ...request(), edits })).toMatchObject({
        type: 'error',
        requestId: 7,
        message: expect.stringMatching(/edit settings/i),
      });
    }
  });

  it('rejects a projected target when persisted resize is disabled', () => {
    expect(
      processRgbaEditWorkerRequest({
        ...request(),
        resizeTargetOverride: { width: 1, height: 1 },
      }),
    ).toMatchObject({ type: 'error', message: expect.stringMatching(/override.*enabled/i) });
  });

  it('rejects a crop outside the original source coordinate space', () => {
    const response = processRgbaEditWorkerRequest({
      ...request(),
      sourceWidth: 4,
      sourceHeight: 4,
      edits: {
        ...DEFAULT_EDITS,
        cropEnabled: 1,
        cropX: 3,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 1,
      },
    });
    expect(response).toMatchObject({
      type: 'error',
      message: expect.stringMatching(/crop|bounds/i),
    });
  });

  it('rejects a semantics-version mismatch', () => {
    const response = processRgbaEditWorkerRequest({
      ...request(),
      semanticsVersion: 'imagevc-rgba-future',
    });

    expect(response).toMatchObject({
      type: 'error',
      requestId: 7,
      message: expect.stringContaining(IMAGE_EDIT_SEMANTICS_VERSION),
    });
  });

  it('rejects an RGBA payload with the wrong length', () => {
    const response = processRgbaEditWorkerRequest(request(new ArrayBuffer(3)));

    expect(response).toMatchObject({
      type: 'error',
      requestId: 7,
      message: expect.stringContaining('expected 4 bytes'),
    });
  });

  it('rejects unsafe or unsupported decoded dimensions before processing', () => {
    const response = processRgbaEditWorkerRequest({
      ...request(),
      width: Number.MAX_SAFE_INTEGER,
    });

    expect(response).toMatchObject({
      type: 'error',
      requestId: 7,
      message: expect.stringContaining('width exceeds'),
    });
  });

  it('transfers the successful result buffer back to the caller', () => {
    const postResponse =
      vi.fn<(response: RgbaEditWorkerResponse, transfer: ArrayBuffer[]) => void>();
    handleRgbaEditWorkerMessage(request(), postResponse);

    expect(postResponse).toHaveBeenCalledTimes(1);
    const [response, transfer] = postResponse.mock.calls[0]!;
    expect(response.type).toBe('complete');
    if (response.type !== 'complete') throw new Error(response.message);
    expect(transfer).toEqual([response.rgba]);
  });

  it('processes RGBA bytes through typed-array APIs', () => {
    const response = processRgbaEditWorkerRequest(request());

    expect(response.type).toBe('complete');
  });
});
