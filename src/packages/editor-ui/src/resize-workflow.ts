import {
  copyResizeEditSettings,
  roundHalfUpProductRatio,
  validateRenderOutputDimensions,
  type ResizeEditSettings,
} from './verified-editor-model';

export interface ResizeWorkspaceCapture {
  projectGeneration: number;
  sourceHash: string;
  sourceWidth: number;
  sourceHeight: number;
  crop: { x: number; y: number; width: number; height: number };
  preResizeWidth: number;
  preResizeHeight: number;
  resize: ResizeEditSettings;
}

export interface EditingResizeWorkflowState extends ResizeWorkspaceCapture {
  status: 'editing';
  generation: number;
  draftWidthText: string;
  draftHeightText: string;
  draftWidth: number | null;
  draftHeight: number | null;
  validationMessage: string | null;
  aspectLocked: boolean;
}

export type ResizeWorkflowState =
  | { status: 'closed'; generation: number }
  | EditingResizeWorkflowState
  | (Omit<EditingResizeWorkflowState, 'status'> & { status: 'error'; message: string });

const canonicalPositiveDecimal = /^[1-9]\d*$/;

const validateCapture = (capture: ResizeWorkspaceCapture): void => {
  if (!Number.isSafeInteger(capture.projectGeneration) || capture.projectGeneration < 0) {
    throw new Error('Resize workspace project generation is invalid.');
  }
  if (!capture.sourceHash) throw new Error('Resize workspace source identity is required.');
  if (
    !Number.isSafeInteger(capture.preResizeWidth) ||
    capture.preResizeWidth <= 0 ||
    !Number.isSafeInteger(capture.preResizeHeight) ||
    capture.preResizeHeight <= 0
  ) {
    throw new Error('Resize workspace pre-resize dimensions are invalid.');
  }
};

const parseDraftDimension = (
  text: string,
  label: 'width' | 'height',
): { value: number | null; message: string | null } => {
  if (!canonicalPositiveDecimal.test(text)) {
    return {
      value: null,
      message: `Resize ${label} must be a canonical positive decimal integer.`,
    };
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value)) {
    return { value: null, message: `Resize ${label} must be a safe integer.` };
  }
  return { value, message: null };
};

const validationMessageFor = (
  width: number | null,
  height: number | null,
  fallback: string | null,
): string | null => {
  if (fallback) return fallback;
  if (width === null || height === null) return 'Resize dimensions are invalid.';
  try {
    validateRenderOutputDimensions(width, height);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Resize dimensions are invalid.';
  }
};

const updateUnlockedDraft = (
  state: EditingResizeWorkflowState,
  side: 'width' | 'height',
  text: string,
): EditingResizeWorkflowState => {
  const parsed = parseDraftDimension(text, side);
  const width = side === 'width' ? parsed.value : state.draftWidth;
  const height = side === 'height' ? parsed.value : state.draftHeight;
  return {
    ...state,
    ...(side === 'width'
      ? { draftWidthText: text, draftWidth: parsed.value }
      : { draftHeightText: text, draftHeight: parsed.value }),
    validationMessage: validationMessageFor(width, height, parsed.message),
  };
};

const updateLockedDraft = (
  state: EditingResizeWorkflowState,
  side: 'width' | 'height',
  text: string,
): EditingResizeWorkflowState => {
  const parsed = parseDraftDimension(text, side);
  const drivingUpdate =
    side === 'width'
      ? { draftWidthText: text, draftWidth: parsed.value }
      : { draftHeightText: text, draftHeight: parsed.value };
  if (parsed.value === null) {
    return { ...state, ...drivingUpdate, validationMessage: parsed.message };
  }

  try {
    const derived = Math.max(
      1,
      side === 'width'
        ? roundHalfUpProductRatio(parsed.value, state.preResizeHeight, state.preResizeWidth)
        : roundHalfUpProductRatio(parsed.value, state.preResizeWidth, state.preResizeHeight),
    );
    const width = side === 'width' ? parsed.value : derived;
    const height = side === 'height' ? parsed.value : derived;
    validateRenderOutputDimensions(width, height);
    return {
      ...state,
      draftWidthText: String(width),
      draftHeightText: String(height),
      draftWidth: width,
      draftHeight: height,
      validationMessage: null,
    };
  } catch (error) {
    return {
      ...state,
      ...drivingUpdate,
      validationMessage: error instanceof Error ? error.message : 'Resize dimensions are invalid.',
    };
  }
};

