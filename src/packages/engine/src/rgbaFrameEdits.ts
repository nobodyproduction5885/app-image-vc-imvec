import {
  isEditSettings,
  validateRenderOutputDimensions,
  type EditSettings,
} from './imageVersioning.js';
import { applyImageEditsToRgbaInPlace } from './rgbaEdits.js';
import { applyToneEditsToRgbaInPlace } from './rgbaToneEdits.js';

export interface RgbaFrame {
  width: number;
  height: number;
  rgba: Uint8Array | Uint8ClampedArray;
}

export interface RenderedRgbaFrame {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface CropRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RgbaFrameCoordinateSpace {
  sourceWidth: number;
  sourceHeight: number;
}

export interface ResizeDimensions {
  width: number;
  height: number;
}

export interface RgbaFrameRenderOptions extends RgbaFrameCoordinateSpace {
  resizeTargetOverride?: ResizeDimensions;
}

export const validatedRgbaFrameByteLength = (width: number, height: number): number => {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError('RGBA frame dimensions must be positive safe integers.');
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > Math.floor(Number.MAX_SAFE_INTEGER / 4)) {
    throw new RangeError('RGBA frame dimensions exceed the safe byte-length range.');
  }
  return pixels * 4;
};

const validateFrame = (frame: RgbaFrame): number => {
  if (!(frame.rgba instanceof Uint8Array || frame.rgba instanceof Uint8ClampedArray)) {
    throw new TypeError('RGBA frame bytes must be a Uint8Array or Uint8ClampedArray.');
  }
  const expectedLength = validatedRgbaFrameByteLength(frame.width, frame.height);
  if (frame.rgba.byteLength !== expectedLength) {
    throw new Error(
      `RGBA frame expected ${expectedLength} bytes but received ${frame.rgba.byteLength}.`,
    );
  }
  return expectedLength;
};

const requireValidEdits = (edits: EditSettings): void => {
  if (!isEditSettings(edits)) {
    throw new Error('Edit settings are outside the supported ranges.');
  }
};

export const resolveCropRectangle = (
  sourceWidth: number,
  sourceHeight: number,
  edits: EditSettings,
): CropRectangle => {
  validatedRgbaFrameByteLength(sourceWidth, sourceHeight);
  requireValidEdits(edits);
  if (edits.cropEnabled === 0) {
    return { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
  }
  if (
    edits.cropX > sourceWidth - edits.cropWidth ||
    edits.cropY > sourceHeight - edits.cropHeight
  ) {
    throw new RangeError('The source crop rectangle exceeds the source frame bounds.');
  }
  return {
    x: edits.cropX,
    y: edits.cropY,
    width: edits.cropWidth,
    height: edits.cropHeight,
  };
};

export const validateEditSettingsForFrame = (
  edits: EditSettings,
  sourceWidth: number,
  sourceHeight: number,
): EditSettings => {
  resolveCropRectangle(sourceWidth, sourceHeight, edits);
  return { ...edits };
};

const validateRectangleForFrame = (
  frameWidth: number,
  frameHeight: number,
  rectangle: CropRectangle,
): CropRectangle => {
  validatedRgbaFrameByteLength(frameWidth, frameHeight);
  if (
    !Number.isSafeInteger(rectangle.x) ||
    !Number.isSafeInteger(rectangle.y) ||
    !Number.isSafeInteger(rectangle.width) ||
    !Number.isSafeInteger(rectangle.height) ||
    rectangle.x < 0 ||
    rectangle.y < 0 ||
    rectangle.width <= 0 ||
    rectangle.height <= 0 ||
    rectangle.x > frameWidth - rectangle.width ||
    rectangle.y > frameHeight - rectangle.height
  ) {
    throw new RangeError('The RGBA crop rectangle is outside the frame bounds.');
  }
  validatedRgbaFrameByteLength(rectangle.width, rectangle.height);
  return { ...rectangle };
};

export const cropRgbaFrame = (frame: RgbaFrame, rectangle: CropRectangle): RenderedRgbaFrame => {
  validateFrame(frame);
  const crop = validateRectangleForFrame(frame.width, frame.height, rectangle);
  const output = new Uint8Array(validatedRgbaFrameByteLength(crop.width, crop.height));
  const rowByteLength = crop.width * 4;
  for (let y = 0; y < crop.height; y += 1) {
    const sourceOffset = ((crop.y + y) * frame.width + crop.x) * 4;
    output.set(frame.rgba.subarray(sourceOffset, sourceOffset + rowByteLength), y * rowByteLength);
  }
  return { width: crop.width, height: crop.height, rgba: output };
};

export const productRatio = (
  value: number,
  scale: number,
  divisor: number,
): { quotient: number; remainder: number } => {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    !Number.isSafeInteger(scale) ||
    scale < 0 ||
    !Number.isSafeInteger(divisor) ||
    divisor <= 0
  ) {
    throw new RangeError('Pixel coordinate ratios require non-negative safe integers.');
  }
  const scaleQuotient = Math.floor(scale / divisor);
  const scaleRemainder = scale % divisor;
  const bits: number[] = [];
  for (let remaining = value; remaining > 0; remaining = Math.floor(remaining / 2)) {
    bits.push(remaining % 2);
  }
  let quotient = 0;
  let remainder = 0;
  for (let index = bits.length - 1; index >= 0; index -= 1) {
    quotient *= 2;
    if (remainder >= divisor - remainder) {
      quotient += 1;
      remainder -= divisor - remainder;
    } else {
      remainder += remainder;
    }
    if (bits[index] === 1) {
      quotient += scaleQuotient;
      if (remainder >= divisor - scaleRemainder) {
        quotient += 1;
        remainder -= divisor - scaleRemainder;
      } else {
        remainder += scaleRemainder;
      }
    }
    if (!Number.isSafeInteger(quotient)) {
      throw new RangeError('The pixel coordinate ratio exceeds the safe integer range.');
    }
  }
  return { quotient, remainder };
};

