import {
  DEFAULT_EDITS,
  computeRgbaHistogram,
  copyRgbaHistogram,
  editsEqual,
  isChannelGainsEditSettings,
  isLevelsEditSettings,
  type ChannelGainsEditSettings,
  type EditSettings,
  type LevelsEditSettings,
  type RgbaHistogram,
} from './verified-editor-model';
import type { RenderedPreviewRgba } from './image-canvas';

export const TONE_HISTOGRAM_MAX_EDGE = 512;

export interface ToneDraft {
  levelsEnabled: boolean;
  inputBlack: string;
  inputWhite: string;
  outputBlack: string;
  outputWhite: string;
  channelGainsEnabled: boolean;
  redGain: string;
  greenGain: string;
  blueGain: string;
}

export interface ParsedToneDraft {
  levels: LevelsEditSettings;
  gains: ChannelGainsEditSettings;
}

export type ToneConflictTarget = 'levels' | 'channelGains';

export interface EffectiveToneEdits extends ParsedToneDraft {
  edits: EditSettings;
}

export type EffectiveToneDraftValidation =
  | { valid: true; value: EffectiveToneEdits; message: null }
  | { valid: false; value: null; message: string };

export type ToneDraftValidation =
  | { valid: true; value: ParsedToneDraft; message: null }
  | { valid: false; value: null; message: string };

export interface ToneHistogramData {
  source: RgbaHistogram;
  current: RgbaHistogram;
}

export interface ToneHistogramRequest {
  generation: number;
  projectGeneration: number;
  sourceHash: string;
  editsIdentity: string;
}

export type TonePreviewRenderer = (
  sourceDataUrl: string,
  edits: EditSettings,
  options: { signal: AbortSignal; maxEdge: number },
) => Promise<RenderedPreviewRgba>;

const canonicalUnsignedInteger = /^(0|[1-9]\d*)$/;

const parseInteger = (raw: string, label: string): number => {
  if (!canonicalUnsignedInteger.test(raw)) {
    throw new Error(`${label} must be a canonical non-negative decimal integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${label} must be a safe integer.`);
  return value;
};

export const disabledLevelsSettings = (): LevelsEditSettings => ({
  levelsEnabled: 0,
  inputBlack: 0,
  inputWhite: 255,
  outputBlack: 0,
  outputWhite: 255,
});

export const disabledChannelGainsSettings = (): ChannelGainsEditSettings => ({
  channelGainsEnabled: 0,
  redGain: 100,
  greenGain: 100,
  blueGain: 100,
});

export const toneDraftFromSettings = (
  levels: LevelsEditSettings,
  gains: ChannelGainsEditSettings,
): ToneDraft => ({
  levelsEnabled: levels.levelsEnabled === 1,
  inputBlack: String(levels.inputBlack),
  inputWhite: String(levels.inputWhite),
  outputBlack: String(levels.outputBlack),
  outputWhite: String(levels.outputWhite),
  channelGainsEnabled: gains.channelGainsEnabled === 1,
  redGain: String(gains.redGain),
  greenGain: String(gains.greenGain),
  blueGain: String(gains.blueGain),
});

export const resetLevelsDraft = (draft: ToneDraft): ToneDraft => ({
  ...draft,
  levelsEnabled: false,
  inputBlack: '0',
  inputWhite: '255',
  outputBlack: '0',
  outputWhite: '255',
});

export const resetChannelGainsDraft = (draft: ToneDraft): ToneDraft => ({
  ...draft,
  channelGainsEnabled: false,
  redGain: '100',
  greenGain: '100',
  blueGain: '100',
});

export const resetAllToneDraft = (draft: ToneDraft): ToneDraft =>
  resetChannelGainsDraft(resetLevelsDraft(draft));

export const resetToneDraftForContext = (
  draft: ToneDraft,
  conflictTarget?: ToneConflictTarget,
): ToneDraft =>
  conflictTarget === 'levels'
    ? resetLevelsDraft(draft)
    : conflictTarget === 'channelGains'
      ? resetChannelGainsDraft(draft)
      : resetAllToneDraft(draft);

export const validateToneDraft = (draft: ToneDraft): ToneDraftValidation => {
  try {
    const levels: LevelsEditSettings = draft.levelsEnabled
      ? {
          levelsEnabled: 1,
          inputBlack: parseInteger(draft.inputBlack, 'Input black'),
          inputWhite: parseInteger(draft.inputWhite, 'Input white'),
          outputBlack: parseInteger(draft.outputBlack, 'Output black'),
          outputWhite: parseInteger(draft.outputWhite, 'Output white'),
        }
      : disabledLevelsSettings();
    const gains: ChannelGainsEditSettings = draft.channelGainsEnabled
      ? {
          channelGainsEnabled: 1,
          redGain: parseInteger(draft.redGain, 'Red gain'),
          greenGain: parseInteger(draft.greenGain, 'Green gain'),
          blueGain: parseInteger(draft.blueGain, 'Blue gain'),
        }
      : disabledChannelGainsSettings();
    if (!isLevelsEditSettings(levels)) {
      throw new Error(
        'Enabled levels require 0 ≤ input black < input white ≤ 255 and 0 ≤ output black ≤ output white ≤ 255.',
      );
    }
    if (!isChannelGainsEditSettings(gains)) {
      throw new Error('Enabled RGB gains must be whole percentages from 0 through 400.');
    }
    return { valid: true, value: { levels, gains }, message: null };
  } catch (error) {
    return {
      valid: false,
      value: null,
      message: error instanceof Error ? error.message : 'Tone settings are invalid.',
    };
  }
};

export const toneSettingsFromDraft = (draft: ToneDraft): ParsedToneDraft | null => {
  const validation = validateToneDraft(draft);
  return validation.valid ? validation.value : null;
};

export const editsWithToneDraft = (edits: EditSettings, parsed: ParsedToneDraft): EditSettings => ({
  ...edits,
  ...parsed.levels,
  ...parsed.gains,
});

/**
 * Produces the one effective tone result shared by histogram preview and Apply. Conflict mode
 * replaces every non-target raw draft field with the exact currently applied tuple before
 * validation, so disabled, stale, or programmatically changed text cannot affect the result.
 */
export const effectiveToneEditsFromDraft = (
  edits: EditSettings,
  draft: ToneDraft,
  conflictTarget?: ToneConflictTarget,
): EffectiveToneDraftValidation => {
  const current = toneDraftFromSettings(edits, edits);
  const effectiveDraft: ToneDraft =
    conflictTarget === 'levels'
      ? {
          ...draft,
          channelGainsEnabled: current.channelGainsEnabled,
          redGain: current.redGain,
          greenGain: current.greenGain,
          blueGain: current.blueGain,
        }
      : conflictTarget === 'channelGains'
        ? {
            ...draft,
            levelsEnabled: current.levelsEnabled,
            inputBlack: current.inputBlack,
            inputWhite: current.inputWhite,
            outputBlack: current.outputBlack,
            outputWhite: current.outputWhite,
          }
        : { ...draft };
  const validation = validateToneDraft(effectiveDraft);
  if (!validation.valid) return validation;
  const levels = { ...validation.value.levels };
  const gains = { ...validation.value.gains };
  return {
    valid: true,
    message: null,
    value: {
      levels,
      gains,
      edits: editsWithToneDraft(edits, { levels, gains }),
    },
  };
};

export const toneHistogramEditsIdentity = (edits: EditSettings): string =>
  JSON.stringify([
    edits.cropEnabled,
    edits.cropX,
    edits.cropY,
    edits.cropWidth,
    edits.cropHeight,
    edits.flipHorizontal,
    edits.flipVertical,
    edits.rotationQuarterTurns,
    edits.resizeEnabled,
    edits.resizeWidth,
    edits.resizeHeight,
    edits.levelsEnabled,
    edits.inputBlack,
    edits.inputWhite,
    edits.outputBlack,
    edits.outputWhite,
    edits.channelGainsEnabled,
    edits.redGain,
    edits.greenGain,
    edits.blueGain,
    edits.brightness,
    edits.contrast,
    edits.saturation,
    edits.grayscale,
    edits.sepia,
    edits.invert,
    edits.hue,
  ]);

export const captureToneHistogramRequest = (
  generation: number,
  projectGeneration: number,
  sourceHash: string,
  edits: EditSettings,
): ToneHistogramRequest => {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new Error('Tone histogram generation must be a non-negative safe integer.');
  }
  if (!Number.isSafeInteger(projectGeneration) || projectGeneration < 0) {
    throw new Error('Tone histogram project generation must be a non-negative safe integer.');
  }
  if (!sourceHash) throw new Error('Tone histogram source identity is required.');
  return {
    generation,
    projectGeneration,
    sourceHash,
    editsIdentity: toneHistogramEditsIdentity(edits),
  };
};