export const createResizeWorkflowState = (): ResizeWorkflowState => ({
  status: 'closed',
  generation: 0,
});

export const openResizeWorkflow = (
  state: ResizeWorkflowState,
  capture: ResizeWorkspaceCapture,
): EditingResizeWorkflowState => {
  validateCapture(capture);
  const width =
    capture.resize.resizeEnabled === 1 ? capture.resize.resizeWidth : capture.preResizeWidth;
  const height =
    capture.resize.resizeEnabled === 1 ? capture.resize.resizeHeight : capture.preResizeHeight;
  validateRenderOutputDimensions(width, height);
  return {
    status: 'editing',
    generation: state.generation + 1,
    ...capture,
    crop: { ...capture.crop },
    resize: copyResizeEditSettings(capture.resize),
    draftWidthText: String(width),
    draftHeightText: String(height),
    draftWidth: width,
    draftHeight: height,
    validationMessage: null,
    aspectLocked: true,
  };
};

export const resizeWorkflowCaptureMatches = (
  state: ResizeWorkflowState,
  capture: ResizeWorkspaceCapture,
): boolean =>
  state.status !== 'closed' &&
  state.projectGeneration === capture.projectGeneration &&
  state.sourceHash === capture.sourceHash &&
  state.sourceWidth === capture.sourceWidth &&
  state.sourceHeight === capture.sourceHeight &&
  state.preResizeWidth === capture.preResizeWidth &&
  state.preResizeHeight === capture.preResizeHeight;

export const setResizeDraftWidth = (
  state: EditingResizeWorkflowState,
  text: string,
): EditingResizeWorkflowState =>
  state.aspectLocked
    ? updateLockedDraft(state, 'width', text)
    : updateUnlockedDraft(state, 'width', text);

export const setResizeDraftHeight = (
  state: EditingResizeWorkflowState,
  text: string,
): EditingResizeWorkflowState =>
  state.aspectLocked
    ? updateLockedDraft(state, 'height', text)
    : updateUnlockedDraft(state, 'height', text);

export const setResizeAspectLocked = (
  state: EditingResizeWorkflowState,
  aspectLocked: boolean,
): EditingResizeWorkflowState => ({ ...state, aspectLocked });

export const applyResizePercentagePreset = (
  state: EditingResizeWorkflowState,
  percentage: 25 | 50 | 100 | 200,
): EditingResizeWorkflowState => {
  const width = Math.max(1, roundHalfUpProductRatio(state.preResizeWidth, percentage, 100));
  const height = Math.max(1, roundHalfUpProductRatio(state.preResizeHeight, percentage, 100));
  return {
    ...state,
    draftWidthText: String(width),
    draftHeightText: String(height),
    draftWidth: width,
    draftHeight: height,
    validationMessage: validationMessageFor(width, height, null),
  };
};

export const resizeSettingsFromDraft = (state: EditingResizeWorkflowState): ResizeEditSettings => {
  if (state.validationMessage) throw new Error(state.validationMessage);
  if (state.draftWidth === null || state.draftHeight === null) {
    throw new Error('Resize dimensions are invalid.');
  }
  const validated = validateRenderOutputDimensions(state.draftWidth, state.draftHeight);
  return {
    resizeEnabled: 1,
    resizeWidth: validated.width,
    resizeHeight: validated.height,
  };
};

export const disabledResizeSettings = (): ResizeEditSettings => ({
  resizeEnabled: 0,
  resizeWidth: 0,
  resizeHeight: 0,
});

export const closeResizeWorkflow = (state: ResizeWorkflowState): ResizeWorkflowState => ({
  status: 'closed',
  generation: state.generation + 1,
});
