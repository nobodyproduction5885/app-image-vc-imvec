import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_EDITS, type EditSettings } from './verified-editor-model';
import {
  TONE_HISTOGRAM_MAX_EDGE,
  captureToneHistogramRequest,
  editsWithToneDraft,
  effectiveToneEditsFromDraft,
  isToneHistogramRequestCurrent,
  renderInitialToneHistograms,
  resetAllToneDraft,
  resetChannelGainsDraft,
  resetLevelsDraft,
  resetToneDraftForContext,
  toneDraftFromSettings,
  validateToneDraft,
  type ToneDraft,
  type TonePreviewRenderer,
} from './tone-workflow';

const validDraft = (): ToneDraft => ({
  levelsEnabled: true,
  inputBlack: '0',
  inputWhite: '255',
  outputBlack: '0',
  outputWhite: '255',
  channelGainsEnabled: true,
  redGain: '100',
  greenGain: '100',
  blueGain: '100',
});

const previewRenderer = (rgba = [0, 64, 255, 128]): TonePreviewRenderer =>
  vi.fn(async (_sourceDataUrl, _edits, options) => {
    expect(options.maxEdge).toBe(TONE_HISTOGRAM_MAX_EDGE);
    expect(options.signal.aborted).toBe(false);
    return { width: 1, height: 1, rgba: Uint8ClampedArray.from(rgba) };
  });

