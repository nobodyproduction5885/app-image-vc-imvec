import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_PREVIEW_EDGE,
  boundedPreviewDimensions,
  drawImagePreview,
  prepareImagePreviewSource,
  renderEditedPng,
  renderEditedPreviewRgba,
  renderPreparedImagePreviewRgba,
} from './image-canvas';
import { DEFAULT_EDITS } from './editor-model';
import { MAX_REVISION_COMPARE_EDGE } from './revision-compare-workflow';
import { isAbortError, type RgbaEditWorkerLike } from './rgba-worker-client';
import { processRgbaEditWorkerRequest } from './rgba-worker-protocol';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('boundedPreviewDimensions', () => {
  it('preserves aspect ratio within the comparison edge', () => {
    expect(boundedPreviewDimensions(4000, 2000, MAX_REVISION_COMPARE_EDGE)).toEqual({
      width: 1024,
      height: 512,
    });
    expect(boundedPreviewDimensions(2000, 4000, MAX_REVISION_COMPARE_EDGE)).toEqual({
      width: 512,
      height: 1024,
    });
  });

  it('does not upscale and retains the editor preview maximum', () => {
    expect(boundedPreviewDimensions(640, 480, MAX_REVISION_COMPARE_EDGE)).toEqual({
      width: 640,
      height: 480,
    });
    expect(MAX_PREVIEW_EDGE).toBe(4096);
    expect(MAX_REVISION_COMPARE_EDGE).toBe(1024);
  });

  it('rejects invalid or unsafe bounds', () => {
    expect(() => boundedPreviewDimensions(10, 10, 0)).toThrow(/positive safe integer/);
    expect(() => boundedPreviewDimensions(10, 10, MAX_PREVIEW_EDGE + 1)).toThrow(/no larger/);
    expect(() => boundedPreviewDimensions(0, 10, 10)).toThrow();
  });
});