export const floorProductRatio = (value: number, scale: number, divisor: number): number =>
  productRatio(value, scale, divisor).quotient;

export const ceilProductRatio = (value: number, scale: number, divisor: number): number => {
  const result = productRatio(value, scale, divisor);
  return result.quotient + (result.remainder === 0 ? 0 : 1);
};

export const roundHalfUpProductRatio = (value: number, scale: number, divisor: number): number => {
  const result = productRatio(value, scale, divisor);
  return result.quotient + (result.remainder >= Math.ceil(divisor / 2) ? 1 : 0);
};

export const mapSourceCropRectangleToFrame = (
  sourceWidth: number,
  sourceHeight: number,
  frameWidth: number,
  frameHeight: number,
  edits: EditSettings,
): CropRectangle => {
  const sourceCrop = resolveCropRectangle(sourceWidth, sourceHeight, edits);
  validatedRgbaFrameByteLength(frameWidth, frameHeight);
  const left = floorProductRatio(sourceCrop.x, frameWidth, sourceWidth);
  const top = floorProductRatio(sourceCrop.y, frameHeight, sourceHeight);
  const right = ceilProductRatio(sourceCrop.x + sourceCrop.width, frameWidth, sourceWidth);
  const bottom = ceilProductRatio(sourceCrop.y + sourceCrop.height, frameHeight, sourceHeight);
  return validateRectangleForFrame(frameWidth, frameHeight, {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  });
};

export const orientationOutputDimensions = (
  width: number,
  height: number,
  edits: EditSettings,
): { width: number; height: number } => {
  validatedRgbaFrameByteLength(width, height);
  requireValidEdits(edits);
  return edits.rotationQuarterTurns % 2 === 0
    ? { width, height }
    : { width: height, height: width };
};

export const preResizeOutputDimensions = (
  sourceWidth: number,
  sourceHeight: number,
  edits: EditSettings,
): ResizeDimensions => {
  const crop = resolveCropRectangle(sourceWidth, sourceHeight, edits);
  return orientationOutputDimensions(crop.width, crop.height, edits);
};