describe('tone draft workflow', () => {
  it('accepts exact endpoints and preserves complete integer tuples', () => {
    const draft = {
      ...validDraft(),
      inputBlack: '0',
      inputWhite: '255',
      outputBlack: '255',
      outputWhite: '255',
      redGain: '0',
      greenGain: '100',
      blueGain: '400',
    };
    const result = validateToneDraft(draft);
    expect(result).toEqual({
      valid: true,
      message: null,
      value: {
        levels: {
          levelsEnabled: 1,
          inputBlack: 0,
          inputWhite: 255,
          outputBlack: 255,
          outputWhite: 255,
        },
        gains: {
          channelGainsEnabled: 1,
          redGain: 0,
          greenGain: 100,
          blueGain: 400,
        },
      },
    });
    if (!result.valid) throw new Error(result.message);
    expect(editsWithToneDraft(DEFAULT_EDITS, result.value)).toMatchObject({
      inputBlack: 0,
      outputBlack: 255,
      redGain: 0,
      blueGain: 400,
    });
  });

  it.each([
    ['empty', { inputBlack: '' }],
    ['decimal', { redGain: '1.5' }],
    ['signed', { greenGain: '+1' }],
    ['leading zero', { blueGain: '010' }],
    ['unsafe', { redGain: String(Number.MAX_SAFE_INTEGER + 1) }],
    ['reversed input', { inputBlack: '255', inputWhite: '0' }],
    ['gain range', { blueGain: '401' }],
  ])('retains invalid raw %s input as a validation result', (_label, overrides) => {
    const draft = { ...validDraft(), ...overrides };
    const before = structuredClone(draft);
    const result = validateToneDraft(draft);
    expect(result.valid).toBe(false);
    expect(result.valid ? null : result.message).toBeTruthy();
    expect(draft).toEqual(before);
  });

  it('canonicalizes disabled groups and resets each scope independently', () => {
    const draft = {
      ...validDraft(),
      inputBlack: '12',
      redGain: '123',
    };
    expect(resetLevelsDraft(draft)).toMatchObject({
      levelsEnabled: false,
      inputBlack: '0',
      inputWhite: '255',
      redGain: '123',
    });
    expect(resetChannelGainsDraft(draft)).toMatchObject({
      inputBlack: '12',
      channelGainsEnabled: false,
      redGain: '100',
      greenGain: '100',
      blueGain: '100',
    });
    expect(resetAllToneDraft(draft)).toEqual(toneDraftFromSettings(DEFAULT_EDITS, DEFAULT_EDITS));

    const disabled = validateToneDraft({
      ...draft,
      levelsEnabled: false,
      channelGainsEnabled: false,
      inputBlack: 'invalid retained raw text',
      redGain: '-9',
    });
    expect(disabled.valid && disabled.value).toEqual({
      levels: {
        levelsEnabled: 0,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
      },
      gains: {
        channelGainsEnabled: 0,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
      },
    });
  });

  it('uses one effective edit value for ordinary preview and Apply', () => {
    const edits: EditSettings = {
      ...DEFAULT_EDITS,
      levelsEnabled: 1,
      inputBlack: 12,
      inputWhite: 242,
      outputBlack: 4,
      outputWhite: 236,
      channelGainsEnabled: 1,
      redGain: 111,
      greenGain: 97,
      blueGain: 123,
    };
    const draft: ToneDraft = {
      levelsEnabled: true,
      inputBlack: '20',
      inputWhite: '220',
      outputBlack: '10',
      outputWhite: '210',
      channelGainsEnabled: true,
      redGain: '150',
      greenGain: '90',
      blueGain: '75',
    };
    const beforeEdits = structuredClone(edits);
    const beforeDraft = structuredClone(draft);
    const effective = effectiveToneEditsFromDraft(edits, draft);

    expect(effective).toMatchObject({
      valid: true,
      value: {
        levels: {
          levelsEnabled: 1,
          inputBlack: 20,
          inputWhite: 220,
          outputBlack: 10,
          outputWhite: 210,
        },
        gains: {
          channelGainsEnabled: 1,
          redGain: 150,
          greenGain: 90,
          blueGain: 75,
        },
      },
    });
    if (!effective.valid) throw new Error(effective.message);
    expect(effective.value.edits).toEqual({
      ...edits,
      ...effective.value.levels,
      ...effective.value.gains,
    });
    expect(edits).toEqual(beforeEdits);
    expect(draft).toEqual(beforeDraft);
  });

  it('freezes exact current gains while resolving a levels conflict', () => {
    const edits: EditSettings = {
      ...DEFAULT_EDITS,
      channelGainsEnabled: 1,
      redGain: 111,
      greenGain: 97,
      blueGain: 123,
    };
    const draft: ToneDraft = {
      ...validDraft(),
      inputBlack: '20',
      inputWhite: '220',
      redGain: 'invalid non-target text',
      greenGain: '-1',
      blueGain: '999',
    };
    const effective = effectiveToneEditsFromDraft(edits, draft, 'levels');

    expect(effective).toMatchObject({
      valid: true,
      value: {
        levels: { inputBlack: 20, inputWhite: 220 },
        gains: {
          channelGainsEnabled: 1,
          redGain: 111,
          greenGain: 97,
          blueGain: 123,
        },
        edits: {
          inputBlack: 20,
          inputWhite: 220,
          channelGainsEnabled: 1,
          redGain: 111,
          greenGain: 97,
          blueGain: 123,
        },
      },
    });
    expect(
      effectiveToneEditsFromDraft(edits, { ...draft, inputBlack: '221' }, 'levels'),
    ).toMatchObject({ valid: false, value: null });
  });

  it('freezes exact current levels while resolving a channel-gains conflict', () => {
    const edits: EditSettings = {
      ...DEFAULT_EDITS,
      levelsEnabled: 1,
      inputBlack: 12,
      inputWhite: 242,
      outputBlack: 4,
      outputWhite: 236,
    };
    const draft: ToneDraft = {
      ...validDraft(),
      inputBlack: 'invalid non-target text',
      inputWhite: '-1',
      outputBlack: '999',
      redGain: '150',
      greenGain: '90',
      blueGain: '75',
    };
    const effective = effectiveToneEditsFromDraft(edits, draft, 'channelGains');

    expect(effective).toMatchObject({
      valid: true,
      value: {
        levels: {
          levelsEnabled: 1,
          inputBlack: 12,
          inputWhite: 242,
          outputBlack: 4,
          outputWhite: 236,
        },
        gains: { redGain: 150, greenGain: 90, blueGain: 75 },
        edits: {
          levelsEnabled: 1,
          inputBlack: 12,
          inputWhite: 242,
          outputBlack: 4,
          outputWhite: 236,
          redGain: 150,
          greenGain: 90,
          blueGain: 75,
        },
      },
    });
    expect(
      effectiveToneEditsFromDraft(edits, { ...draft, redGain: '401' }, 'channelGains'),
    ).toMatchObject({ valid: false, value: null });
  });

  it('resets only the selected conflict group and leaves inputs immutable', () => {
    const draft: ToneDraft = {
      ...validDraft(),
      inputBlack: '12',
      redGain: '123',
    };
    const before = structuredClone(draft);

    expect(resetToneDraftForContext(draft, 'levels')).toMatchObject({
      levelsEnabled: false,
      inputBlack: '0',
      redGain: '123',
    });
    expect(resetToneDraftForContext(draft, 'channelGains')).toMatchObject({
      inputBlack: '12',
      channelGainsEnabled: false,
      redGain: '100',
    });
    expect(resetToneDraftForContext(draft)).toEqual(
      toneDraftFromSettings(DEFAULT_EDITS, DEFAULT_EDITS),
    );
    expect(draft).toEqual(before);
  });
});

