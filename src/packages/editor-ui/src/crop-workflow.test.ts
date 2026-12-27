import { describe, expect, it } from 'vitest';

import {
  adjustCropDraft,
  applyCropAspectPreset,
  closeCropWorkflow,
  cropSettingsFromDraft,
  cropWorkflowMatches,
  openCropWorkflow,
  resetCropDraft,
  setCropDraft,
  sourceDeltaFromPreviewDelta,
  sourceEdgeFromPreviewEdge,
} from './crop-workflow';

const identity = {
  projectGeneration: 4,
  sourceHash: 'sha256:source',
  sourceWidth: 17,
  sourceHeight: 11,
};

describe('source-coordinate crop workflow', () => {
  it('opens disabled crop as the full source and existing crop defensively', () => {
    const disabled = openCropWorkflow({ status: 'closed', generation: 0 }, identity, {
      cropEnabled: 0,
      cropX: 0,
      cropY: 0,
      cropWidth: 0,
      cropHeight: 0,
    });
    expect(disabled).toMatchObject({
      status: 'editing',
      draft: { x: 0, y: 0, width: 17, height: 11 },
    });
    const crop = { cropEnabled: 1 as const, cropX: 2, cropY: 3, cropWidth: 7, cropHeight: 5 };
    const existing = openCropWorkflow(disabled, identity, crop);
    crop.cropX = 9;
    expect(existing).toMatchObject({ draft: { x: 2, y: 3, width: 7, height: 5 } });
  });

  it('maps pointer edges with exact round ties and signed deltas', () => {
    expect(sourceEdgeFromPreviewEdge(5, 17, 10)).toBe(9);
    expect(sourceEdgeFromPreviewEdge(10, 17, 10)).toBe(17);
    expect(sourceDeltaFromPreviewDelta(-5, 17, 10)).toBe(-8);
  });

  it.each([
    ['move', 3, 4, { x: 5, y: 6, width: 7, height: 5 }],
    ['north-west', -1, -2, { x: 1, y: 1, width: 8, height: 7 }],
    ['north', 0, 2, { x: 2, y: 5, width: 7, height: 3 }],
    ['north-east', 2, -1, { x: 2, y: 2, width: 9, height: 6 }],
    ['east', 2, 0, { x: 2, y: 3, width: 9, height: 5 }],
    ['south-east', 2, 2, { x: 2, y: 3, width: 9, height: 7 }],
    ['south', 0, 2, { x: 2, y: 3, width: 7, height: 7 }],
    ['south-west', -1, 2, { x: 1, y: 3, width: 8, height: 7 }],
    ['west', 1, 0, { x: 3, y: 3, width: 6, height: 5 }],
  ] as const)('adjusts the %s handle', (handle, dx, dy, expected) => {
    const state = openCropWorkflow({ status: 'closed', generation: 0 }, identity, {
      cropEnabled: 1,
      cropX: 2,
      cropY: 3,
      cropWidth: 7,
      cropHeight: 5,
    });
    if (state.status === 'closed') throw new Error('Expected open crop state.');
    expect(adjustCropDraft(state, handle, dx, dy).draft).toEqual(expected);
  });

  it('clamps numeric edits to a minimum 1x1 inside the source', () => {
    const state = openCropWorkflow({ status: 'closed', generation: 0 }, identity, {
      cropEnabled: 0,
      cropX: 0,
      cropY: 0,
      cropWidth: 0,
      cropHeight: 0,
    });
    if (state.status === 'closed') throw new Error('Expected open crop state.');
    expect(setCropDraft(state, { x: 99, y: -2, width: 0, height: 99 }).draft).toEqual({
      x: 16,
      y: 0,
      width: 1,
      height: 11,
    });
  });

  it.each(['original', '1:1', '4:3', '16:9'] as const)(
    'fits a centered %s preset inside the current draft',
    (preset) => {
      const state = openCropWorkflow({ status: 'closed', generation: 0 }, identity, {
        cropEnabled: 1,
        cropX: 1,
        cropY: 1,
        cropWidth: 15,
        cropHeight: 9,
      });
      if (state.status === 'closed') throw new Error('Expected open crop state.');
      const next = applyCropAspectPreset(state, preset);
      expect(next.draft.x).toBeGreaterThanOrEqual(state.draft.x);
      expect(next.draft.y).toBeGreaterThanOrEqual(state.draft.y);
      expect(next.draft.width).toBeLessThanOrEqual(state.draft.width);
      expect(next.draft.height).toBeLessThanOrEqual(state.draft.height);
    },
  );

  it('applies, resets, closes, and invalidates replacement identities', () => {
    const state = openCropWorkflow({ status: 'closed', generation: 0 }, identity, {
      cropEnabled: 1,
      cropX: 2,
      cropY: 3,
      cropWidth: 7,
      cropHeight: 5,
    });
    if (state.status === 'closed') throw new Error('Expected open crop state.');
    expect(cropSettingsFromDraft(state)).toEqual({
      cropEnabled: 1,
      cropX: 2,
      cropY: 3,
      cropWidth: 7,
      cropHeight: 5,
    });
    const reset = resetCropDraft(state);
    expect(reset.draft).toEqual({ x: 0, y: 0, width: 17, height: 11 });
    expect(cropSettingsFromDraft(reset)).toEqual({
      cropEnabled: 0,
      cropX: 0,
      cropY: 0,
      cropWidth: 0,
      cropHeight: 0,
    });
    expect(cropWorkflowMatches(state, identity)).toBe(true);
    expect(cropWorkflowMatches(state, { ...identity, projectGeneration: 5 })).toBe(false);
    expect(closeCropWorkflow(state)).toEqual({ status: 'closed', generation: 2 });
  });
});