export const resolveResizeDimensions = (
  preResizeWidth: number,
  preResizeHeight: number,
  edits: EditSettings,
  resizeTargetOverride?: ResizeDimensions,
): ResizeDimensions => {
  validatedRgbaFrameByteLength(preResizeWidth, preResizeHeight);
  requireValidEdits(edits);
  if (resizeTargetOverride) {
    if (edits.resizeEnabled === 0) {
      throw new Error('A resize target override requires enabled resize settings.');
    }
    const validated = validateRenderOutputDimensions(
      resizeTargetOverride.width,
      resizeTargetOverride.height,
    );
    return { width: validated.width, height: validated.height };
  }
  if (edits.resizeEnabled === 0) {
    return { width: preResizeWidth, height: preResizeHeight };
  }
  const validated = validateRenderOutputDimensions(edits.resizeWidth, edits.resizeHeight);
  return { width: validated.width, height: validated.height };
};

export const renderedOutputDimensions = (
  sourceWidth: number,
  sourceHeight: number,
  edits: EditSettings,
): { width: number; height: number } => {
  const preResize = preResizeOutputDimensions(sourceWidth, sourceHeight, edits);
  return resolveResizeDimensions(preResize.width, preResize.height, edits);
};

export const renderedFrameOutputDimensions = (
  sourceWidth: number,
  sourceHeight: number,
  frameWidth: number,
  frameHeight: number,
  edits: EditSettings,
  resizeTargetOverride?: ResizeDimensions,
): { width: number; height: number } => {
  const crop = mapSourceCropRectangleToFrame(
    sourceWidth,
    sourceHeight,
    frameWidth,
    frameHeight,
    edits,
  );
  const preResize = orientationOutputDimensions(crop.width, crop.height, edits);
  return resolveResizeDimensions(preResize.width, preResize.height, edits, resizeTargetOverride);
};

export const nearestCenterSourceIndex = (
  destinationIndex: number,
  sourceSize: number,
  destinationSize: number,
): number => {
  if (
    !Number.isSafeInteger(destinationIndex) ||
    destinationIndex < 0 ||
    !Number.isSafeInteger(sourceSize) ||
    sourceSize <= 0 ||
    !Number.isSafeInteger(destinationSize) ||
    destinationSize <= 0 ||
    destinationIndex >= destinationSize
  ) {
    throw new RangeError('Nearest-neighbor coordinates must be bounded safe integers.');
  }
  const doubledIndex = destinationIndex * 2 + 1;
  const doubledDestination = destinationSize * 2;
  return Math.min(sourceSize - 1, floorProductRatio(doubledIndex, sourceSize, doubledDestination));
};

export const resizeRgbaFrameNearest = (
  frame: RgbaFrame,
  target: ResizeDimensions,
): RenderedRgbaFrame => {
  validateFrame(frame);
  const validated = validateRenderOutputDimensions(target.width, target.height);
  const output = new Uint8Array(validated.rgbaBytes);
  for (let outputY = 0; outputY < validated.height; outputY += 1) {
    const sourceY = nearestCenterSourceIndex(outputY, frame.height, validated.height);
    for (let outputX = 0; outputX < validated.width; outputX += 1) {
      const sourceX = nearestCenterSourceIndex(outputX, frame.width, validated.width);
      const sourceOffset = (sourceY * frame.width + sourceX) * 4;
      const outputOffset = (outputY * validated.width + outputX) * 4;
      output[outputOffset] = frame.rgba[sourceOffset]!;
      output[outputOffset + 1] = frame.rgba[sourceOffset + 1]!;
      output[outputOffset + 2] = frame.rgba[sourceOffset + 2]!;
      output[outputOffset + 3] = frame.rgba[sourceOffset + 3]!;
    }
  }
  return { width: validated.width, height: validated.height, rgba: output };
};

