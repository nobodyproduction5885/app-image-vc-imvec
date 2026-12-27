import {
  applyPendingImagePatchReview,
  createPendingImagePatchReview,
  editsEqual,
  previewImageVcEditPatch,
  restorePendingImagePatchReview,
  snapshotPendingImagePatchReview,
  validateEditSettingsForFrame,
  type CropEditSettings,
  type ChannelGainsEditSettings,
  type EditSettings,
  type ImagePatchResolutionChoice,
  type ImageVcEditPatch,
  type LevelsEditSettings,
  type PendingImagePatchReview,
  type ResizeEditSettings,
  type RestoredPendingImagePatchReview,
  type ScalarEditSettingKey,
  type VerifiedImageRepositoryState,
  type VerifiedRepositoryDependencies,
} from './verified-editor-model';
import { validateDecodedImageDimensions, type SourceHash } from './source-integrity';
import type { CapturedEditorState } from './verified-editor-state';

export interface PatchReviewProjectContext {
  projectGeneration: number;
  sourceHash: SourceHash;
  sourceWidth: number;
  sourceHeight: number;
  repository: VerifiedImageRepositoryState;
  workingEdits: EditSettings;
  pendingMerge: boolean;
}

export interface ClosedPatchReviewWorkflow {
  status: 'closed';
}

export interface ReviewingPatchReviewWorkflow {
  status: 'reviewing';
  projectGeneration: number;
  sourceHash: SourceHash;
  sourceWidth: number;
  sourceHeight: number;
  currentBranch: string;
  currentRevisionId: string;
  capturedWorkingEdits: EditSettings;
  generationToken: number;
  restored: RestoredPendingImagePatchReview;
}

export interface ErrorPatchReviewWorkflow {
  status: 'error';
  message: string;
  generationToken: number;
}

export type PatchReviewWorkflowState =
  | ClosedPatchReviewWorkflow
  | ReviewingPatchReviewWorkflow
  | ErrorPatchReviewWorkflow;

const copyEdits = (edits: EditSettings): EditSettings => ({ ...edits });

export const validatePatchEditContext = (
  context: Pick<PatchReviewProjectContext, 'sourceWidth' | 'sourceHeight'>,
  edits: EditSettings,
  label: string,
): void => {
  const { width, height } = validateDecodedImageDimensions(
    context.sourceWidth,
    context.sourceHeight,
  );
  try {
    validateEditSettingsForFrame(edits, width, height);
  } catch (cause) {
    throw new Error(`${label} are incompatible with the current source dimensions.`, { cause });
  }
};

export type PatchReviewOperationGeneration = number | null;

export type PatchReviewOperationGenerationAdvance =
  | { status: 'advanced'; generation: number }
  | { status: 'exhausted' };

export const nextPatchReviewOperationGeneration = (
  current: PatchReviewOperationGeneration,
): PatchReviewOperationGenerationAdvance => {
  if (
    current === null ||
    !Number.isSafeInteger(current) ||
    current < 0 ||
    current >= Number.MAX_SAFE_INTEGER
  ) {
    return { status: 'exhausted' };
  }
  return { status: 'advanced', generation: current + 1 };
};

export const isPatchReviewOperationGenerationCurrent = (
  expected: number,
  current: PatchReviewOperationGeneration,
): boolean => current !== null && Number.isSafeInteger(expected) && expected === current;

export interface PatchReviewOperationCapture {
  generation: number;
  editorState: CapturedEditorState;
  commitMessage: string;
  stashCollectionIdentity: object | null;
}

export const capturePatchReviewOperation = (
  generation: number,
  editorState: CapturedEditorState,
  commitMessage: string,
  stashCollectionIdentity: object | null = null,
): PatchReviewOperationCapture => ({
  generation,
  editorState,
  commitMessage,
  stashCollectionIdentity,
});

export const isPatchReviewOperationCaptureCurrent = (
  capture: PatchReviewOperationCapture,
  currentGeneration: PatchReviewOperationGeneration,
  editorStateIsCurrent: boolean,
  currentCommitMessage: string,
  currentStashCollectionIdentity: object | null = null,
  selectedObjectStillExists = true,
): boolean =>
  isPatchReviewOperationGenerationCurrent(capture.generation, currentGeneration) &&
  editorStateIsCurrent &&
  capture.commitMessage === currentCommitMessage &&
  (capture.stashCollectionIdentity === null ||
    capture.stashCollectionIdentity === currentStashCollectionIdentity) &&
  selectedObjectStillExists;

