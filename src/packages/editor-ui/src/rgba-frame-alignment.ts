import type { RevisionComparePreview } from './revision-compare-workflow';

export const REVISION_COMPARE_ALIGNMENT_VERSION = 1;

export interface RevisionCompareFrameAlignment {
  canvasWidth: number;
  canvasHeight: number;
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
}

export interface AlignedRevisionCompareFrames {
  alignment: RevisionCompareFrameAlignment;
  left: RevisionComparePreview;
  right: RevisionComparePreview;
}

const assertFrame = (frame: RevisionComparePreview): void => {
  if (
    !Number.isSafeInteger(frame.width) ||
    frame.width <= 0 ||
    !Number.isSafeInteger(frame.height) ||
    frame.height <= 0
  ) {
    throw new RangeError('Comparison frame dimensions must be positive safe integers.');
  }
  const pixels = frame.width * frame.height;
  if (!Number.isSafeInteger(pixels) || pixels > Math.floor(Number.MAX_SAFE_INTEGER / 4)) {
    throw new RangeError('Comparison frame dimensions exceed the safe RGBA limit.');
  }
  if (frame.rgba.byteLength !== pixels * 4) {
    throw new RangeError('Comparison frame RGBA length does not match its dimensions.');
  }
};

const placeFrame = (
  frame: RevisionComparePreview,
  canvasWidth: number,
  canvasHeight: number,
  x: number,
  y: number,
): RevisionComparePreview => {
  const rgba = new Uint8ClampedArray(canvasWidth * canvasHeight * 4);
  for (let sourceY = 0; sourceY < frame.height; sourceY += 1) {
    const sourceOffset = sourceY * frame.width * 4;
    const targetOffset = ((sourceY + y) * canvasWidth + x) * 4;
    rgba.set(frame.rgba.subarray(sourceOffset, sourceOffset + frame.width * 4), targetOffset);
  }
  return { width: canvasWidth, height: canvasHeight, rgba };
};

export const alignRevisionCompareFrames = (
  left: RevisionComparePreview,
  right: RevisionComparePreview,
): AlignedRevisionCompareFrames => {
  assertFrame(left);
  assertFrame(right);

  const canvasWidth = Math.max(left.width, right.width);
  const canvasHeight = Math.max(left.height, right.height);
  const alignment: RevisionCompareFrameAlignment = {
    canvasWidth,
    canvasHeight,
    leftX: Math.floor((canvasWidth - left.width) / 2),
    leftY: Math.floor((canvasHeight - left.height) / 2),
    rightX: Math.floor((canvasWidth - right.width) / 2),
    rightY: Math.floor((canvasHeight - right.height) / 2),
  };

  return {
    alignment,
    left: placeFrame(left, canvasWidth, canvasHeight, alignment.leftX, alignment.leftY),
    right: placeFrame(right, canvasWidth, canvasHeight, alignment.rightX, alignment.rightY),
  };
};
