import { describe, expect, it } from 'vitest';

import {
  applyResizePercentagePreset,
  disabledResizeSettings,
  openResizeWorkflow,
  resizeSettingsFromDraft,
  resizeWorkflowCaptureMatches,
  setResizeAspectLocked,
  setResizeDraftHeight,
  setResizeDraftWidth,
  type ResizeWorkspaceCapture,
} from './resize-workflow';

const capture = (overrides: Partial<ResizeWorkspaceCapture> = {}): ResizeWorkspaceCapture => ({
  projectGeneration: 3,
  sourceHash: `sha256:${'a'.repeat(64)}`,
  sourceWidth: 12,
  sourceHeight: 8,
  crop: { x: 2, y: 1, width: 8, height: 6 },
  preResizeWidth: 6,
  preResizeHeight: 8,
  resize: { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 },
  ...overrides,
});

describe('pure resize workflow', () => {
  it('opens disabled resize at oriented pre-resize dimensions and copies input', () => {
    const input = capture();
    const before = structuredClone(input);
    const state = openResizeWorkflow({ status: 'closed', generation: 0 }, input);
    expect([
      state.draftWidthText,
      state.draftHeightText,
      state.draftWidth,
      state.draftHeight,
      state.aspectLocked,
    ]).toEqual(['6', '8', 6, 8, true]);
    expect(input).toEqual(before);
    expect(state.crop).not.toBe(input.crop);
    expect(state.resize).not.toBe(input.resize);
  });

  it('opens enabled resize at its stored exact target', () => {
    const state = openResizeWorkflow(
      { status: 'closed', generation: 0 },
      capture({ resize: { resizeEnabled: 1, resizeWidth: 300, resizeHeight: 200 } }),
    );
    expect([state.draftWidthText, state.draftHeightText]).toEqual(['300', '200']);
  });

  it('uses deterministic half-up aspect-lock rounding in both directions', () => {
    const state = openResizeWorkflow(
      { status: 'closed', generation: 0 },
      capture({ preResizeWidth: 4, preResizeHeight: 3 }),
    );
    expect(setResizeDraftWidth(state, '2')).toMatchObject({ draftWidth: 2, draftHeight: 2 });
    expect(setResizeDraftHeight(state, '2')).toMatchObject({ draftWidth: 3, draftHeight: 2 });
  });

  it('unlocks aspect ratio and applies percentage presets from the base frame', () => {
    const state = setResizeAspectLocked(
      openResizeWorkflow({ status: 'closed', generation: 0 }, capture()),
      false,
    );
    expect(setResizeDraftWidth(state, '7').draftHeight).toBe(8);
    expect(setResizeDraftHeight(state, '9').draftWidth).toBe(6);
    expect(applyResizePercentagePreset(state, 25)).toMatchObject({
      draftWidth: 2,
      draftHeight: 2,
    });
    expect(applyResizePercentagePreset(state, 200)).toMatchObject({
      draftWidth: 12,
      draftHeight: 16,
    });
  });

  it('produces exact enabled and canonical disabled settings', () => {
    const state = openResizeWorkflow({ status: 'closed', generation: 0 }, capture());
    expect(resizeSettingsFromDraft(state)).toEqual({
      resizeEnabled: 1,
      resizeWidth: 6,
      resizeHeight: 8,
    });
    expect(disabledResizeSettings()).toEqual({
      resizeEnabled: 0,
      resizeWidth: 0,
      resizeHeight: 0,
    });
  });

  it('rejects unsafe draft limits and detects project/source replacement', () => {
    const state = openResizeWorkflow({ status: 'closed', generation: 0 }, capture());
    expect(() => resizeSettingsFromDraft(setResizeDraftWidth(state, '16385'))).toThrow(/limit/);
    expect(resizeWorkflowCaptureMatches(state, capture())).toBe(true);
    expect(resizeWorkflowCaptureMatches(state, capture({ projectGeneration: 4 }))).toBe(false);
    expect(
      resizeWorkflowCaptureMatches(state, capture({ sourceHash: `sha256:${'b'.repeat(64)}` })),
    ).toBe(false);
  });

  it.each(['', ' ', '0', '-1', '1.5', '1e3', '01', String(Number.MAX_SAFE_INTEGER + 1)])(
    'preserves invalid width text %j without changing the locked height',
    (text) => {
      const state = openResizeWorkflow({ status: 'closed', generation: 0 }, capture());
      const next = setResizeDraftWidth(state, text);
      expect(next.draftWidthText).toBe(text);
      expect(next.draftWidth).toBeNull();
      expect(next.draftHeightText).toBe('8');
      expect(next.draftHeight).toBe(8);
      expect(next.validationMessage).toBeTruthy();
      expect(() => resizeSettingsFromDraft(next)).toThrow();
    },
  );

  it('keeps a valid driving value and prior derived field when aspect projection overflows', () => {
    const state = openResizeWorkflow(
      { status: 'closed', generation: 0 },
      capture({ preResizeWidth: 1, preResizeHeight: 16_384 }),
    );
    const next = setResizeDraftWidth(state, '2');
    expect(next.draftWidthText).toBe('2');
    expect(next.draftWidth).toBe(2);
    expect(next.draftHeightText).toBe('16384');
    expect(next.validationMessage).toMatch(/limit/);
  });

  it('does not normalize invalid text when aspect locking is toggled', () => {
    const state = openResizeWorkflow({ status: 'closed', generation: 0 }, capture());
    const invalid = setResizeDraftHeight(state, '1.25');
    const unlocked = setResizeAspectLocked(invalid, false);
    expect(unlocked.draftHeightText).toBe('1.25');
    expect(unlocked.validationMessage).toBe(invalid.validationMessage);
  });

  it('uses canonical preset strings and does not mutate prior states', () => {
    const state = setResizeDraftWidth(
      openResizeWorkflow({ status: 'closed', generation: 0 }, capture()),
      '',
    );
    const before = structuredClone(state);
    const preset = applyResizePercentagePreset(state, 50);
    expect(preset).toMatchObject({
      draftWidthText: '3',
      draftHeightText: '4',
      draftWidth: 3,
      draftHeight: 4,
      validationMessage: null,
    });
    expect(state).toEqual(before);
  });

  it.each([
    [25, '2', '2'],
    [50, '3', '4'],
    [100, '6', '8'],
    [200, '12', '16'],
  ] as const)('returns a canonical valid %i%% preset', (percentage, width, height) => {
    const state = openResizeWorkflow({ status: 'closed', generation: 0 }, capture());
    expect(applyResizePercentagePreset(state, percentage)).toMatchObject({
      draftWidthText: width,
      draftHeightText: height,
      draftWidth: Number(width),
      draftHeight: Number(height),
      validationMessage: null,
    });
  });

  it('returns an invalid state instead of throwing for an oversized-pixel preset', () => {
    const state = openResizeWorkflow(
      { status: 'closed', generation: 0 },
      capture({ preResizeWidth: 8192, preResizeHeight: 8192 }),
    );
    const before = structuredClone(state);

    const oversized = applyResizePercentagePreset(state, 200);

    expect(oversized).toMatchObject({
      draftWidthText: '16384',
      draftHeightText: '16384',
      draftWidth: 16384,
      draftHeight: 16384,
    });
    expect(oversized.validationMessage).toMatch(/pixel.*limit/);
    expect(() => resizeSettingsFromDraft(oversized)).toThrow(/pixel.*limit/);
    expect(state).toEqual(before);
  });

  it('returns an invalid state for an edge overflow and recovers with a valid preset', () => {
    const state = openResizeWorkflow(
      { status: 'closed', generation: 0 },
      capture({ preResizeWidth: 16_384, preResizeHeight: 1 }),
    );
    const oversized = applyResizePercentagePreset(state, 200);
    expect(oversized).toMatchObject({
      draftWidthText: '32768',
      draftHeightText: '2',
      draftWidth: 32768,
      draftHeight: 2,
    });
    expect(oversized.validationMessage).toMatch(/edge limit/);

    const recovered = applyResizePercentagePreset(oversized, 100);
    expect(recovered.validationMessage).toBeNull();
    expect(resizeSettingsFromDraft(recovered)).toEqual({
      resizeEnabled: 1,
      resizeWidth: 16_384,
      resizeHeight: 1,
    });
  });
});