export type PatchReviewMutationGeneration = number | null;

export interface PatchReviewMutationCapture {
  generation: number;
  reviewGeneration: number;
  pendingPatchIdentity: string;
  commitMessage: string;
}

export const nextPatchReviewMutationGeneration = (
  current: PatchReviewMutationGeneration,
): PatchReviewOperationGenerationAdvance => nextPatchReviewOperationGeneration(current);

export const canBeginPatchReviewApply = (mutationActive: boolean): boolean => !mutationActive;

export const pendingPatchReviewIdentity = (pendingPatch: PendingImagePatchReview): string =>
  JSON.stringify(snapshotPendingImagePatchReview(pendingPatch));

export const capturePatchReviewMutation = (
  generation: number,
  state: ReviewingPatchReviewWorkflow,
  commitMessage: string,
): PatchReviewMutationCapture => ({
  generation,
  reviewGeneration: state.generationToken,
  pendingPatchIdentity: pendingPatchReviewIdentity(state.restored.pendingPatch),
  commitMessage,
});

export const isPatchReviewMutationCaptureCurrent = (
  capture: PatchReviewMutationCapture,
  currentMutationGeneration: PatchReviewMutationGeneration,
  currentReview: ReviewingPatchReviewWorkflow | null,
  currentCommitMessage: string,
): boolean =>
  isPatchReviewOperationGenerationCurrent(capture.generation, currentMutationGeneration) &&
  currentReview !== null &&
  capture.reviewGeneration === currentReview.generationToken &&
  capture.pendingPatchIdentity ===
    pendingPatchReviewIdentity(currentReview.restored.pendingPatch) &&
  capture.commitMessage === currentCommitMessage;

export type PatchExportGeneration = number | null;

export interface RevisionPatchExportCapture {
  generation: number;
  editorState: CapturedEditorState;
  revisionId: string;
}

export interface StashPatchExportCapture {
  generation: number;
  editorState: CapturedEditorState;
  stashCollectionIdentity: object;
  stashId: string;
}

export const nextPatchExportGeneration = (
  current: PatchExportGeneration,
): PatchReviewOperationGenerationAdvance => nextPatchReviewOperationGeneration(current);

export const captureRevisionPatchExport = (
  generation: number,
  editorState: CapturedEditorState,
  revisionId: string,
): RevisionPatchExportCapture => ({ generation, editorState, revisionId });

export const captureStashPatchExport = (
  generation: number,
  editorState: CapturedEditorState,
  stashCollectionIdentity: object,
  stashId: string,
): StashPatchExportCapture => ({
  generation,
  editorState,
  stashCollectionIdentity,
  stashId,
});

export const isRevisionPatchExportCaptureCurrent = (
  capture: RevisionPatchExportCapture,
  currentGeneration: PatchExportGeneration,
  editorStateIsCurrent: boolean,
  selectedRevisionId: string,
  revisionStillExists: boolean,
): boolean =>
  isPatchReviewOperationGenerationCurrent(capture.generation, currentGeneration) &&
  editorStateIsCurrent &&
  capture.revisionId === selectedRevisionId &&
  revisionStillExists;

export const isStashPatchExportCaptureCurrent = (
  capture: StashPatchExportCapture,
  currentGeneration: PatchExportGeneration,
  editorStateIsCurrent: boolean,
  currentStashCollectionIdentity: object,
  selectedStashId: string,
  stashStillExists: boolean,
): boolean =>
  isPatchReviewOperationGenerationCurrent(capture.generation, currentGeneration) &&
  editorStateIsCurrent &&
  capture.stashCollectionIdentity === currentStashCollectionIdentity &&
  capture.stashId === selectedStashId &&
  stashStillExists;

export interface PatchReviewCommitMessageContext {
  previous: string;
  suggested: string | null;
  generation: number;
}

export const capturePatchReviewCommitMessage = (
  previous: string,
  suggested: string | null,
  generation: number,
): PatchReviewCommitMessageContext => ({ previous, suggested, generation });

