import type { EditSettings } from './editor-model';
import {
  projectResizeDimensionsForPreview,
  renderedOutputDimensions,
  resolveCropRectangle,
  type ResizeDimensions,
} from './engine-rgba';
import { processRgbaEditsInWorker } from './rgba-worker-client';
import {
  preflightSourceDimensions,
  validateDecodedImageDimensions,
  type DecodedSource,
} from './source-integrity';

export const MAX_PREVIEW_EDGE = 4096;

export interface ImageInfo {
  originalWidth: number;
  originalHeight: number;
  workingWidth: number;
  workingHeight: number;
  renderedWidth?: number;
  renderedHeight?: number;
  cropX?: number;
  cropY?: number;
  cropWidth?: number;
  cropHeight?: number;
  fullRenderedWidth?: number;
  fullRenderedHeight?: number;
}

export interface ImageProcessingOptions {
  signal?: AbortSignal;
  maxEdge?: number;
}

export interface RenderedPreviewRgba {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface PreparedImagePreviewSource {
  readonly info: ImageInfo;
  readonly maxEdge: number;
  readonly rgba: Uint8ClampedArray<ArrayBuffer>;
}

const abortError = (): Error => {
  const error = new Error('The image processing operation was cancelled.');
  error.name = 'AbortError';
  return error;
};

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw abortError();
};

const loadImage = (sourceDataUrl: string, signal?: AbortSignal): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    const image = new Image();
    const cleanup = (): void => {
      image.onload = null;
      image.onerror = null;
      signal?.removeEventListener('abort', handleAbort);
    };
    const handleAbort = (): void => {
      cleanup();
      image.src = '';
      reject(abortError());
    };
    image.onload = () => {
      cleanup();
      resolve(image);
    };
    image.onerror = () => {
      cleanup();
      reject(new Error('The selected image could not be decoded by the browser.'));
    };
    signal?.addEventListener('abort', handleAbort, { once: true });
    image.src = sourceDataUrl;
  });

export const boundedPreviewDimensions = (
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } => {
  const dimensions = validateDecodedImageDimensions(width, height);
  if (!Number.isSafeInteger(maxEdge) || maxEdge <= 0 || maxEdge > MAX_PREVIEW_EDGE) {
    throw new RangeError(
      'The preview maximum edge must be a positive safe integer no larger than ' +
        MAX_PREVIEW_EDGE +
        '.',
    );
  }
  const largestEdge = Math.max(dimensions.width, dimensions.height);
  const scale = Math.min(1, maxEdge / largestEdge);
  return {
    width: Math.max(1, Math.round(dimensions.width * scale)),
    height: Math.max(1, Math.round(dimensions.height * scale)),
  };
};

const imageInfoFor = (image: HTMLImageElement, maxEdge = MAX_PREVIEW_EDGE): ImageInfo => {
  const dimensions = validateDecodedImageDimensions(image.naturalWidth, image.naturalHeight);
  const bounded = boundedPreviewDimensions(dimensions.width, dimensions.height, maxEdge);
  return {
    originalWidth: dimensions.width,
    originalHeight: dimensions.height,
    workingWidth: bounded.width,
    workingHeight: bounded.height,
  };
};

const contextFor = (
  canvas: HTMLCanvasElement,
  options?: { willReadFrequently?: boolean },
): CanvasRenderingContext2D => {
  const context = options
    ? canvas.getContext('2d', { willReadFrequently: options.willReadFrequently })
    : canvas.getContext('2d');
  if (
    !context ||
    !('drawImage' in context) ||
    !('getImageData' in context) ||
    !('putImageData' in context)
  ) {
    throw new Error('This browser does not provide a 2D canvas context.');
  }
  return context;
};