export const projectResizeDimensionsForPreview = (
  fullTargetWidth: number,
  fullTargetHeight: number,
  maxEdge: number,
  maxPixels: number,
): ResizeDimensions => {
  validateRenderOutputDimensions(fullTargetWidth, fullTargetHeight);
  if (!Number.isSafeInteger(maxEdge) || maxEdge <= 0) {
    throw new RangeError('Preview maximum edge must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(maxPixels) || maxPixels <= 0) {
    throw new RangeError('Preview maximum pixels must be a positive safe integer.');
  }
  const fullPixels = fullTargetWidth * fullTargetHeight;
  if (fullTargetWidth <= maxEdge && fullTargetHeight <= maxEdge && fullPixels <= maxPixels) {
    return { width: fullTargetWidth, height: fullTargetHeight };
  }

  const fullMaxEdge = Math.max(fullTargetWidth, fullTargetHeight);
  const candidate = (projectedMaxEdge: number): ResizeDimensions => ({
    width: Math.max(1, roundHalfUpProductRatio(projectedMaxEdge, fullTargetWidth, fullMaxEdge)),
    height: Math.max(1, roundHalfUpProductRatio(projectedMaxEdge, fullTargetHeight, fullMaxEdge)),
  });
  let low = 1;
  let high = Math.min(fullMaxEdge, maxEdge);
  let best = candidate(1);
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const dimensions = candidate(middle);
    const pixels = dimensions.width * dimensions.height;
    if (
      Number.isSafeInteger(pixels) &&
      dimensions.width <= maxEdge &&
      dimensions.height <= maxEdge &&
      pixels <= maxPixels
    ) {
      best = dimensions;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
};

const orientedCoordinates = (
  sourceX: number,
  sourceY: number,
  width: number,
  height: number,
  edits: EditSettings,
): readonly [number, number] => {
  const flippedX = edits.flipHorizontal === 1 ? width - 1 - sourceX : sourceX;
  const flippedY = edits.flipVertical === 1 ? height - 1 - sourceY : sourceY;
  switch (edits.rotationQuarterTurns) {
    case 0:
      return [flippedX, flippedY];
    case 1:
      return [height - 1 - flippedY, flippedX];
    case 2:
      return [width - 1 - flippedX, height - 1 - flippedY];
    case 3:
      return [flippedY, width - 1 - flippedX];
  }
};

export const applyImageEditsToRgbaFrame = (
  frame: RgbaFrame,
  edits: EditSettings,
  options: RgbaFrameRenderOptions = {
    sourceWidth: frame.width,
    sourceHeight: frame.height,
  },
): RenderedRgbaFrame => {
  validateFrame(frame);
  const crop = mapSourceCropRectangleToFrame(
    options.sourceWidth,
    options.sourceHeight,
    frame.width,
    frame.height,
    edits,
  );
  const preResizeDimensions = orientationOutputDimensions(crop.width, crop.height, edits);
  const orientedRgba = new Uint8Array(
    validatedRgbaFrameByteLength(preResizeDimensions.width, preResizeDimensions.height),
  );

  for (let cropY = 0; cropY < crop.height; cropY += 1) {
    for (let cropX = 0; cropX < crop.width; cropX += 1) {
      const [outputX, outputY] = orientedCoordinates(cropX, cropY, crop.width, crop.height, edits);
      const sourceOffset = ((crop.y + cropY) * frame.width + crop.x + cropX) * 4;
      const outputOffset = (outputY * preResizeDimensions.width + outputX) * 4;
      orientedRgba[outputOffset] = frame.rgba[sourceOffset]!;
      orientedRgba[outputOffset + 1] = frame.rgba[sourceOffset + 1]!;
      orientedRgba[outputOffset + 2] = frame.rgba[sourceOffset + 2]!;
      orientedRgba[outputOffset + 3] = frame.rgba[sourceOffset + 3]!;
    }
  }

  const resizeTarget = resolveResizeDimensions(
    preResizeDimensions.width,
    preResizeDimensions.height,
    edits,
    options.resizeTargetOverride,
  );
  const resized =
    resizeTarget.width === preResizeDimensions.width &&
    resizeTarget.height === preResizeDimensions.height
      ? {
          width: preResizeDimensions.width,
          height: preResizeDimensions.height,
          rgba: orientedRgba,
        }
      : resizeRgbaFrameNearest(
          {
            width: preResizeDimensions.width,
            height: preResizeDimensions.height,
            rgba: orientedRgba,
          },
          resizeTarget,
        );
  applyToneEditsToRgbaInPlace(resized.rgba, edits, edits);
  applyImageEditsToRgbaInPlace(resized.rgba, edits);
  return resized;
};
