import { isEditSettings, type EditSettings } from './editor-model';
import { IMAGE_EDIT_SEMANTICS_VERSION, applyImageEditsToRgbaFrame } from './engine-rgba';
import { validateDecodedImageDimensions } from './source-integrity';

export interface RgbaEditWorkerRequest {
  type: 'process';
  requestId: number;
  semanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  edits: EditSettings;
  resizeTargetOverride?: { width: number; height: number };
  rgba: ArrayBuffer;
}

export interface RgbaEditWorkerSuccess {
  type: 'complete';
  requestId: number;
  semanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  width: number;
  height: number;
  rgba: ArrayBuffer;
}

export interface RgbaEditWorkerFailure {
  type: 'error';
  requestId: number;
  message: string;
}

export type RgbaEditWorkerResponse = RgbaEditWorkerSuccess | RgbaEditWorkerFailure;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requestIdForFailure = (value: unknown): number => {
  if (!isRecord(value)) return 0;
  const requestId = value.requestId;
  return typeof requestId === 'number' && Number.isSafeInteger(requestId) && requestId >= 0
    ? requestId
    : 0;
};

export const expectedRgbaByteLength = (width: number, height: number): number => {
  const dimensions = validateDecodedImageDimensions(width, height);
  const byteLength = dimensions.width * dimensions.height * 4;
  if (!Number.isSafeInteger(byteLength)) {
    throw new Error('Decoded RGBA byte length exceeds the safe integer range.');
  }
  return byteLength;
};

export const processRgbaEditWorkerRequest = (value: unknown): RgbaEditWorkerResponse => {
  const requestId = requestIdForFailure(value);
  try {
    if (!isRecord(value) || value.type !== 'process') {
      throw new Error('The RGBA worker request type is invalid.');
    }
    if (value.semanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION) {
      throw new Error(`The RGBA worker requires semantics ${IMAGE_EDIT_SEMANTICS_VERSION}.`);
    }
    if (!Number.isSafeInteger(value.requestId) || (value.requestId as number) < 0) {
      throw new Error('The RGBA worker request ID must be a non-negative safe integer.');
    }
    if (typeof value.width !== 'number' || typeof value.height !== 'number') {
      throw new Error('The RGBA worker dimensions are missing.');
    }
    if (typeof value.sourceWidth !== 'number' || typeof value.sourceHeight !== 'number') {
      throw new Error('The RGBA worker source-coordinate dimensions are missing.');
    }
    validateDecodedImageDimensions(value.sourceWidth, value.sourceHeight);
    const byteLength = expectedRgbaByteLength(value.width, value.height);
    if (!isEditSettings(value.edits)) {
      throw new Error('The RGBA worker edit settings are outside the supported ranges.');
    }
    if (value.resizeTargetOverride !== undefined && !isRecord(value.resizeTargetOverride)) {
      throw new Error('The RGBA worker resize target override is malformed.');
    }
    if (!(value.rgba instanceof ArrayBuffer)) {
      throw new Error('The RGBA worker payload must contain an ArrayBuffer.');
    }
    if (value.rgba.byteLength !== byteLength) {
      throw new Error(
        `The RGBA worker expected ${byteLength} bytes but received ${value.rgba.byteLength}.`,
      );
    }

    const rendered = applyImageEditsToRgbaFrame(
      {
        width: value.width,
        height: value.height,
        rgba: new Uint8ClampedArray(value.rgba),
      },
      value.edits,
      {
        sourceWidth: value.sourceWidth,
        sourceHeight: value.sourceHeight,
        ...(isRecord(value.resizeTargetOverride)
          ? {
              resizeTargetOverride: {
                width: value.resizeTargetOverride.width as number,
                height: value.resizeTargetOverride.height as number,
              },
            }
          : {}),
      },
    );
    const rgba = rendered.rgba.buffer as ArrayBuffer;
    return {
      type: 'complete',
      requestId: value.requestId as number,
      semanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      width: rendered.width,
      height: rendered.height,
      rgba,
    };
  } catch (error) {
    return {
      type: 'error',
      requestId,
      message: error instanceof Error ? error.message : 'The RGBA worker request failed.',
    };
  }
};

export const handleRgbaEditWorkerMessage = (
  value: unknown,
  postResponse: (response: RgbaEditWorkerResponse, transfer: ArrayBuffer[]) => void,
): void => {
  const response = processRgbaEditWorkerRequest(value);
  postResponse(response, response.type === 'complete' ? [response.rgba] : []);
};