export const isToneHistogramRequestCurrent = (
  request: ToneHistogramRequest,
  generation: number,
  projectGeneration: number,
  sourceHash: string,
  edits: EditSettings,
): boolean =>
  request.generation === generation &&
  request.projectGeneration === projectGeneration &&
  request.sourceHash === sourceHash &&
  request.editsIdentity === toneHistogramEditsIdentity(edits);

const histogramFromPreview = (preview: RenderedPreviewRgba): RgbaHistogram =>
  computeRgbaHistogram({ rgba: preview.rgba, width: preview.width, height: preview.height });

export const renderSourceToneHistogram = async (
  sourceDataUrl: string,
  render: TonePreviewRenderer,
  signal: AbortSignal,
): Promise<RgbaHistogram> =>
  histogramFromPreview(
    await render(sourceDataUrl, { ...DEFAULT_EDITS }, { signal, maxEdge: TONE_HISTOGRAM_MAX_EDGE }),
  );

export const renderCurrentToneHistogram = async (
  sourceDataUrl: string,
  edits: EditSettings,
  render: TonePreviewRenderer,
  signal: AbortSignal,
): Promise<RgbaHistogram> =>
  histogramFromPreview(
    await render(sourceDataUrl, edits, { signal, maxEdge: TONE_HISTOGRAM_MAX_EDGE }),
  );

export const renderInitialToneHistograms = async (
  sourceDataUrl: string,
  edits: EditSettings,
  render: TonePreviewRenderer,
  signal: AbortSignal,
): Promise<ToneHistogramData> => {
  const sourcePreview = await render(
    sourceDataUrl,
    { ...DEFAULT_EDITS },
    { signal, maxEdge: TONE_HISTOGRAM_MAX_EDGE },
  );
  const source = histogramFromPreview(sourcePreview);
  if (editsEqual(edits, DEFAULT_EDITS)) {
    return { source, current: copyRgbaHistogram(source) };
  }
  return {
    source,
    current: await renderCurrentToneHistogram(sourceDataUrl, edits, render, signal),
  };
};
