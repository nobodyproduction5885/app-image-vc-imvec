import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  EDIT_SCHEMA_VERSION,
  IMAGEVC_EDIT_PATCH_FORMAT,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
  IMAGEVC_EDIT_PATCH_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  createImageVcEditPatch,
  createVerifiedImageRepository,
  type EditSettings,
} from './verified-editor-model';
import {
  applyPatchReviewWorkflow,
  canBeginPatchReviewApply,
  capturePatchReviewMutation,
  capturePatchReviewOperation,
  capturePatchReviewCommitMessage,
  captureRevisionPatchExport,
  captureStashPatchExport,
  canApplyPatchReview,
  cancelPatchReviewWorkflow,
  commitMessageAfterPatchApply,
  commitMessageAfterPatchCancel,
  isPatchReviewMutationCaptureCurrent,
  isPatchReviewOperationCaptureCurrent,
  isRevisionPatchExportCaptureCurrent,
  isStashPatchExportCaptureCurrent,
  openPatchReviewWorkflow,
  isPatchReviewOperationGenerationCurrent,
  nextPatchExportGeneration,
  nextPatchReviewMutationGeneration,
  nextPatchReviewOperationGeneration,
  resumePatchReviewWorkflow,
  resolvePatchCropConflict,
  resolvePatchChannelGainsConflict,
  resolvePatchLevelsConflict,
  resolvePatchResizeConflict,
  resolvePatchScalarConflict,
  validatePatchEditContext,
} from './patch-review-workflow';
import { captureEditorState } from './verified-editor-state';
import { MAX_IMAGE_EDGE, MAX_IMAGE_PIXELS } from './source-integrity';

const SOURCE_HASH = `sha256:${'6'.repeat(64)}` as const;

const makePatch = (baseEdits: EditSettings, targetEdits: EditSettings) =>
  createImageVcEditPatch({
    format: IMAGEVC_EDIT_PATCH_FORMAT,
    version: IMAGEVC_EDIT_PATCH_VERSION,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
    sourceHash: SOURCE_HASH,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    revisionIdentityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits,
    targetEdits,
    origin: {
      kind: 'imported',
      revisionId: null,
      parentRevisionId: null,
      snapshotId: null,
      message: null,
      createdAt: null,
      invertedFromPatchId: null,
    },
  });

