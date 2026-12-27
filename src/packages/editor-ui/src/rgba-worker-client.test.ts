import { describe, expect, it } from 'vitest';

import { DEFAULT_EDITS } from './editor-model';
import { IMAGE_EDIT_SEMANTICS_VERSION } from './engine-rgba';
import {
  createRgbaEditWorkerRequest,
  isAbortError,
  processRgbaEditsInWorker,
  type RgbaEditWorkerLike,
} from './rgba-worker-client';
import { processRgbaEditWorkerRequest, type RgbaEditWorkerRequest } from './rgba-worker-protocol';

class FakeWorker implements RgbaEditWorkerLike {
  readonly listeners = {
    message: new Set<(event: Event) => void>(),
    error: new Set<(event: Event) => void>(),
  };
  readonly posts: Array<{ message: unknown; transfer: ArrayBuffer[] }> = [];
  terminated = 0;
  onPost?: (message: unknown) => void;

  addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
    this.listeners[type].add(listener);
  }

  removeEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
    this.listeners[type].delete(listener);
  }

  postMessage(message: unknown, transfer: ArrayBuffer[]): void {
    this.posts.push({ message, transfer });
    const cloned = structuredClone(message, { transfer });
    this.onPost?.(cloned);
  }

  terminate(): void {
    this.terminated += 1;
  }

  emitMessage(data: unknown): void {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: data });
    for (const listener of this.listeners.message) listener(event);
  }

  emitError(message = ''): void {
    const event = new Event('error');
    Object.defineProperty(event, 'message', { value: message });
    for (const listener of this.listeners.error) listener(event);
  }
}

const pixels = () => Uint8ClampedArray.from([10, 20, 30, 40]);