describe('prepared preview source reuse', () => {
  it('decodes one source image and reuses it across preview renders', async () => {
    let imageConstructions = 0;
    let workerTerminations = 0;

    class FakeImage {
      naturalWidth = 2;
      naturalHeight = 2;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private value = '';

      constructor() {
        imageConstructions += 1;
      }

      get src(): string {
        return this.value;
      }

      set src(value: string) {
        this.value = value;
        if (value.length > 0) queueMicrotask(() => this.onload?.());
      }
    }

    class FakeCanvas {
      width = 0;
      height = 0;
      readonly context = {
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({
          data: Uint8ClampedArray.from([
            10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255,
          ]),
        })),
        putImageData: vi.fn(),
      };

      getContext(): typeof this.context {
        return this.context;
      }
    }

    class FakeWorker implements RgbaEditWorkerLike {
      readonly listeners = {
        message: new Set<(event: Event) => void>(),
        error: new Set<(event: Event) => void>(),
      };

      addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].add(listener);
      }

      removeEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].delete(listener);
      }

      postMessage(message: unknown, transfer: ArrayBuffer[]): void {
        const cloned = structuredClone(message, { transfer });
        queueMicrotask(() => {
          const event = new Event('message');
          Object.defineProperty(event, 'data', {
            value: processRgbaEditWorkerRequest(cloned),
          });
          for (const listener of this.listeners.message) listener(event);
        });
      }

      terminate(): void {
        workerTerminations += 1;
      }
    }

    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('document', {
      createElement: (tagName: string) => {
        if (tagName !== 'canvas') throw new Error(`Unexpected element ${tagName}.`);
        return new FakeCanvas();
      },
    });

    const source = await prepareImagePreviewSource('data:image/png;base64,fixture', 2);
    const first = await renderPreparedImagePreviewRgba(source, DEFAULT_EDITS);
    const second = await renderPreparedImagePreviewRgba(source, {
      ...DEFAULT_EDITS,
      brightness: 120,
    });

    expect(imageConstructions).toBe(1);
    expect(source).not.toHaveProperty('image');
    expect(source.rgba.byteLength).toBe(16);
    expect(first).toMatchObject({ width: 2, height: 2 });
    expect(second).toMatchObject({ width: 2, height: 2 });
    expect(first.rgba).not.toEqual(second.rgba);
    expect(source.rgba.byteLength).toBe(16);
    expect(workerTerminations).toBe(2);
  });

  it('keeps prepared and one-shot preview pixels identical for the same edit recipe', async () => {
    class FakeImage {
      naturalWidth = 2;
      naturalHeight = 2;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private value = '';

      get src(): string {
        return this.value;
      }

      set src(value: string) {
        this.value = value;
        if (value.length > 0) queueMicrotask(() => this.onload?.());
      }
    }

    class FakeCanvas {
      width = 0;
      height = 0;
      readonly context = {
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({
          data: Uint8ClampedArray.from([
            10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255,
          ]),
        })),
        putImageData: vi.fn(),
      };

      getContext(): typeof this.context {
        return this.context;
      }
    }

    class FakeWorker implements RgbaEditWorkerLike {
      readonly listeners = {
        message: new Set<(event: Event) => void>(),
        error: new Set<(event: Event) => void>(),
      };

      addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].add(listener);
      }

      removeEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].delete(listener);
      }

      postMessage(message: unknown, transfer: ArrayBuffer[]): void {
        const cloned = structuredClone(message, { transfer });
        queueMicrotask(() => {
          const event = new Event('message');
          Object.defineProperty(event, 'data', {
            value: processRgbaEditWorkerRequest(cloned),
          });
          for (const listener of this.listeners.message) listener(event);
        });
      }

      terminate(): void {}
    }

    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('document', {
      createElement: (tagName: string) => {
        if (tagName !== 'canvas') throw new Error(`Unexpected element ${tagName}.`);
        return new FakeCanvas();
      },
    });

    const edits = { ...DEFAULT_EDITS, brightness: 125, hue: 30 };
    const sourceDataUrl = 'data:image/png;base64,fixture';
    const prepared = await prepareImagePreviewSource(sourceDataUrl, 2);

    const preparedResult = await renderPreparedImagePreviewRgba(prepared, edits);
    const oneShotResult = await renderEditedPreviewRgba(sourceDataUrl, edits, { maxEdge: 2 });

    expect(prepared).not.toHaveProperty('image');
    expect(prepared.rgba.byteLength).toBe(16);
    expect(oneShotResult.width).toBe(preparedResult.width);
    expect(oneShotResult.height).toBe(preparedResult.height);
    expect(oneShotResult.rgba).toEqual(preparedResult.rgba);
    expect(prepared.rgba.byteLength).toBe(16);
  });

  it('aborts source preparation without starting preview work', async () => {
    const controller = new AbortController();

    class PendingImage {
      naturalWidth = 2;
      naturalHeight = 2;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private value = '';

      get src(): string {
        return this.value;
      }

      set src(value: string) {
        this.value = value;
      }
    }

    vi.stubGlobal('Image', PendingImage);

    const pending = prepareImagePreviewSource(
      'data:image/png;base64,pending',
      2,
      controller.signal,
    );
    controller.abort();

    await expect(pending).rejects.toSatisfy(isAbortError);
  });

  it('rejects a malformed retained RGBA source before worker dispatch', async () => {
    const malformed = {
      info: {
        originalWidth: 2,
        originalHeight: 2,
        workingWidth: 2,
        workingHeight: 2,
      },
      maxEdge: 2,
      rgba: new Uint8ClampedArray(4),
    };

    await expect(renderPreparedImagePreviewRgba(malformed, DEFAULT_EDITS)).rejects.toThrow(
      /RGBA length/i,
    );
  });
});

