import type { EditSettings } from './editor-model';
import {
  IMAGE_EDIT_SEMANTICS_VERSION,
  renderedFrameOutputDimensions,
  type ResizeDimensions,
} from './engine-rgba';
import {
  expectedRgbaByteLength,
  type RgbaEditWorkerRequest,
  type RgbaEditWorkerResponse,
} from './rgba-worker-protocol';

export interface RgbaEditWorkerLike {
  addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void;
  removeEventListener(type: 'message' | 'error', listener: (event: Event) => void): void;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  terminate(): void;
}

export type RgbaEditWorkerFactory = () => RgbaEditWorkerLike;

export interface ProcessRgbaEditsOptions {
  rgba: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  sourceWidth?: number;
  sourceHeight?: number;
  edits: EditSettings;
  signal?: AbortSignal;
  resizeTargetOverride?: ResizeDimensions;
  workerFactory?: RgbaEditWorkerFactory;
}

export interface ProcessedRgbaFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
}

let nextRequestId = 1;

const defaultWorkerFactory: RgbaEditWorkerFactory = () =>
  new Worker(new URL('./rgba-edit.worker.ts', import.meta.url), {
    type: 'module',
    name: `imagevc-${IMAGE_EDIT_SEMANTICS_VERSION}`,
  });

const abortError = (): Error => {
  const error = new Error('The image processing operation was cancelled.');
  error.name = 'AbortError';
  return error;
};

export const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError';

const transferableBuffer = (rgba: Uint8Array | Uint8ClampedArray): ArrayBuffer => {
  if (
    !(rgba.buffer instanceof ArrayBuffer) ||
    rgba.byteOffset !== 0 ||
    rgba.byteLength !== rgba.buffer.byteLength
  ) {
    throw new Error('The RGBA worker requires a complete transferable ArrayBuffer view.');
  }
  return rgba.buffer;
};

export const createRgbaEditWorkerRequest = (
  requestId: number,
  width: number,
  height: number,
  edits: EditSettings,
  rgba: Uint8Array | Uint8ClampedArray,
  coordinateSpace: { sourceWidth: number; sourceHeight: number } = {
    sourceWidth: width,
    sourceHeight: height,
  },
  resizeTargetOverride?: ResizeDimensions,
): RgbaEditWorkerRequest => {
  const expectedLength = expectedRgbaByteLength(width, height);
  if (rgba.byteLength !== expectedLength) {
    throw new Error(`Expected ${expectedLength} RGBA bytes but received ${rgba.byteLength}.`);
  }
  return {
    type: 'process',
    requestId,
    semanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceWidth: coordinateSpace.sourceWidth,
    sourceHeight: coordinateSpace.sourceHeight,
    width,
    height,
    edits,
    ...(resizeTargetOverride ? { resizeTargetOverride: { ...resizeTargetOverride } } : {}),
    rgba: transferableBuffer(rgba),
  };
};

export const processRgbaEditsInWorker = ({
  rgba,
  width,
  height,
  sourceWidth = width,
  sourceHeight = height,
  edits,
  signal,
  resizeTargetOverride,
  workerFactory = defaultWorkerFactory,
}: ProcessRgbaEditsOptions): Promise<ProcessedRgbaFrame> => {
  if (signal?.aborted) return Promise.reject(abortError());

  const requestId = nextRequestId;
  nextRequestId += 1;
  const request = createRgbaEditWorkerRequest(
    requestId,
    width,
    height,
    edits,
    rgba,
    {
      sourceWidth,
      sourceHeight,
    },
    resizeTargetOverride,
  );
  const worker = workerFactory();

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleRuntimeError);
      signal?.removeEventListener('abort', handleAbort);
      worker.terminate();
    };

    const finish = (value: ProcessedRgbaFrame): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const handleMessage = (event: Event): void => {
      if (settled) return;
      if (!('data' in event)) {
        fail(new Error('The RGBA worker returned a malformed response event.'));
        return;
      }
      const response = event.data as Partial<RgbaEditWorkerResponse> | null;
      if (
        typeof response !== 'object' ||
        response === null ||
        typeof response.requestId !== 'number'
      ) {
        fail(new Error('The RGBA worker returned a malformed response.'));
        return;
      }
      if (response.requestId !== requestId) return;
      if (response.type === 'error') {
        fail(
          new Error(
            typeof response.message === 'string'
              ? response.message
              : 'The RGBA worker reported an unknown error.',
          ),
        );
        return;
      }
      const outputDimensions = renderedFrameOutputDimensions(
        sourceWidth,
        sourceHeight,
        width,
        height,
        edits,
        resizeTargetOverride,
      );
      if (
        response.type !== 'complete' ||
        response.semanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION ||
        response.width !== outputDimensions.width ||
        response.height !== outputDimensions.height ||
        !(response.rgba instanceof ArrayBuffer)
      ) {
        fail(new Error('The RGBA worker returned an incompatible response.'));
        return;
      }
      if (
        response.rgba.byteLength !==
        expectedRgbaByteLength(outputDimensions.width, outputDimensions.height)
      ) {
        fail(new Error('The RGBA worker returned an invalid byte length.'));
        return;
      }
      finish({
        width: outputDimensions.width,
        height: outputDimensions.height,
        rgba: new Uint8ClampedArray(response.rgba),
      });
    };

    const handleRuntimeError = (event: Event): void => {
      const message = 'message' in event && typeof event.message === 'string' ? event.message : '';
      fail(new Error(message || 'The RGBA worker encountered a runtime error.'));
    };

    function handleAbort(): void {
      fail(abortError());
    }

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleRuntimeError);
    signal?.addEventListener('abort', handleAbort, { once: true });

    try {
      worker.postMessage(request, [request.rgba]);
    } catch (error) {
      fail(
        error instanceof Error
          ? error
          : new Error('The RGBA worker request could not be transferred.'),
      );
    }
  });
};