export const commitMessageAfterPatchApply = (
  context: PatchReviewCommitMessageContext | null,
  generation: number,
  current: string,
): string =>
  context?.generation === generation && context.suggested !== null ? context.suggested : current;

export const commitMessageAfterPatchCancel = (
  _context: PatchReviewCommitMessageContext | null,
  _generation: number,
  current: string,
): string => current;

const reviewingState = (
  context: PatchReviewProjectContext,
  restored: RestoredPendingImagePatchReview,
  generationToken: number,
): ReviewingPatchReviewWorkflow => {
  const sourceDimensions = validateDecodedImageDimensions(
    context.sourceWidth,
    context.sourceHeight,
  );
  return {
    status: 'reviewing',
    projectGeneration: context.projectGeneration,
    sourceHash: context.sourceHash,
    sourceWidth: sourceDimensions.width,
    sourceHeight: sourceDimensions.height,
    currentBranch: context.repository.currentBranch,
    currentRevisionId: context.repository.branches[context.repository.currentBranch]!,
    capturedWorkingEdits: copyEdits(context.workingEdits),
    generationToken,
    restored: {
      ...restored,
      pendingPatch: snapshotPendingImagePatchReview(restored.pendingPatch),
      preview: previewImageVcEditPatch(restored.preview.patch, restored.preview.currentEdits),
      resolvedWorkingEdits: copyEdits(restored.resolvedWorkingEdits),
      unresolvedScalarConflicts: restored.unresolvedScalarConflicts.map((conflict) => ({
        ...conflict,
      })),
      unresolvedCropConflict: restored.unresolvedCropConflict
        ? {
            base: { ...restored.unresolvedCropConflict.base },
            current: { ...restored.unresolvedCropConflict.current },
            target: { ...restored.unresolvedCropConflict.target },
          }
        : null,
      unresolvedResizeConflict: restored.unresolvedResizeConflict
        ? {
            base: { ...restored.unresolvedResizeConflict.base },
            current: { ...restored.unresolvedResizeConflict.current },
            target: { ...restored.unresolvedResizeConflict.target },
          }
        : null,
      unresolvedLevelsConflict: restored.unresolvedLevelsConflict
        ? {
            base: { ...restored.unresolvedLevelsConflict.base },
            current: { ...restored.unresolvedLevelsConflict.current },
            target: { ...restored.unresolvedLevelsConflict.target },
          }
        : null,
      unresolvedChannelGainsConflict: restored.unresolvedChannelGainsConflict
        ? {
            base: { ...restored.unresolvedChannelGainsConflict.base },
            current: { ...restored.unresolvedChannelGainsConflict.current },
            target: { ...restored.unresolvedChannelGainsConflict.target },
          }
        : null,
    },
  };
};

const validatePersistedCropResolution = (
  context: PatchReviewProjectContext,
  pendingPatch: PendingImagePatchReview,
  capturedEdits: EditSettings,
): void => {
  if (!pendingPatch.cropResolution) return;
  validatePatchEditContext(
    context,
    { ...copyEdits(capturedEdits), ...pendingPatch.cropResolution.value },
    'Persisted patch crop resolution',
  );
};

const assertReviewCurrent = (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
): void => {
  if (state.projectGeneration !== context.projectGeneration) {
    throw new Error('Patch review is stale because the project generation changed.');
  }
  if (state.sourceHash !== context.sourceHash) {
    throw new Error('Patch review is stale because the source was replaced.');
  }
  if (state.sourceWidth !== context.sourceWidth || state.sourceHeight !== context.sourceHeight) {
    throw new Error('Patch review is stale because the source dimensions changed.');
  }
  if (
    state.currentBranch !== context.repository.currentBranch ||
    state.currentRevisionId !== context.repository.branches[context.repository.currentBranch]
  ) {
    throw new Error('Patch review is stale because the branch or HEAD changed.');
  }
  if (!editsEqual(state.capturedWorkingEdits, context.workingEdits)) {
    throw new Error('Patch review is stale because the working edits changed.');
  }
  if (context.pendingMerge) {
    throw new Error('Patch review cannot continue while a branch merge is pending.');
  }
};

