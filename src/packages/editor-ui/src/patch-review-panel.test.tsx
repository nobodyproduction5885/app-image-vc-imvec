import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_EDITS,
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  type ImageVcEditPatch,
  type PendingImagePatchReview,
  type RevisionId,
} from './verified-editor-model';
import { PatchReviewPanel } from './patch-review-panel';
import type { ReviewingPatchReviewWorkflow } from './patch-review-workflow';
import type { SourceHash } from './source-integrity';

const reviewingState = (): ReviewingPatchReviewWorkflow => {
  const revisionId = `imagevc-revision-v1-sha256:${'1'.repeat(64)}` as RevisionId;
  const patchId = `imagevc-patch-v1-sha256:${'2'.repeat(64)}` as const;
  const sourceHash = `sha256:${'3'.repeat(64)}` as SourceHash;
  const patch = {
    format: 'imagevc-edit-patch',
    version: 1,
    identityVersion: 1,
    patchId,
    sourceHash,
    repositoryVersion: 1,
    revisionIdentityVersion: 1,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits: { ...DEFAULT_EDITS },
    targetEdits: { ...DEFAULT_EDITS, brightness: 120 },
    origin: {
      kind: 'imported',
      revisionId: null,
      parentRevisionId: null,
      snapshotId: null,
      message: 'Portable edit',
      createdAt: '2026-08-11T18:00:00.000Z',
      invertedFromPatchId: null,
    },
  } as ImageVcEditPatch;
  const pendingPatch: PendingImagePatchReview = {
    patch,
    expectedCurrentBranch: 'main',
    expectedCurrentRevisionId: revisionId,
    capturedWorkingEdits: { ...DEFAULT_EDITS, brightness: 80 },
    scalarResolutions: {},
    cropResolution: null,
    resizeResolution: null,
    levelsResolution: null,
    channelGainsResolution: null,
  };
  return {
    status: 'reviewing',
    projectGeneration: 1,
    sourceHash,
    sourceWidth: 4,
    sourceHeight: 3,
    currentBranch: 'main',
    currentRevisionId: revisionId,
    capturedWorkingEdits: { ...DEFAULT_EDITS, brightness: 80 },
    generationToken: 1,
    restored: {
      pendingPatch,
      preview: {
        patch,
        currentEdits: { ...DEFAULT_EDITS, brightness: 80 },
        mergedEdits: { ...DEFAULT_EDITS, brightness: 80 },
        scalarDifferences: [{ key: 'brightness', base: 100, current: 80, target: 120 }],
        scalarConflicts: [{ key: 'brightness', base: 100, current: 80, target: 120 }],
        cropDifference: null,
        cropConflict: null,
        resizeDifference: null,
        resizeConflict: null,
        levelsDifference: null,
        levelsConflict: null,
        channelGainsDifference: null,
        channelGainsConflict: null,
        changeCount: 1,
        conflictCount: 1,
        noOp: false,
        alreadyApplied: false,
        cleanlyApplicable: false,
      },
      resolvedWorkingEdits: { ...DEFAULT_EDITS, brightness: 80 },
      unresolvedScalarConflicts: [{ key: 'brightness', base: 100, current: 80, target: 120 }],
      unresolvedCropConflict: null,
      unresolvedResizeConflict: null,
      unresolvedLevelsConflict: null,
      unresolvedChannelGainsConflict: null,
      unresolvedCount: 1,
    },
  };
};

describe('PatchReviewPanel', () => {
  it('renders levels and channel gains as complete atomic conflict groups', () => {
    const state = reviewingState();
    const levels = {
      base: {
        levelsEnabled: 0 as const,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
      },
      current: {
        levelsEnabled: 1 as const,
        inputBlack: 5,
        inputWhite: 240,
        outputBlack: 0,
        outputWhite: 255,
      },
      target: {
        levelsEnabled: 1 as const,
        inputBlack: 10,
        inputWhite: 245,
        outputBlack: 15,
        outputWhite: 235,
      },
    };
    const gains = {
      base: { channelGainsEnabled: 0 as const, redGain: 100, greenGain: 100, blueGain: 100 },
      current: { channelGainsEnabled: 1 as const, redGain: 90, greenGain: 100, blueGain: 110 },
      target: { channelGainsEnabled: 1 as const, redGain: 120, greenGain: 80, blueGain: 105 },
    };
    state.restored.preview.levelsDifference = levels;
    state.restored.preview.levelsConflict = levels;
    state.restored.preview.channelGainsDifference = gains;
    state.restored.preview.channelGainsConflict = gains;
    state.restored.unresolvedLevelsConflict = levels;
    state.restored.unresolvedChannelGainsConflict = gains;
    state.restored.unresolvedCount = 3;

    const html = renderToStaticMarkup(
      <PatchReviewPanel
        state={state}
        protectedOperationActive={false}
        mutationActive={false}
        onApply={vi.fn()}
        onCancel={vi.fn()}
        onExport={vi.fn()}
        onResolveScalar={vi.fn()}
        onResolveCrop={vi.fn()}
        onResolveResize={vi.fn()}
        onResolveLevels={vi.fn()}
        onResolveChannelGains={vi.fn()}
      />,
    );

    expect(html).toContain('Grouped levels change');
    expect(html).toContain('Keep complete current levels');
    expect(html).toContain('Use complete target levels');
    expect(html).toContain('Grouped channel-gain change');
    expect(html).toContain('Keep complete current channel gains');
    expect(html).toContain('Use complete target channel gains');
  });

  it('renders complete identity, live conflict status, resolutions, and guarded actions', () => {
    const state = reviewingState();
    const html = renderToStaticMarkup(
      <PatchReviewPanel
        state={state}
        protectedOperationActive={false}
        mutationActive={false}
        onApply={vi.fn()}
        onCancel={vi.fn()}
        onExport={vi.fn()}
        onResolveScalar={vi.fn()}
        onResolveCrop={vi.fn()}
        onResolveResize={vi.fn()}
        onResolveLevels={vi.fn()}
        onResolveChannelGains={vi.fn()}
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain(state.restored.pendingPatch.patch.patchId);
    expect(html).toContain(state.sourceHash);
    expect(html).toContain('Keep current');
    expect(html).toContain('Use target');
    expect(html).toContain('Use custom');
    expect(html).toContain('Apply to working tree');
    expect(html).toMatch(/Apply to working tree<\/button>/);
    expect(html).toContain('disabled=""');
  });

  it('keeps Cancel and verified export available while a review mutation is active', () => {
    const html = renderToStaticMarkup(
      <PatchReviewPanel
        state={reviewingState()}
        protectedOperationActive={false}
        mutationActive
        onApply={vi.fn()}
        onCancel={vi.fn()}
        onExport={vi.fn()}
        onResolveScalar={vi.fn()}
        onResolveCrop={vi.fn()}
        onResolveResize={vi.fn()}
        onResolveLevels={vi.fn()}
        onResolveChannelGains={vi.fn()}
      />,
    );
    expect(html).toMatch(/<button[^>]*>Cancel review<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Cancel review<\/button>/);
    expect(html).toMatch(/<button[^>]*>Export patch<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Export patch<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Keep current<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply to working tree<\/button>/);
  });
});