describe('bounded preview cancellation', () => {
  it('rejects a stale running preview before it can paint the target canvas', async () => {
    const controller = new AbortController();
    let markWorkerStarted!: () => void;
    const workerStarted = new Promise<void>((resolve) => {
      markWorkerStarted = resolve;
    });
    let workerTerminations = 0;

    class FakeWorker implements RgbaEditWorkerLike {
      readonly listeners = {
        message: new Set<(event: Event) => void>(),
        error: new Set<(event: Event) => void>(),
      };

      addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].add(listener);
      }

      removeEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].delete(listener);
      }

      postMessage(): void {
        markWorkerStarted();
      }

      terminate(): void {
        workerTerminations += 1;
      }
    }

    class FakeImage {
      naturalWidth = 1;
      naturalHeight = 1;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private value = '';

      get src(): string {
        return this.value;
      }

      set src(value: string) {
        this.value = value;
        if (value.length > 0) queueMicrotask(() => this.onload?.());
      }
    }

    class FakeCanvas {
      width = 0;
      height = 0;
      readonly context = {
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: Uint8ClampedArray.from([10, 20, 30, 40]) })),
        putImageData: vi.fn(),
      };

      getContext(): typeof this.context {
        return this.context;
      }
    }

    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('document', {
      createElement: (tagName: string) => {
        if (tagName !== 'canvas') throw new Error(`Unexpected element ${tagName}.`);
        return new FakeCanvas();
      },
    });

    const target = new FakeCanvas();
    const preview = drawImagePreview(
      target as unknown as HTMLCanvasElement,
      'data:image/png;base64,fixture',
      DEFAULT_EDITS,
      false,
      { signal: controller.signal, maxEdge: 256 },
    );

    await workerStarted;
    controller.abort();

    await expect(preview).rejects.toSatisfy(isAbortError);
    expect(target.context.putImageData).not.toHaveBeenCalled();
    expect(workerTerminations).toBe(1);
  });
});

describe('full-size local PNG rendering', () => {
  it('rejects cancellation during asynchronous PNG encoding and ignores the late blob', async () => {
    const controller = new AbortController();
    const encoding: { callback: ((blob: Blob | null) => void) | null } = { callback: null };
    let workerTerminations = 0;

    class FakeWorker implements RgbaEditWorkerLike {
      readonly listeners = {
        message: new Set<(event: Event) => void>(),
        error: new Set<(event: Event) => void>(),
      };

      addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].add(listener);
      }

      removeEventListener(type: 'message' | 'error', listener: (event: Event) => void): void {
        this.listeners[type].delete(listener);
      }

      postMessage(message: unknown, transfer: ArrayBuffer[]): void {
        const cloned = structuredClone(message, { transfer });
        queueMicrotask(() => {
          const event = new Event('message');
          Object.defineProperty(event, 'data', {
            value: processRgbaEditWorkerRequest(cloned),
          });
          for (const listener of this.listeners.message) listener(event);
        });
      }

      terminate(): void {
        workerTerminations += 1;
      }
    }

    class FakeImage {
      naturalWidth = 1;
      naturalHeight = 1;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private value = '';

      get src(): string {
        return this.value;
      }

      set src(value: string) {
        this.value = value;
        if (value.length > 0) queueMicrotask(() => this.onload?.());
      }
    }

    class FakeCanvas {
      width = 0;
      height = 0;
      readonly context = {
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: Uint8ClampedArray.from([10, 20, 30, 40]) })),
        putImageData: vi.fn(),
      };

      getContext(): typeof this.context {
        return this.context;
      }

      toBlob(callback: (blob: Blob | null) => void): void {
        encoding.callback = callback;
        controller.abort();
      }
    }

    class FakeImageData {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    }

    vi.stubGlobal('Image', FakeImage);
    vi.stubGlobal('ImageData', FakeImageData);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('document', {
      createElement: (tagName: string) => {
        if (tagName !== 'canvas') throw new Error(`Unexpected element ${tagName}.`);
        return new FakeCanvas();
      },
    });

    const rendered = renderEditedPng('data:image/png;base64,fixture', DEFAULT_EDITS, {
      signal: controller.signal,
    });

    await expect(rendered).rejects.toSatisfy(isAbortError);
    expect(encoding.callback).not.toBeNull();
    encoding.callback?.(new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' }));
    expect(workerTerminations).toBe(1);
  });
});