export const closedPatchReviewWorkflow = (): ClosedPatchReviewWorkflow => ({ status: 'closed' });

export const resumePatchReviewWorkflow = (
  context: PatchReviewProjectContext,
  restored: RestoredPendingImagePatchReview,
  generationToken: number,
): ReviewingPatchReviewWorkflow => {
  validatePatchEditContext(context, restored.pendingPatch.patch.baseEdits, 'Patch base edits');
  validatePatchEditContext(context, restored.pendingPatch.patch.targetEdits, 'Patch target edits');
  validatePatchEditContext(context, context.workingEdits, 'Captured working edits');
  validatePersistedCropResolution(context, restored.pendingPatch, context.workingEdits);
  validatePatchEditContext(context, restored.resolvedWorkingEdits, 'Resolved patch edits');
  return reviewingState(context, restored, generationToken);
};

export const openPatchReviewWorkflow = async (
  context: PatchReviewProjectContext,
  patch: ImageVcEditPatch,
  generationToken: number,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ReviewingPatchReviewWorkflow> => {
  if (context.pendingMerge) {
    throw new Error('A patch review cannot be opened while a branch merge is pending.');
  }
  if (patch.sourceHash !== context.sourceHash) {
    throw new Error('The edit patch belongs to a different source image.');
  }
  validatePatchEditContext(context, patch.baseEdits, 'Patch base edits');
  validatePatchEditContext(context, patch.targetEdits, 'Patch target edits');
  validatePatchEditContext(context, context.workingEdits, 'Current working edits');
  const pending = await createPendingImagePatchReview(
    context.repository,
    context.workingEdits,
    patch,
    dependencies,
  );
  const restored = await restorePendingImagePatchReview(
    context.repository,
    context.workingEdits,
    pending,
    dependencies,
  );
  validatePatchEditContext(context, restored.resolvedWorkingEdits, 'Resolved patch edits');
  return reviewingState(context, restored, generationToken);
};

const refreshReview = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  pendingPatch: PendingImagePatchReview,
  dependencies: VerifiedRepositoryDependencies,
): Promise<ReviewingPatchReviewWorkflow> => {
  assertReviewCurrent(state, context);
  validatePatchEditContext(context, pendingPatch.patch.baseEdits, 'Patch base edits');
  validatePatchEditContext(context, pendingPatch.patch.targetEdits, 'Patch target edits');
  validatePatchEditContext(context, context.workingEdits, 'Current working edits');
  validatePersistedCropResolution(context, pendingPatch, context.workingEdits);
  const restored = await restorePendingImagePatchReview(
    context.repository,
    context.workingEdits,
    pendingPatch,
    dependencies,
  );
  validatePatchEditContext(context, restored.resolvedWorkingEdits, 'Resolved patch edits');
  return reviewingState(context, restored, state.generationToken);
};

export const resolvePatchScalarConflict = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  key: ScalarEditSettingKey,
  choice: ImagePatchResolutionChoice,
  customValue?: number,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ReviewingPatchReviewWorkflow> => {
  const conflict = state.restored.preview.scalarConflicts.find((entry) => entry.key === key);
  if (!conflict) throw new Error(`Patch scalar ${key} is not conflicted.`);
  const value =
    choice === 'current' ? conflict.current : choice === 'target' ? conflict.target : customValue;
  if (value === undefined) throw new Error(`Custom patch resolution for ${key} requires a value.`);
  const pending = snapshotPendingImagePatchReview(state.restored.pendingPatch);
  pending.scalarResolutions[key] = { choice, value };
  return refreshReview(state, context, pending, dependencies);
};

export const resolvePatchCropConflict = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  choice: ImagePatchResolutionChoice,
  customValue?: CropEditSettings,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ReviewingPatchReviewWorkflow> => {
  const conflict = state.restored.preview.cropConflict;
  if (!conflict) throw new Error('The patch crop group is not conflicted.');
  const value =
    choice === 'current' ? conflict.current : choice === 'target' ? conflict.target : customValue;
  if (!value) throw new Error('A custom patch crop resolution requires one complete tuple.');
  const pending = snapshotPendingImagePatchReview(state.restored.pendingPatch);
  pending.cropResolution = { choice, value: { ...value } };
  return refreshReview(state, context, pending, dependencies);
};

