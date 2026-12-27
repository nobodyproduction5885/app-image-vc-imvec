import {
  copyCropEditSettings,
  isCropEditSettings,
  type CropEditSettings,
} from './verified-editor-model';

export type CropAspectPreset = 'free' | 'original' | '1:1' | '4:3' | '16:9';
export type CropHandle =
  | 'move'
  | 'north'
  | 'south'
  | 'east'
  | 'west'
  | 'north-east'
  | 'north-west'
  | 'south-east'
  | 'south-west';

export interface CropDraft {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropWorkflowIdentity {
  projectGeneration: number;
  sourceHash: string;
  sourceWidth: number;
  sourceHeight: number;
}

export type CropWorkflowState =
  | { status: 'closed'; generation: number }
  | ({
      status: 'editing';
      generation: number;
      originalCrop: CropEditSettings;
      draft: CropDraft;
      aspectPreset: CropAspectPreset;
    } & CropWorkflowIdentity)
  | ({
      status: 'error';
      generation: number;
      originalCrop: CropEditSettings;
      draft: CropDraft;
      aspectPreset: CropAspectPreset;
      message: string;
    } & CropWorkflowIdentity);

export type OpenCropWorkflowState = Exclude<CropWorkflowState, { status: 'closed' }>;

const assertDimension = (value: number, label: string): void => {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive safe integer.`);
  }
};

const copyDraft = (draft: CropDraft): CropDraft => ({ ...draft });

export const fullSourceCropDraft = (sourceWidth: number, sourceHeight: number): CropDraft => {
  assertDimension(sourceWidth, 'Source width');
  assertDimension(sourceHeight, 'Source height');
  return { x: 0, y: 0, width: sourceWidth, height: sourceHeight };
};

export const clampCropDraft = (
  draft: CropDraft,
  sourceWidth: number,
  sourceHeight: number,
): CropDraft => {
  assertDimension(sourceWidth, 'Source width');
  assertDimension(sourceHeight, 'Source height');
  const width = Math.min(sourceWidth, Math.max(1, Math.round(draft.width)));
  const height = Math.min(sourceHeight, Math.max(1, Math.round(draft.height)));
  return {
    x: Math.min(sourceWidth - width, Math.max(0, Math.round(draft.x))),
    y: Math.min(sourceHeight - height, Math.max(0, Math.round(draft.y))),
    width,
    height,
  };
};

export const sourceEdgeFromPreviewEdge = (
  previewEdge: number,
  sourceDimension: number,
  previewDimension: number,
): number => {
  assertDimension(sourceDimension, 'Source dimension');
  assertDimension(previewDimension, 'Preview dimension');
  if (!Number.isFinite(previewEdge)) throw new RangeError('Preview edge must be finite.');
  return Math.min(
    sourceDimension,
    Math.max(0, Math.round((previewEdge * sourceDimension) / previewDimension)),
  );
};

export const sourceDeltaFromPreviewDelta = (
  previewDelta: number,
  sourceDimension: number,
  previewDimension: number,
): number => {
  assertDimension(sourceDimension, 'Source dimension');
  assertDimension(previewDimension, 'Preview dimension');
  if (!Number.isFinite(previewDelta)) throw new RangeError('Preview delta must be finite.');
  return Math.round((previewDelta * sourceDimension) / previewDimension);
};

export const openCropWorkflow = (
  previous: CropWorkflowState,
  identity: CropWorkflowIdentity,
  crop: CropEditSettings,
): CropWorkflowState => {
  assertDimension(identity.sourceWidth, 'Source width');
  assertDimension(identity.sourceHeight, 'Source height');
  if (!isCropEditSettings(crop)) throw new Error('The current crop settings are malformed.');
  const draft =
    crop.cropEnabled === 0
      ? fullSourceCropDraft(identity.sourceWidth, identity.sourceHeight)
      : clampCropDraft(
          { x: crop.cropX, y: crop.cropY, width: crop.cropWidth, height: crop.cropHeight },
          identity.sourceWidth,
          identity.sourceHeight,
        );
  return {
    status: 'editing',
    generation: previous.generation + 1,
    ...identity,
    originalCrop: copyCropEditSettings(crop),
    draft,
    aspectPreset: 'free',
  };
};

export const closeCropWorkflow = (state: CropWorkflowState): CropWorkflowState => ({
  status: 'closed',
  generation: state.generation + 1,
});

export const cropWorkflowMatches = (
  state: CropWorkflowState,
  identity: CropWorkflowIdentity,
): boolean =>
  state.status !== 'closed' &&
  state.projectGeneration === identity.projectGeneration &&
  state.sourceHash === identity.sourceHash &&
  state.sourceWidth === identity.sourceWidth &&
  state.sourceHeight === identity.sourceHeight;

export const setCropDraft = (
  state: OpenCropWorkflowState,
  draft: CropDraft,
): OpenCropWorkflowState => ({
  ...state,
  status: 'editing',
  draft: clampCropDraft(draft, state.sourceWidth, state.sourceHeight),
});

export const adjustCropDraft = (
  state: OpenCropWorkflowState,
  handle: CropHandle,
  deltaX: number,
  deltaY: number,
): OpenCropWorkflowState => {
  const draft = copyDraft(state.draft);
  const dx = Math.round(deltaX);
  const dy = Math.round(deltaY);
  if (handle === 'move') {
    draft.x += dx;
    draft.y += dy;
  } else {
    if (handle.includes('west')) {
      const right = draft.x + draft.width;
      draft.x = Math.min(right - 1, draft.x + dx);
      draft.width = right - draft.x;
    }
    if (handle.includes('east')) draft.width += dx;
    if (handle.includes('north')) {
      const bottom = draft.y + draft.height;
      draft.y = Math.min(bottom - 1, draft.y + dy);
      draft.height = bottom - draft.y;
    }
    if (handle.includes('south')) draft.height += dy;
  }
  return setCropDraft(state, draft);
};

const aspectRatio = (
  preset: CropAspectPreset,
  sourceWidth: number,
  sourceHeight: number,
): number | null => {
  if (preset === 'free') return null;
  if (preset === 'original') return sourceWidth / sourceHeight;
  if (preset === '1:1') return 1;
  if (preset === '4:3') return 4 / 3;
  return 16 / 9;
};

export const applyCropAspectPreset = (
  state: OpenCropWorkflowState,
  preset: CropAspectPreset,
): OpenCropWorkflowState => {
  const ratio = aspectRatio(preset, state.sourceWidth, state.sourceHeight);
  if (ratio === null) return { ...state, status: 'editing', aspectPreset: preset };
  let width = state.draft.width;
  let height = Math.max(1, Math.floor(width / ratio));
  if (height > state.draft.height) {
    height = state.draft.height;
    width = Math.max(1, Math.floor(height * ratio));
  }
  const draft = clampCropDraft(
    {
      x: state.draft.x + Math.floor((state.draft.width - width) / 2),
      y: state.draft.y + Math.floor((state.draft.height - height) / 2),
      width,
      height,
    },
    state.sourceWidth,
    state.sourceHeight,
  );
  return { ...state, status: 'editing', aspectPreset: preset, draft };
};

export const resetCropDraft = (state: OpenCropWorkflowState): OpenCropWorkflowState => ({
  ...state,
  status: 'editing',
  draft: fullSourceCropDraft(state.sourceWidth, state.sourceHeight),
  aspectPreset: 'free',
});

export const cropSettingsFromDraft = (state: OpenCropWorkflowState): CropEditSettings => {
  const draft = clampCropDraft(state.draft, state.sourceWidth, state.sourceHeight);
  if (
    draft.x === 0 &&
    draft.y === 0 &&
    draft.width === state.sourceWidth &&
    draft.height === state.sourceHeight
  ) {
    return { cropEnabled: 0, cropX: 0, cropY: 0, cropWidth: 0, cropHeight: 0 };
  }
  return {
    cropEnabled: 1,
    cropX: draft.x,
    cropY: draft.y,
    cropWidth: draft.width,
    cropHeight: draft.height,
  };
};