describe('RGBA worker client', () => {
  it('constructs a versioned request without detaching before postMessage', () => {
    const rgba = pixels();
    const request = createRgbaEditWorkerRequest(3, 1, 1, DEFAULT_EDITS, rgba);

    expect(request).toMatchObject({
      type: 'process',
      requestId: 3,
      semanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      width: 1,
      height: 1,
      edits: DEFAULT_EDITS,
    });
    expect(request.rgba).toBe(rgba.buffer);
    expect(rgba.byteLength).toBe(4);
  });

  it('transfers the input buffer and resolves a matching successful response', async () => {
    const worker = new FakeWorker();
    worker.onPost = (message) => {
      queueMicrotask(() => worker.emitMessage(processRgbaEditWorkerRequest(message)));
    };
    const rgba = pixels();

    const resultPromise = processRgbaEditsInWorker({
      rgba,
      width: 1,
      height: 1,
      edits: { ...DEFAULT_EDITS, invert: 100 },
      workerFactory: () => worker,
    });

    expect(rgba.byteLength).toBe(0);
    expect(worker.posts[0]?.transfer).toHaveLength(1);
    const result = await resultPromise;
    expect(result.width).toBe(1);
    expect(result.height).toBe(1);
    expect(Array.from(result.rgba)).toEqual([245, 235, 225, 40]);
    expect(worker.terminated).toBe(1);
    expect(worker.listeners.message.size).toBe(0);
    expect(worker.listeners.error.size).toBe(0);
  });

  it('ignores a stale request ID and waits for the matching response', async () => {
    const worker = new FakeWorker();
    worker.onPost = (message) => {
      const requestMessage = message as RgbaEditWorkerRequest;
      queueMicrotask(() => {
        worker.emitMessage({
          ...processRgbaEditWorkerRequest(requestMessage),
          requestId: requestMessage.requestId + 1,
        });
        worker.emitMessage(processRgbaEditWorkerRequest(requestMessage));
      });
    };

    const result = await processRgbaEditsInWorker({
      rgba: pixels(),
      width: 1,
      height: 1,
      edits: DEFAULT_EDITS,
      workerFactory: () => worker,
    });

    expect(result).toEqual({
      width: 1,
      height: 1,
      rgba: Uint8ClampedArray.from([10, 20, 30, 40]),
    });
  });

  it('round-trips complete levels and channel-gain tuples under semantics v5', async () => {
    const worker = new FakeWorker();
    worker.onPost = (message) => {
      queueMicrotask(() => worker.emitMessage(processRgbaEditWorkerRequest(message)));
    };
    const edits = {
      ...DEFAULT_EDITS,
      levelsEnabled: 1 as const,
      inputBlack: 10,
      inputWhite: 20,
      outputBlack: 0,
      outputWhite: 255,
      channelGainsEnabled: 1 as const,
      redGain: 200,
      greenGain: 100,
      blueGain: 0,
    };

    const result = await processRgbaEditsInWorker({
      rgba: Uint8ClampedArray.from([9, 15, 21, 77]),
      width: 1,
      height: 1,
      edits,
      workerFactory: () => worker,
    });
    const posted = worker.posts[0]?.message as RgbaEditWorkerRequest;

    expect(posted.semanticsVersion).toBe('imagevc-rgba-v5');
    expect(posted.edits).toMatchObject({
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 20,
      outputBlack: 0,
      outputWhite: 255,
      channelGainsEnabled: 1,
      redGain: 200,
      greenGain: 100,
      blueGain: 0,
    });
    expect(result).toEqual({
      width: 1,
      height: 1,
      rgba: Uint8ClampedArray.from([0, 128, 0, 77]),
    });
  });

  it('rejects an incompatible semantics response and cleans up', async () => {
    const worker = new FakeWorker();
    worker.onPost = (message) => {
      const requestMessage = message as RgbaEditWorkerRequest;
      queueMicrotask(() =>
        worker.emitMessage({
          type: 'complete',
          requestId: requestMessage.requestId,
          semanticsVersion: 'imagevc-rgba-future',
          width: 1,
          height: 1,
          rgba: requestMessage.rgba,
        }),
      );
    };

    await expect(
      processRgbaEditsInWorker({
        rgba: pixels(),
        width: 1,
        height: 1,
        edits: DEFAULT_EDITS,
        workerFactory: () => worker,
      }),
    ).rejects.toThrow(/incompatible response/);
    expect(worker.terminated).toBe(1);
  });

  it('rejects a worker error response', async () => {
    const worker = new FakeWorker();
    worker.onPost = (message) => {
      const requestMessage = message as RgbaEditWorkerRequest;
      queueMicrotask(() =>
        worker.emitMessage({
          type: 'error',
          requestId: requestMessage.requestId,
          message: 'Worker processing failed.',
        }),
      );
    };

    await expect(
      processRgbaEditsInWorker({
        rgba: pixels(),
        width: 1,
        height: 1,
        edits: DEFAULT_EDITS,
        workerFactory: () => worker,
      }),
    ).rejects.toThrow('Worker processing failed.');
  });

  it('rejects a runtime worker error event', async () => {
    const worker = new FakeWorker();
    worker.onPost = () => queueMicrotask(() => worker.emitError('Worker crashed.'));

    await expect(
      processRgbaEditsInWorker({
        rgba: pixels(),
        width: 1,
        height: 1,
        edits: DEFAULT_EDITS,
        workerFactory: () => worker,
      }),
    ).rejects.toThrow('Worker crashed.');
  });

  it('terminates and rejects with AbortError when cancelled', async () => {
    const worker = new FakeWorker();
    const controller = new AbortController();
    const result = processRgbaEditsInWorker({
      rgba: pixels(),
      width: 1,
      height: 1,
      edits: DEFAULT_EDITS,
      signal: controller.signal,
      workerFactory: () => worker,
    });

    controller.abort();

    await expect(result).rejects.toSatisfy(isAbortError);
    expect(worker.terminated).toBe(1);
    expect(worker.listeners.message.size).toBe(0);
    expect(worker.listeners.error.size).toBe(0);
  });

  it('does not publish a late matching response after cancellation', async () => {
    const worker = new FakeWorker();
    const controller = new AbortController();
    let capturedRequest: RgbaEditWorkerRequest | null = null;
    worker.onPost = (message) => {
      capturedRequest = message as RgbaEditWorkerRequest;
    };
    const result = processRgbaEditsInWorker({
      rgba: pixels(),
      width: 1,
      height: 1,
      edits: { ...DEFAULT_EDITS, invert: 100 },
      signal: controller.signal,
      workerFactory: () => worker,
    });

    controller.abort();
    await expect(result).rejects.toSatisfy(isAbortError);
    if (capturedRequest === null) throw new Error('Expected a transferred worker request.');
    worker.emitMessage(processRgbaEditWorkerRequest(capturedRequest));

    expect(worker.terminated).toBe(1);
    expect(worker.listeners.message.size).toBe(0);
    expect(worker.listeners.error.size).toBe(0);
  });

  it('does not create a worker when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    let created = 0;

    await expect(
      processRgbaEditsInWorker({
        rgba: pixels(),
        width: 1,
        height: 1,
        edits: DEFAULT_EDITS,
        signal: controller.signal,
        workerFactory: () => {
          created += 1;
          return new FakeWorker();
        },
      }),
    ).rejects.toSatisfy(isAbortError);
    expect(created).toBe(0);
  });
});