export const resolvePatchResizeConflict = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  choice: ImagePatchResolutionChoice,
  customValue?: ResizeEditSettings,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ReviewingPatchReviewWorkflow> => {
  const conflict = state.restored.preview.resizeConflict;
  if (!conflict) throw new Error('The patch resize group is not conflicted.');
  const value =
    choice === 'current' ? conflict.current : choice === 'target' ? conflict.target : customValue;
  if (!value) throw new Error('A custom patch resize resolution requires one complete tuple.');
  const pending = snapshotPendingImagePatchReview(state.restored.pendingPatch);
  pending.resizeResolution = { choice, value: { ...value } };
  return refreshReview(state, context, pending, dependencies);
};

export const resolvePatchLevelsConflict = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  choice: ImagePatchResolutionChoice,
  customValue?: LevelsEditSettings,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ReviewingPatchReviewWorkflow> => {
  const conflict = state.restored.preview.levelsConflict;
  if (!conflict) throw new Error('The patch levels group is not conflicted.');
  const value =
    choice === 'current' ? conflict.current : choice === 'target' ? conflict.target : customValue;
  if (!value) throw new Error('A custom patch levels resolution requires one complete tuple.');
  const pending = snapshotPendingImagePatchReview(state.restored.pendingPatch);
  pending.levelsResolution = { choice, value: { ...value } };
  return refreshReview(state, context, pending, dependencies);
};

export const resolvePatchChannelGainsConflict = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  choice: ImagePatchResolutionChoice,
  customValue?: ChannelGainsEditSettings,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ReviewingPatchReviewWorkflow> => {
  const conflict = state.restored.preview.channelGainsConflict;
  if (!conflict) throw new Error('The patch channel-gains group is not conflicted.');
  const value =
    choice === 'current' ? conflict.current : choice === 'target' ? conflict.target : customValue;
  if (!value) {
    throw new Error('A custom patch channel-gains resolution requires one complete tuple.');
  }
  const pending = snapshotPendingImagePatchReview(state.restored.pendingPatch);
  pending.channelGainsResolution = { choice, value: { ...value } };
  return refreshReview(state, context, pending, dependencies);
};

export const clearPatchResolution = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  group: ScalarEditSettingKey | 'crop' | 'resize' | 'levels' | 'channelGains',
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ReviewingPatchReviewWorkflow> => {
  const pending = snapshotPendingImagePatchReview(state.restored.pendingPatch);
  if (group === 'crop') pending.cropResolution = null;
  else if (group === 'resize') pending.resizeResolution = null;
  else if (group === 'levels') pending.levelsResolution = null;
  else if (group === 'channelGains') pending.channelGainsResolution = null;
  else delete pending.scalarResolutions[group];
  return refreshReview(state, context, pending, dependencies);
};

export const patchReviewUnresolvedCount = (state: ReviewingPatchReviewWorkflow): number =>
  state.restored.unresolvedCount;

export const canApplyPatchReview = (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
): boolean => {
  try {
    assertReviewCurrent(state, context);
    return (
      state.restored.unresolvedCount === 0 &&
      !state.restored.preview.noOp &&
      !state.restored.preview.alreadyApplied
    );
  } catch {
    return false;
  }
};

export const applyPatchReviewWorkflow = async (
  state: ReviewingPatchReviewWorkflow,
  context: PatchReviewProjectContext,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<EditSettings> => {
  assertReviewCurrent(state, context);
  validatePersistedCropResolution(context, state.restored.pendingPatch, context.workingEdits);
  const resolved = await applyPendingImagePatchReview(
    context.repository,
    context.workingEdits,
    state.restored.pendingPatch,
    dependencies,
  );
  validatePatchEditContext(context, resolved, 'Resolved patch edits');
  return resolved;
};

export const cancelPatchReviewWorkflow = (): ClosedPatchReviewWorkflow => ({ status: 'closed' });

export const patchReviewError = (
  error: unknown,
  generationToken: number,
): ErrorPatchReviewWorkflow => ({
  status: 'error',
  message: error instanceof Error ? error.message : 'Patch review failed.',
  generationToken,
});