const drawSource = (image: HTMLImageElement, width: number, height: number): HTMLCanvasElement => {
  validateDecodedImageDimensions(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = contextFor(canvas, { willReadFrequently: true });
  context.drawImage(image, 0, 0, width, height);
  return canvas;
};

export const prepareImagePreviewSource = async (
  sourceDataUrl: string,
  maxEdge = MAX_PREVIEW_EDGE,
  signal?: AbortSignal,
): Promise<PreparedImagePreviewSource> => {
  const image = await loadImage(sourceDataUrl, signal);
  throwIfAborted(signal);
  const info = imageInfoFor(image, maxEdge);
  const sourceCanvas = drawSource(image, info.workingWidth, info.workingHeight);
  const sourceContext = contextFor(sourceCanvas, { willReadFrequently: true });
  const rgba = new Uint8ClampedArray(
    sourceContext.getImageData(0, 0, info.workingWidth, info.workingHeight).data,
  );
  throwIfAborted(signal);
  return {
    info,
    maxEdge,
    rgba,
  };
};

const commitCanvas = (
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  rgba: Uint8ClampedArray<ArrayBuffer>,
): void => {
  canvas.width = width;
  canvas.height = height;
  const context = contextFor(canvas);
  context.putImageData(new ImageData(rgba, width, height), 0, 0);
};

export const commitRenderedPreviewRgbaToCanvas = (
  canvas: HTMLCanvasElement,
  preview: RenderedPreviewRgba,
): void => {
  validateDecodedImageDimensions(preview.width, preview.height);
  if (preview.rgba.length !== preview.width * preview.height * 4) {
    throw new Error('The rendered preview RGBA length does not match its dimensions.');
  }
  commitCanvas(canvas, preview.width, preview.height, new Uint8ClampedArray(preview.rgba));
};

const drawOriginal = (
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  width: number,
  height: number,
): void => {
  validateDecodedImageDimensions(width, height);
  canvas.width = width;
  canvas.height = height;
  const context = contextFor(canvas);
  context.drawImage(image, 0, 0, width, height);
};

const processImage = async (
  image: HTMLImageElement,
  width: number,
  height: number,
  sourceWidth: number,
  sourceHeight: number,
  edits: EditSettings,
  resizeTargetOverride?: ResizeDimensions,
  signal?: AbortSignal,
): Promise<RenderedPreviewRgba> => {
  throwIfAborted(signal);
  const sourceCanvas = drawSource(image, width, height);
  const sourceContext = contextFor(sourceCanvas, { willReadFrequently: true });
  const sourceRgba = sourceContext.getImageData(0, 0, width, height).data;
  throwIfAborted(signal);
  return processRgbaEditsInWorker({
    rgba: sourceRgba,
    width,
    height,
    sourceWidth,
    sourceHeight,
    edits,
    ...(resizeTargetOverride ? { resizeTargetOverride } : {}),
    ...(signal ? { signal } : {}),
  });
};

export const drawImagePreview = async (
  canvas: HTMLCanvasElement,
  sourceDataUrl: string,
  edits: EditSettings,
  showOriginal: boolean,
  options: ImageProcessingOptions = {},
): Promise<ImageInfo> => {
  const image = await loadImage(sourceDataUrl, options.signal);
  const info = imageInfoFor(image, options.maxEdge);
  const crop = resolveCropRectangle(info.originalWidth, info.originalHeight, edits);
  const fullRendered = renderedOutputDimensions(info.originalWidth, info.originalHeight, edits);
  const resizeTargetOverride =
    edits.resizeEnabled === 1
      ? projectResizeDimensionsForPreview(
          fullRendered.width,
          fullRendered.height,
          options.maxEdge ?? MAX_PREVIEW_EDGE,
          (options.maxEdge ?? MAX_PREVIEW_EDGE) ** 2,
        )
      : undefined;
  throwIfAborted(options.signal);
  if (showOriginal) {
    drawOriginal(canvas, image, info.workingWidth, info.workingHeight);
    return {
      ...info,
      renderedWidth: info.workingWidth,
      renderedHeight: info.workingHeight,
      cropX: crop.x,
      cropY: crop.y,
      cropWidth: crop.width,
      cropHeight: crop.height,
      fullRenderedWidth: fullRendered.width,
      fullRenderedHeight: fullRendered.height,
    };
  } else {
    const edited = await processImage(
      image,
      info.workingWidth,
      info.workingHeight,
      info.originalWidth,
      info.originalHeight,
      edits,
      resizeTargetOverride,
      options.signal,
    );
    throwIfAborted(options.signal);
    commitRenderedPreviewRgbaToCanvas(canvas, edited);
    return {
      ...info,
      renderedWidth: edited.width,
      renderedHeight: edited.height,
      cropX: crop.x,
      cropY: crop.y,
      cropWidth: crop.width,
      cropHeight: crop.height,
      fullRenderedWidth: fullRendered.width,
      fullRenderedHeight: fullRendered.height,
    };
  }
};

export const renderPreparedImagePreviewRgba = async (
  source: PreparedImagePreviewSource,
  edits: EditSettings,
  signal?: AbortSignal,
): Promise<RenderedPreviewRgba> => {
  throwIfAborted(signal);
  const { info, maxEdge } = source;
  if (source.rgba.byteLength !== info.workingWidth * info.workingHeight * 4) {
    throw new Error('The prepared preview source RGBA length does not match its dimensions.');
  }
  const fullRendered = renderedOutputDimensions(info.originalWidth, info.originalHeight, edits);
  const resizeTargetOverride =
    edits.resizeEnabled === 1
      ? projectResizeDimensionsForPreview(
          fullRendered.width,
          fullRendered.height,
          maxEdge,
          maxEdge ** 2,
        )
      : undefined;
  const rgba = await processRgbaEditsInWorker({
    rgba: new Uint8ClampedArray(source.rgba),
    width: info.workingWidth,
    height: info.workingHeight,
    sourceWidth: info.originalWidth,
    sourceHeight: info.originalHeight,
    edits,
    ...(resizeTargetOverride ? { resizeTargetOverride } : {}),
    ...(signal ? { signal } : {}),
  });
  throwIfAborted(signal);
  return {
    width: rgba.width,
    height: rgba.height,
    rgba: new Uint8ClampedArray(rgba.rgba),
  };
};

export const renderEditedPreviewRgba = async (
  sourceDataUrl: string,
  edits: EditSettings,
  options: ImageProcessingOptions = {},
): Promise<RenderedPreviewRgba> =>
  renderPreparedImagePreviewRgba(
    await prepareImagePreviewSource(
      sourceDataUrl,
      options.maxEdge ?? MAX_PREVIEW_EDGE,
      options.signal,
    ),
    edits,
    options.signal,
  );

export const validateImageSourceDimensions = async (
  sourceDataUrl: string,
  decodedSource: DecodedSource,
): Promise<ImageInfo> => {
  preflightSourceDimensions(decodedSource);
  return imageInfoFor(await loadImage(sourceDataUrl));
};

const canvasToPng = (canvas: HTMLCanvasElement, signal?: AbortSignal): Promise<Blob> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    let settled = false;
    const cleanup = (): void => signal?.removeEventListener('abort', handleAbort);
    const finish = (blob: Blob): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(blob);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const handleAbort = (): void => fail(abortError());

    signal?.addEventListener('abort', handleAbort, { once: true });
    canvas.toBlob((blob) => {
      if (signal?.aborted) {
        fail(abortError());
      } else if (blob) {
        finish(blob);
      } else {
        fail(new Error('The edited bitmap could not be encoded as PNG.'));
      }
    }, 'image/png');
  });

export const renderEditedPng = async (
  sourceDataUrl: string,
  edits: EditSettings,
  options: ImageProcessingOptions = {},
): Promise<Blob> => {
  const image = await loadImage(sourceDataUrl, options.signal);
  const info = imageInfoFor(image);
  const edited = await processImage(
    image,
    info.originalWidth,
    info.originalHeight,
    info.originalWidth,
    info.originalHeight,
    edits,
    undefined,
    options.signal,
  );
  throwIfAborted(options.signal);
  const canvas = document.createElement('canvas');
  commitRenderedPreviewRgbaToCanvas(canvas, edited);
  return canvasToPng(canvas, options.signal);
};