describe('tone histogram request lifecycle', () => {
  it('rejects stale generation, project, source, and edits identities', () => {
    const request = captureToneHistogramRequest(4, 7, 'sha256:source', DEFAULT_EDITS);
    expect(isToneHistogramRequestCurrent(request, 4, 7, 'sha256:source', DEFAULT_EDITS)).toBe(true);
    expect(isToneHistogramRequestCurrent(request, 5, 7, 'sha256:source', DEFAULT_EDITS)).toBe(
      false,
    );
    expect(isToneHistogramRequestCurrent(request, 4, 8, 'sha256:source', DEFAULT_EDITS)).toBe(
      false,
    );
    expect(isToneHistogramRequestCurrent(request, 4, 7, 'sha256:other', DEFAULT_EDITS)).toBe(false);
    expect(
      isToneHistogramRequestCurrent(request, 4, 7, 'sha256:source', {
        ...DEFAULT_EDITS,
        redGain: 101,
      }),
    ).toBe(false);
    expect(() => captureToneHistogramRequest(-1, 0, 'source', DEFAULT_EDITS)).toThrow(/generation/);
  });

  it('suppresses late publication after source or project replacement', async () => {
    const request = captureToneHistogramRequest(2, 7, 'sha256:source-a', DEFAULT_EDITS);
    let publish: ((value: string) => void) | undefined;
    const completion = new Promise<string>((resolve) => {
      publish = resolve;
    });
    let published: string | null = null;
    const publication = completion.then((value) => {
      if (isToneHistogramRequestCurrent(request, 3, 8, 'sha256:source-b', DEFAULT_EDITS)) {
        published = value;
      }
    });

    publish?.('late histogram');
    await publication;
    expect(published).toBeNull();
  });

  it('reuses one bounded render for identical source/current edits and returns defensive bins', async () => {
    const render = previewRenderer();
    const controller = new AbortController();
    const histograms = await renderInitialToneHistograms(
      'data:image/png;base64,fixture',
      { ...DEFAULT_EDITS },
      render,
      controller.signal,
    );
    expect(render).toHaveBeenCalledTimes(1);
    expect(histograms.source).toEqual(histograms.current);
    expect(histograms.source).not.toBe(histograms.current);
    expect(histograms.source.red.bins).not.toBe(histograms.current.red.bins);
    histograms.current.red.bins[0] = 99;
    expect(histograms.source.red.bins[0]).toBe(1);
  });

  it('renders non-default current edits once after the bounded source render without mutation', async () => {
    const render = previewRenderer([10, 20, 30, 255]);
    const edits: EditSettings = { ...DEFAULT_EDITS, redGain: 125, channelGainsEnabled: 1 };
    const before = structuredClone(edits);
    const result = await renderInitialToneHistograms(
      'data:image/png;base64,fixture',
      edits,
      render,
      new AbortController().signal,
    );
    expect(render).toHaveBeenCalledTimes(2);
    expect(result.source.pixelCount).toBe(1);
    expect(result.current.red.mean).toBe(10);
    expect(edits).toEqual(before);
  });
});