describe('patch review workflow', () => {
  it('captures generation/source/head/working edits and blocks stale application', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'workflow.png',
      now: Date.parse('2026-08-11T16:00:00.000Z'),
    });
    const patch = await createImageVcEditPatch({
      format: IMAGEVC_EDIT_PATCH_FORMAT,
      version: IMAGEVC_EDIT_PATCH_VERSION,
      identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
      sourceHash: SOURCE_HASH,
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      revisionIdentityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      baseEdits: { ...DEFAULT_EDITS },
      targetEdits: { ...DEFAULT_EDITS, brightness: 120 },
      origin: {
        kind: 'imported',
        revisionId: null,
        parentRevisionId: null,
        snapshotId: null,
        message: null,
        createdAt: null,
        invertedFromPatchId: null,
      },
    });
    const context = {
      projectGeneration: 1,
      sourceHash: SOURCE_HASH,
      sourceWidth: 4,
      sourceHeight: 3,
      repository,
      workingEdits: { ...DEFAULT_EDITS, brightness: 80 },
      pendingMerge: false,
    };
    let state = await openPatchReviewWorkflow(context, patch, 1);
    expect(state.restored.unresolvedCount).toBe(1);
    expect(canApplyPatchReview(state, context)).toBe(false);
    state = await resolvePatchScalarConflict(state, context, 'brightness', 'target');
    expect(canApplyPatchReview(state, context)).toBe(true);
    await expect(applyPatchReviewWorkflow(state, context)).resolves.toMatchObject({
      brightness: 120,
    });
    await expect(
      applyPatchReviewWorkflow(state, { ...context, projectGeneration: 2 }),
    ).rejects.toThrow(/generation/i);
    await expect(
      applyPatchReviewWorkflow(state, {
        ...context,
        workingEdits: { ...context.workingEdits, hue: 1 },
      }),
    ).rejects.toThrow(/working edits/i);
  });

  it('rejects out-of-bounds base and target crops before publishing a review', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'crop.png',
      now: Date.parse('2026-08-11T16:00:00.000Z'),
    });
    const context = {
      projectGeneration: 1,
      sourceHash: SOURCE_HASH,
      sourceWidth: 4,
      sourceHeight: 3,
      repository,
      workingEdits: { ...DEFAULT_EDITS },
      pendingMerge: false,
    };
    const invalidCrop = {
      ...DEFAULT_EDITS,
      cropEnabled: 1 as const,
      cropX: 3,
      cropY: 0,
      cropWidth: 2,
      cropHeight: 3,
    };
    await expect(
      openPatchReviewWorkflow(context, await makePatch(invalidCrop, { ...DEFAULT_EDITS }), 1),
    ).rejects.toThrow(/source dimensions/i);
    await expect(
      openPatchReviewWorkflow(context, await makePatch({ ...DEFAULT_EDITS }, invalidCrop), 1),
    ).rejects.toThrow(/source dimensions/i);
    expect(context.workingEdits).toEqual(DEFAULT_EDITS);
  });

  it('validates custom crop resolutions and revalidates resolved edits on apply', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'crop.png',
      now: Date.parse('2026-08-11T16:00:00.000Z'),
    });
    const context = {
      projectGeneration: 1,
      sourceHash: SOURCE_HASH,
      sourceWidth: 4,
      sourceHeight: 3,
      repository,
      workingEdits: {
        ...DEFAULT_EDITS,
        cropEnabled: 1 as const,
        cropX: 0,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 3,
      },
      pendingMerge: false,
    };
    const patch = await makePatch(
      { ...DEFAULT_EDITS },
      {
        ...DEFAULT_EDITS,
        cropEnabled: 1,
        cropX: 1,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 3,
      },
    );
    const state = await openPatchReviewWorkflow(context, patch, 1);
    await expect(resolvePatchCropConflict(state, context, 'current')).resolves.toMatchObject({
      status: 'reviewing',
    });
    await expect(resolvePatchCropConflict(state, context, 'target')).resolves.toMatchObject({
      status: 'reviewing',
    });
    await expect(
      resolvePatchCropConflict(state, context, 'custom', {
        cropEnabled: 1,
        cropX: 3,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 3,
      }),
    ).rejects.toThrow(/source dimensions/i);
    const valid = await resolvePatchCropConflict(state, context, 'custom', {
      cropEnabled: 1,
      cropX: 3,
      cropY: 2,
      cropWidth: 1,
      cropHeight: 1,
    });
    await expect(applyPatchReviewWorkflow(valid, context)).resolves.toMatchObject({
      cropX: 3,
      cropY: 2,
      cropWidth: 1,
      cropHeight: 1,
    });
    const tampered = structuredClone(valid);
    tampered.restored.pendingPatch.cropResolution = {
      choice: 'custom',
      value: {
        cropEnabled: 1,
        cropX: 3,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 3,
      },
    };
    await expect(applyPatchReviewWorkflow(tampered, context)).rejects.toThrow(/source dimensions/i);
  });

  it('stales dimension changes and advances operation generations safely', async () => {
    expect(nextPatchReviewOperationGeneration(0)).toEqual({ status: 'advanced', generation: 1 });
    expect(isPatchReviewOperationGenerationCurrent(2, 2)).toBe(true);
    expect(isPatchReviewOperationGenerationCurrent(1, 2)).toBe(false);
    expect(nextPatchReviewOperationGeneration(Number.MAX_SAFE_INTEGER)).toEqual({
      status: 'exhausted',
    });
    expect(nextPatchReviewOperationGeneration(null)).toEqual({ status: 'exhausted' });
    expect(nextPatchReviewOperationGeneration(-1)).toEqual({ status: 'exhausted' });
    expect(nextPatchReviewOperationGeneration(1.5)).toEqual({ status: 'exhausted' });
    expect(isPatchReviewOperationGenerationCurrent(Number.MAX_SAFE_INTEGER, null)).toBe(false);
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'dimensions.png',
      now: Date.parse('2026-08-11T16:00:00.000Z'),
    });
    const patch = await makePatch({ ...DEFAULT_EDITS }, { ...DEFAULT_EDITS, brightness: 110 });
    const context = {
      projectGeneration: 1,
      sourceHash: SOURCE_HASH,
      sourceWidth: 4,
      sourceHeight: 3,
      repository,
      workingEdits: { ...DEFAULT_EDITS },
      pendingMerge: false,
    };
    const state = await openPatchReviewWorkflow(context, patch, 1);
    expect(canApplyPatchReview(state, { ...context, sourceWidth: 5 })).toBe(false);
    expect(canApplyPatchReview(state, { ...context, sourceHeight: 4 })).toBe(false);
  });

  it('keeps the operation generation stable while resolving conflicts', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'generation.png',
      now: Date.parse('2026-08-11T16:00:00.000Z'),
    });
    const context = {
      projectGeneration: 1,
      sourceHash: SOURCE_HASH,
      sourceWidth: 4,
      sourceHeight: 3,
      repository,
      workingEdits: { ...DEFAULT_EDITS, brightness: 90 },
      pendingMerge: false,
    };
    const state = await openPatchReviewWorkflow(
      context,
      await makePatch({ ...DEFAULT_EDITS }, { ...DEFAULT_EDITS, brightness: 110 }),
      12,
    );

    const resolved = await resolvePatchScalarConflict(state, context, 'brightness', 'target');

    expect(resolved.generationToken).toBe(12);
  });

  it('preserves current manual messages except when a current review applies a suggestion', () => {
    const cherryPick = capturePatchReviewCommitMessage('draft', 'Cherry-pick abc', 2);
    expect(commitMessageAfterPatchCancel(cherryPick, 2, 'visible')).toBe('visible');
    expect(commitMessageAfterPatchApply(cherryPick, 2, 'visible')).toBe('Cherry-pick abc');
    const imported = capturePatchReviewCommitMessage('draft', null, 3);
    expect(commitMessageAfterPatchApply(imported, 3, 'visible')).toBe('visible');
    expect(commitMessageAfterPatchApply(cherryPick, 3, 'visible')).toBe('visible');
    expect(commitMessageAfterPatchCancel(null, 3, '')).toBe('');
    expect(commitMessageAfterPatchCancel(cherryPick, 99, 'newer manual')).toBe('newer manual');
    expect(cancelPatchReviewWorkflow()).toEqual({ status: 'closed' });
  });

  it('uses the decoded browser source boundary without mutating context or edits', () => {
    const edits = { ...DEFAULT_EDITS };
    const context = { sourceWidth: 4, sourceHeight: 3 };
    const beforeEdits = structuredClone(edits);
    const beforeContext = structuredClone(context);
    expect(() => validatePatchEditContext(context, edits, 'Valid edits')).not.toThrow();
    expect(() =>
      validatePatchEditContext(
        { sourceWidth: MAX_IMAGE_EDGE, sourceHeight: MAX_IMAGE_PIXELS / MAX_IMAGE_EDGE },
        edits,
        'Maximum edits',
      ),
    ).not.toThrow();
    expect(() =>
      validatePatchEditContext(
        { sourceWidth: MAX_IMAGE_EDGE + 1, sourceHeight: 1 },
        edits,
        'Oversized edge edits',
      ),
    ).toThrow(/edge limit/i);
    expect(() =>
      validatePatchEditContext(
        { sourceWidth: MAX_IMAGE_EDGE - 1, sourceHeight: 4097 },
        edits,
        'Oversized pixel edits',
      ),
    ).toThrow(/pixel count/i);
    for (const sourceWidth of [Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 1.5, 0, -1]) {
      expect(() =>
        validatePatchEditContext({ sourceWidth, sourceHeight: 3 }, edits, 'Invalid edits'),
      ).toThrow();
    }
    expect(edits).toEqual(beforeEdits);
    expect(context).toEqual(beforeContext);
  });

  it('directly validates every persisted crop choice during resume', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'persisted-crop.png',
      now: Date.parse('2026-08-11T16:00:00.000Z'),
    });
    const context = {
      projectGeneration: 1,
      sourceHash: SOURCE_HASH,
      sourceWidth: 4,
      sourceHeight: 3,
      repository,
      workingEdits: {
        ...DEFAULT_EDITS,
        cropEnabled: 1 as const,
        cropX: 0,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 3,
      },
      pendingMerge: false,
    };
    const opened = await openPatchReviewWorkflow(
      context,
      await makePatch(
        { ...DEFAULT_EDITS },
        {
          ...DEFAULT_EDITS,
          cropEnabled: 1,
          cropX: 1,
          cropY: 0,
          cropWidth: 2,
          cropHeight: 3,
        },
      ),
      7,
    );
    const contextBeforeResume = structuredClone(context);
    const onePixel = await resolvePatchCropConflict(opened, context, 'custom', {
      cropEnabled: 1,
      cropX: 3,
      cropY: 2,
      cropWidth: 1,
      cropHeight: 1,
    });
    const before = structuredClone(onePixel.restored);
    expect(resumePatchReviewWorkflow(context, onePixel.restored, 8)).toMatchObject({
      restored: { resolvedWorkingEdits: { cropX: 3, cropY: 2, cropWidth: 1, cropHeight: 1 } },
    });
    expect(onePixel.restored).toEqual(before);

    for (const choice of ['current', 'target'] as const) {
      const resolved = await resolvePatchCropConflict(opened, context, choice);
      expect(() => resumePatchReviewWorkflow(context, resolved.restored, 9)).not.toThrow();
    }

    const inconsistent = structuredClone(onePixel.restored);
    inconsistent.pendingPatch.cropResolution = {
      choice: 'custom',
      value: {
        cropEnabled: 1,
        cropX: 3,
        cropY: 0,
        cropWidth: 2,
        cropHeight: 3,
      },
    };
    inconsistent.resolvedWorkingEdits = { ...DEFAULT_EDITS };
    const inconsistentBefore = structuredClone(inconsistent);
    expect(() => resumePatchReviewWorkflow(context, inconsistent, 10)).toThrow(
      /source dimensions/i,
    );
    expect(inconsistent).toEqual(inconsistentBefore);
    expect(context).toEqual(contextBeforeResume);
  });

  it('fails patch operation freshness closed for message, stash, object, and generation changes', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'freshness.png',
      now: Date.parse('2026-08-11T16:00:00.000Z'),
    });
    const editor = captureEditorState(1, 'freshness.png', null, SOURCE_HASH, repository, {
      ...DEFAULT_EDITS,
    });
    const stashes: object[] = [];
    const capture = capturePatchReviewOperation(4, editor, 'exact message', stashes);
    expect(isPatchReviewOperationCaptureCurrent(capture, 4, true, 'exact message', stashes)).toBe(
      true,
    );
    expect(isPatchReviewOperationCaptureCurrent(capture, 5, true, 'exact message', stashes)).toBe(
      false,
    );
    expect(isPatchReviewOperationCaptureCurrent(capture, 4, false, 'exact message', stashes)).toBe(
      false,
    );
    expect(isPatchReviewOperationCaptureCurrent(capture, 4, true, 'new message', stashes)).toBe(
      false,
    );
    expect(isPatchReviewOperationCaptureCurrent(capture, 4, true, 'exact message', [])).toBe(false);
    expect(
      isPatchReviewOperationCaptureCurrent(capture, 4, true, 'exact message', stashes, false),
    ).toBe(false);
    expect(
      isPatchReviewOperationCaptureCurrent(capture, null, true, 'exact message', stashes),
    ).toBe(false);
    const published: string[] = [];
    const publishIfCurrent = (outcome: 'success' | 'failure', generation: number | null) => {
      if (
        isPatchReviewOperationCaptureCurrent(capture, generation, true, 'exact message', stashes)
      ) {
        published.push(outcome);
      }
    };
    publishIfCurrent('success', 5);
    publishIfCurrent('failure', null);
    expect(published).toEqual([]);
    const revisionOperation = capturePatchReviewOperation(10, editor, 'exact message');
    const importedOperation = capturePatchReviewOperation(11, editor, 'exact message');
    expect(
      isPatchReviewOperationCaptureCurrent(
        revisionOperation,
        importedOperation.generation,
        true,
        'exact message',
      ),
    ).toBe(false);
    const stashOperation = capturePatchReviewOperation(12, editor, 'exact message', stashes);
    expect(
      isPatchReviewOperationCaptureCurrent(
        importedOperation,
        stashOperation.generation,
        true,
        'exact message',
      ),
    ).toBe(false);
    expect(
      isPatchReviewOperationCaptureCurrent(
        stashOperation,
        stashOperation.generation,
        true,
        'exact message',
        stashes,
      ),
    ).toBe(true);
    expect(capture.commitMessage).toBe('exact message');
    expect(capture.editorState).toEqual(editor);
  });

  it('serializes review mutations so the newest scalar and grouped request wins', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'mutation-order.png',
      now: Date.parse('2026-08-12T01:00:00.000Z'),
    });
    const workingEdits = {
      ...DEFAULT_EDITS,
      brightness: 80,
      cropEnabled: 1 as const,
      cropX: 0,
      cropY: 0,
      cropWidth: 4,
      cropHeight: 6,
      resizeEnabled: 1 as const,
      resizeWidth: 8,
      resizeHeight: 6,
      levelsEnabled: 1 as const,
      inputBlack: 5,
      inputWhite: 240,
      outputBlack: 0,
      outputWhite: 255,
      channelGainsEnabled: 1 as const,
      redGain: 90,
      greenGain: 100,
      blueGain: 110,
    };
    const context = {
      projectGeneration: 1,
      sourceHash: SOURCE_HASH,
      sourceWidth: 8,
      sourceHeight: 6,
      repository,
      workingEdits,
      pendingMerge: false,
    };
    const state = await openPatchReviewWorkflow(
      context,
      await makePatch(
        { ...DEFAULT_EDITS },
        {
          ...DEFAULT_EDITS,
          brightness: 120,
          cropEnabled: 1,
          cropX: 4,
          cropY: 0,
          cropWidth: 4,
          cropHeight: 6,
          resizeEnabled: 1,
          resizeWidth: 16,
          resizeHeight: 12,
          levelsEnabled: 1,
          inputBlack: 10,
          inputWhite: 245,
          outputBlack: 15,
          outputWhite: 235,
          channelGainsEnabled: 1,
          redGain: 120,
          greenGain: 80,
          blueGain: 105,
        },
      ),
      14,
    );
    const stateBefore = structuredClone(state);
    const contextBefore = structuredClone(context);

    const firstAdvance = nextPatchReviewMutationGeneration(0);
    const secondAdvance = nextPatchReviewMutationGeneration(
      firstAdvance.status === 'advanced' ? firstAdvance.generation : null,
    );
    expect(firstAdvance).toEqual({ status: 'advanced', generation: 1 });
    expect(secondAdvance).toEqual({ status: 'advanced', generation: 2 });
    expect(nextPatchReviewMutationGeneration(Number.MAX_SAFE_INTEGER)).toEqual({
      status: 'exhausted',
    });
    expect(canBeginPatchReviewApply(true)).toBe(false);
    expect(canBeginPatchReviewApply(false)).toBe(true);

    const scalarCurrent = await resolvePatchScalarConflict(state, context, 'brightness', 'current');
    const scalarTarget = await resolvePatchScalarConflict(state, context, 'brightness', 'target');
    const scalarFirst = capturePatchReviewMutation(1, state, 'manual');
    const scalarSecond = capturePatchReviewMutation(2, state, 'manual');
    expect(isPatchReviewMutationCaptureCurrent(scalarFirst, 2, state, 'manual')).toBe(false);
    expect(isPatchReviewMutationCaptureCurrent(scalarSecond, 2, state, 'manual')).toBe(true);
    expect(scalarCurrent.restored.resolvedWorkingEdits.brightness).toBe(80);
    expect(scalarTarget.restored.resolvedWorkingEdits.brightness).toBe(120);
    const scalarCustom = await resolvePatchScalarConflict(
      state,
      context,
      'brightness',
      'custom',
      105,
    );
    const scalarTargetFirst = capturePatchReviewMutation(7, state, 'manual');
    const scalarCustomSecond = capturePatchReviewMutation(8, state, 'manual');
    expect(isPatchReviewMutationCaptureCurrent(scalarTargetFirst, 8, state, 'manual')).toBe(false);
    expect(isPatchReviewMutationCaptureCurrent(scalarCustomSecond, 8, state, 'manual')).toBe(true);
    expect(scalarCustom.restored.resolvedWorkingEdits.brightness).toBe(105);

    const cropCurrent = await resolvePatchCropConflict(state, context, 'current');
    const cropTarget = await resolvePatchCropConflict(state, context, 'target');
    const cropFirst = capturePatchReviewMutation(3, state, 'manual');
    const cropSecond = capturePatchReviewMutation(4, state, 'manual');
    expect(isPatchReviewMutationCaptureCurrent(cropFirst, 4, state, 'manual')).toBe(false);
    expect(isPatchReviewMutationCaptureCurrent(cropSecond, 4, state, 'manual')).toBe(true);
    expect(cropCurrent.restored.resolvedWorkingEdits.cropX).toBe(0);
    expect(cropTarget.restored.resolvedWorkingEdits.cropX).toBe(4);

    const resizeCurrent = await resolvePatchResizeConflict(state, context, 'current');
    const resizeTarget = await resolvePatchResizeConflict(state, context, 'target');
    const resizeFirst = capturePatchReviewMutation(5, state, 'manual');
    const resizeSecond = capturePatchReviewMutation(6, state, 'manual');
    expect(isPatchReviewMutationCaptureCurrent(resizeFirst, 6, state, 'manual')).toBe(false);
    expect(isPatchReviewMutationCaptureCurrent(resizeSecond, 6, state, 'manual')).toBe(true);
    expect(resizeCurrent.restored.resolvedWorkingEdits.resizeWidth).toBe(8);
    expect(resizeTarget.restored.resolvedWorkingEdits.resizeWidth).toBe(16);

    const levelsCurrent = await resolvePatchLevelsConflict(state, context, 'current');
    const levelsTarget = await resolvePatchLevelsConflict(state, context, 'target');
    const levelsCustom = await resolvePatchLevelsConflict(state, context, 'custom', {
      levelsEnabled: 1,
      inputBlack: 20,
      inputWhite: 220,
      outputBlack: 10,
      outputWhite: 240,
    });
    expect(levelsCurrent.restored.resolvedWorkingEdits.inputBlack).toBe(5);
    expect(levelsTarget.restored.resolvedWorkingEdits.inputBlack).toBe(10);
    expect(levelsCustom.restored.resolvedWorkingEdits.inputBlack).toBe(20);

    const gainsCurrent = await resolvePatchChannelGainsConflict(state, context, 'current');
    const gainsTarget = await resolvePatchChannelGainsConflict(state, context, 'target');
    const gainsCustom = await resolvePatchChannelGainsConflict(state, context, 'custom', {
      channelGainsEnabled: 1,
      redGain: 75,
      greenGain: 125,
      blueGain: 100,
    });
    expect(gainsCurrent.restored.resolvedWorkingEdits.redGain).toBe(90);
    expect(gainsTarget.restored.resolvedWorkingEdits.redGain).toBe(120);
    expect(gainsCustom.restored.resolvedWorkingEdits.redGain).toBe(75);

    expect(isPatchReviewMutationCaptureCurrent(resizeSecond, 7, state, 'manual')).toBe(false);
    expect(isPatchReviewMutationCaptureCurrent(resizeSecond, null, state, 'manual')).toBe(false);
    expect(isPatchReviewMutationCaptureCurrent(resizeSecond, 6, null, 'manual')).toBe(false);
    expect(isPatchReviewMutationCaptureCurrent(resizeSecond, 6, state, 'new manual')).toBe(false);
    expect(state).toEqual(stateBefore);
    expect(context).toEqual(contextBefore);
  });

  it('keeps asynchronous export freshness independent from review and mutation generations', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'exports.png',
      now: Date.parse('2026-08-12T01:05:00.000Z'),
    });
    const editor = captureEditorState(1, 'exports.png', null, SOURCE_HASH, repository, {
      ...DEFAULT_EDITS,
    });
    const revisionId = repository.branches[repository.currentBranch]!;
    const stashes: object[] = [];
    const reviewGeneration = 9;
    const mutationGeneration = 4;
    const messageContext = capturePatchReviewCommitMessage('manual', 'suggested', reviewGeneration);
    const first = nextPatchExportGeneration(0);
    const second = nextPatchExportGeneration(first.status === 'advanced' ? first.generation : null);
    expect(first).toEqual({ status: 'advanced', generation: 1 });
    expect(second).toEqual({ status: 'advanced', generation: 2 });
    expect(reviewGeneration).toBe(9);
    expect(mutationGeneration).toBe(4);
    expect(messageContext).toEqual({ previous: 'manual', suggested: 'suggested', generation: 9 });

    const revisionExport = captureRevisionPatchExport(1, editor, revisionId);
    expect(isRevisionPatchExportCaptureCurrent(revisionExport, 1, true, revisionId, true)).toBe(
      true,
    );
    expect(isRevisionPatchExportCaptureCurrent(revisionExport, 2, true, revisionId, true)).toBe(
      false,
    );
    expect(isRevisionPatchExportCaptureCurrent(revisionExport, 1, false, revisionId, true)).toBe(
      false,
    );
    expect(isRevisionPatchExportCaptureCurrent(revisionExport, 1, true, revisionId, false)).toBe(
      false,
    );

    const stashExport = captureStashPatchExport(2, editor, stashes, 'stash-1');
    expect(isStashPatchExportCaptureCurrent(stashExport, 2, true, stashes, 'stash-1', true)).toBe(
      true,
    );
    expect(isStashPatchExportCaptureCurrent(stashExport, 3, true, stashes, 'stash-1', true)).toBe(
      false,
    );
    expect(isStashPatchExportCaptureCurrent(stashExport, 2, true, [], 'stash-1', true)).toBe(false);
    expect(isStashPatchExportCaptureCurrent(stashExport, 2, true, stashes, 'stash-1', false)).toBe(
      false,
    );
    expect(isRevisionPatchExportCaptureCurrent(revisionExport, 1, true, revisionId, true)).toBe(
      true,
    );
    expect(commitMessageAfterPatchCancel(messageContext, reviewGeneration, 'new manual')).toBe(
      'new manual',
    );
    expect(commitMessageAfterPatchApply(null, reviewGeneration, 'new manual')).toBe('new manual');
  });
});
