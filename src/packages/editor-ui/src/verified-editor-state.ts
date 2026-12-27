import {
  channelGainsEditSettingsEqual,
  cropEditSettingsEqual,
  editsEqual,
  getVerifiedCurrentSnapshot,
  levelsEditSettingsEqual,
  snapshotPendingImagePatchReview,
  snapshotVerifiedImageStash,
  type EditSettings,
  type PendingImagePatchReview,
  type RestoredPendingImagePatchReview,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageMergePreview,
  type VerifiedImageRepositoryState,
  type VerifiedPendingImageMerge,
  type VerifiedImageStash,
} from './verified-editor-model';
import type {
  CreateVerifiedProjectFileInput,
  ParsedVerifiedImageProjectFile,
} from './verified-project-file';
import type { ImageInfo } from './image-canvas';
import type { SourceHash } from './source-integrity';

export type HistoryOperation =
  | 'commit'
  | 'merge'
  | 'new-source'
  | 'project-import'
  | 'project-export'
  | 'bundle-import'
  | 'bundle-export'
  | 'patch-import'
  | 'patch-export'
  | null;

export const historyOperationLocksWorkingEdits = (operation: HistoryOperation): boolean =>
  operation !== null &&
  operation !== 'commit' &&
  operation !== 'merge' &&
  operation !== 'project-export' &&
  operation !== 'bundle-export' &&
  operation !== 'patch-export';

export interface ValidatedVerifiedReplacement {
  sourceName: string;
  sourceDataUrl: string;
  sourceHash: SourceHash;
  repository: VerifiedImageRepositoryState;
  workingEdits: EditSettings;
  imageInfo: ImageInfo;
  mergeBranch: string;
  mergePreview: VerifiedImageMergePreview | null;
  pendingMerge: VerifiedPendingImageMerge | null;
  pendingPatch: PendingImagePatchReview | null;
  stashes: VerifiedImageStash[];
  restoredPendingPatch: RestoredPendingImagePatchReview | null;
  commitMessage: string;
  notice: string;
}

export interface CapturedEditorState {
  projectGeneration: number;
  sourceName: string;
  sourceDataUrl: string | null;
  sourceHash: SourceHash | null;
  currentBranch: string | null;
  headRevisionId: RevisionId | null;
  workingEdits: EditSettings;
  pendingMerge: VerifiedPendingImageMerge | null;
  pendingPatch: PendingImagePatchReview | null;
}

export interface VerifiedIdPresentation {
  visible: string;
  title: string;
  ariaLabel: string;
}

const copyEdits = (edits: EditSettings): EditSettings => ({ ...edits });

const copyPendingMerge = (
  pendingMerge: VerifiedPendingImageMerge | null | undefined,
): VerifiedPendingImageMerge | undefined =>
  pendingMerge
    ? {
        ...pendingMerge,
        resolutions: Object.fromEntries(
          Object.entries(pendingMerge.resolutions).map(([key, resolution]) => [
            key,
            resolution ? { ...resolution } : resolution,
          ]),
        ) as VerifiedPendingImageMerge['resolutions'],
        cropResolution: pendingMerge.cropResolution
          ? {
              choice: pendingMerge.cropResolution.choice,
              value: { ...pendingMerge.cropResolution.value },
            }
          : null,
        resizeResolution: pendingMerge.resizeResolution
          ? {
              choice: pendingMerge.resizeResolution.choice,
              value: { ...pendingMerge.resizeResolution.value },
            }
          : null,
        levelsResolution: pendingMerge.levelsResolution
          ? {
              choice: pendingMerge.levelsResolution.choice,
              value: { ...pendingMerge.levelsResolution.value },
            }
          : null,
        channelGainsResolution: pendingMerge.channelGainsResolution
          ? {
              choice: pendingMerge.channelGainsResolution.choice,
              value: { ...pendingMerge.channelGainsResolution.value },
            }
          : null,
      }
    : undefined;

const copyPendingPatch = (
  pendingPatch: PendingImagePatchReview | null | undefined,
): PendingImagePatchReview | undefined =>
  pendingPatch ? snapshotPendingImagePatchReview(pendingPatch) : undefined;

const copyStashes = (stashes: readonly VerifiedImageStash[]): VerifiedImageStash[] =>
  stashes.map(snapshotVerifiedImageStash);

const copyRepository = (
  repository: VerifiedImageRepositoryState,
): VerifiedImageRepositoryState => ({
  ...repository,
  branches: { ...repository.branches },
  snapshots: Object.fromEntries(
    Object.entries(repository.snapshots).map(([id, snapshot]) => [
      id,
      { ...snapshot, edits: copyEdits(snapshot.edits) },
    ]),
  ),
  revisions: Object.fromEntries(
    Object.entries(repository.revisions).map(([id, revision]) => [id, { ...revision }]),
  ),
});

const copyMergePreview = (preview: VerifiedImageMergePreview): VerifiedImageMergePreview => ({
  ...preview,
  differences: preview.differences.map((difference) => ({ ...difference })),
  cropDifference: preview.cropDifference
    ? {
        base: { ...preview.cropDifference.base },
        current: { ...preview.cropDifference.current },
        incoming: { ...preview.cropDifference.incoming },
      }
    : null,
  conflicts: preview.conflicts.map((conflict) => ({ ...conflict })),
  cropConflict: preview.cropConflict
    ? {
        base: { ...preview.cropConflict.base },
        current: { ...preview.cropConflict.current },
        incoming: { ...preview.cropConflict.incoming },
      }
    : null,
  resizeDifference: preview.resizeDifference
    ? {
        base: { ...preview.resizeDifference.base },
        current: { ...preview.resizeDifference.current },
        incoming: { ...preview.resizeDifference.incoming },
      }
    : null,
  resizeConflict: preview.resizeConflict
    ? {
        base: { ...preview.resizeConflict.base },
        current: { ...preview.resizeConflict.current },
        incoming: { ...preview.resizeConflict.incoming },
      }
    : null,
  levelsDifference: preview.levelsDifference
    ? {
        base: { ...preview.levelsDifference.base },
        current: { ...preview.levelsDifference.current },
        incoming: { ...preview.levelsDifference.incoming },
      }
    : null,
  levelsConflict: preview.levelsConflict
    ? {
        base: { ...preview.levelsConflict.base },
        current: { ...preview.levelsConflict.current },
        incoming: { ...preview.levelsConflict.incoming },
      }
    : null,
  channelGainsDifference: preview.channelGainsDifference
    ? {
        base: { ...preview.channelGainsDifference.base },
        current: { ...preview.channelGainsDifference.current },
        incoming: { ...preview.channelGainsDifference.incoming },
      }
    : null,
  channelGainsConflict: preview.channelGainsConflict
    ? {
        base: { ...preview.channelGainsConflict.base },
        current: { ...preview.channelGainsConflict.current },
        incoming: { ...preview.channelGainsConflict.incoming },
      }
    : null,
  mergedEdits: copyEdits(preview.mergedEdits),
});

export const canonicalSourceName = (rawName: string): string => {
  const sourceName = rawName.trim().normalize('NFC');
  if (!sourceName) throw new Error('The source name must not be empty or whitespace-only.');
  return sourceName;
};

export const canonicalCommitMessage = (rawMessage: string, fallback: string): string =>
  rawMessage.trim().normalize('NFC') || fallback;

export const editedPngFilename = (sourceName: string, branch: string): string => {
  const stem = sourceName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const safeBranch = branch.replace(/[^a-zA-Z0-9_-]+/g, '-');
  return `${stem || 'image'}-${safeBranch || 'main'}.png`;
};

export const hasDeliberateCommitMessage = (rawMessage: string): boolean =>
  rawMessage.trim().normalize('NFC').length > 0;

export const isVerifiedWorkingTreeDirty = (
  repository: VerifiedImageRepositoryState,
  workingEdits: EditSettings,
): boolean => !editsEqual(getVerifiedCurrentSnapshot(repository).edits, workingEdits);

export const isMetadataOnlyCommitEligible = (
  repository: VerifiedImageRepositoryState,
  workingEdits: EditSettings,
  rawMessage: string,
): boolean =>
  !isVerifiedWorkingTreeDirty(repository, workingEdits) && hasDeliberateCommitMessage(rawMessage);

const presentId = (
  id: RevisionId | SnapshotId,
  prefix: string,
  shortPrefix: 'rev' | 'snap',
  label: 'revision' | 'snapshot',
): VerifiedIdPresentation => {
  const digest = id.slice(prefix.length);
  const visible = `${shortPrefix}:${digest.slice(0, 8)}…${digest.slice(-8)}`;
  return {
    visible,
    title: id,
    ariaLabel: `${label === 'revision' ? 'Revision' : 'Snapshot'} ${id}`,
  };
};

export const shortRevisionId = (id: RevisionId): string =>
  presentId(id, 'imagevc-revision-v1-sha256:', 'rev', 'revision').visible;

export const shortSnapshotId = (id: SnapshotId): string =>
  presentId(id, 'imagevc-snapshot-v1-sha256:', 'snap', 'snapshot').visible;

export const revisionIdPresentation = (id: RevisionId): VerifiedIdPresentation =>
  presentId(id, 'imagevc-revision-v1-sha256:', 'rev', 'revision');

export const snapshotIdPresentation = (id: SnapshotId): VerifiedIdPresentation =>
  presentId(id, 'imagevc-snapshot-v1-sha256:', 'snap', 'snapshot');

export const captureEditorState = (
  projectGeneration: number,
  sourceName: string,
  sourceDataUrl: string | null,
  sourceHash: SourceHash | null,
  repository: VerifiedImageRepositoryState | null,
  workingEdits: EditSettings,
  pendingMerge: VerifiedPendingImageMerge | null = null,
  pendingPatch: PendingImagePatchReview | null = null,
): CapturedEditorState => ({
  projectGeneration,
  sourceName,
  sourceDataUrl,
  sourceHash,
  currentBranch: repository?.currentBranch ?? null,
  headRevisionId: repository ? (repository.branches[repository.currentBranch] ?? null) : null,
  workingEdits: copyEdits(workingEdits),
  pendingMerge: copyPendingMerge(pendingMerge) ?? null,
  pendingPatch: copyPendingPatch(pendingPatch) ?? null,
});

const pendingMergesEqual = (
  left: VerifiedPendingImageMerge | null,
  right: VerifiedPendingImageMerge | null,
): boolean => {
  if (left === null || right === null) return left === right;
  if (
    left.currentBranch !== right.currentBranch ||
    left.incomingBranch !== right.incomingBranch ||
    left.expectedCurrentRevisionId !== right.expectedCurrentRevisionId ||
    left.expectedIncomingRevisionId !== right.expectedIncomingRevisionId ||
    left.expectedBaseRevisionId !== right.expectedBaseRevisionId
  ) {
    return false;
  }

  if (left.cropResolution === null || right.cropResolution === null) {
    if (left.cropResolution !== right.cropResolution) return false;
  } else if (
    left.cropResolution.choice !== right.cropResolution.choice ||
    !cropEditSettingsEqual(left.cropResolution.value, right.cropResolution.value)
  ) {
    return false;
  }
  if (left.resizeResolution === null || right.resizeResolution === null) {
    if (left.resizeResolution !== right.resizeResolution) return false;
  } else if (
    left.resizeResolution.choice !== right.resizeResolution.choice ||
    left.resizeResolution.value.resizeEnabled !== right.resizeResolution.value.resizeEnabled ||
    left.resizeResolution.value.resizeWidth !== right.resizeResolution.value.resizeWidth ||
    left.resizeResolution.value.resizeHeight !== right.resizeResolution.value.resizeHeight
  ) {
    return false;
  }
  if (left.levelsResolution === null || right.levelsResolution === null) {
    if (left.levelsResolution !== right.levelsResolution) return false;
  } else if (
    left.levelsResolution.choice !== right.levelsResolution.choice ||
    !levelsEditSettingsEqual(left.levelsResolution.value, right.levelsResolution.value)
  ) {
    return false;
  }
  if (left.channelGainsResolution === null || right.channelGainsResolution === null) {
    if (left.channelGainsResolution !== right.channelGainsResolution) return false;
  } else if (
    left.channelGainsResolution.choice !== right.channelGainsResolution.choice ||
    !channelGainsEditSettingsEqual(
      left.channelGainsResolution.value,
      right.channelGainsResolution.value,
    )
  ) {
    return false;
  }

  const leftKeys = Object.keys(left.resolutions).sort();
  const rightKeys = Object.keys(right.resolutions).sort();
  if (
    leftKeys.length !== rightKeys.length ||
    leftKeys.some((key, index) => key !== rightKeys[index])
  ) {
    return false;
  }

  return leftKeys.every((key) => {
    const leftResolution = left.resolutions[key as keyof VerifiedPendingImageMerge['resolutions']];
    const rightResolution =
      right.resolutions[key as keyof VerifiedPendingImageMerge['resolutions']];
    return (
      leftResolution?.choice === rightResolution?.choice &&
      leftResolution?.value === rightResolution?.value
    );
  });
};

const pendingPatchesEqual = (
  left: PendingImagePatchReview | null,
  right: PendingImagePatchReview | null,
): boolean => {
  if (left === null || right === null) return left === right;
  return canonicalPendingPatch(left) === canonicalPendingPatch(right);
};

const canonicalPendingPatch = (pendingPatch: PendingImagePatchReview): string =>
  JSON.stringify(snapshotPendingImagePatchReview(pendingPatch));

export const isCapturedEditorStateCurrent = (
  captured: CapturedEditorState,
  current: CapturedEditorState,
): boolean =>
  captured.projectGeneration === current.projectGeneration &&
  captured.sourceName === current.sourceName &&
  captured.sourceDataUrl === current.sourceDataUrl &&
  captured.sourceHash === current.sourceHash &&
  captured.currentBranch === current.currentBranch &&
  captured.headRevisionId === current.headRevisionId &&
  editsEqual(captured.workingEdits, current.workingEdits) &&
  pendingMergesEqual(captured.pendingMerge, current.pendingMerge) &&
  pendingPatchesEqual(captured.pendingPatch, current.pendingPatch);

export const createVerifiedProjectExportInput = (
  sourceName: string,
  sourceDataUrl: string,
  sourceHash: SourceHash,
  repository: VerifiedImageRepositoryState,
  workingEdits: EditSettings,
  pendingMerge: VerifiedPendingImageMerge | null,
  stashes: readonly VerifiedImageStash[] = [],
  pendingPatch: PendingImagePatchReview | null = null,
): CreateVerifiedProjectFileInput => ({
  sourceName: canonicalSourceName(sourceName),
  sourceDataUrl,
  sourceHash,
  repository: copyRepository(repository),
  workingEdits: copyEdits(workingEdits),
  stashes: copyStashes(stashes),
  ...(pendingMerge ? { pendingMerge: copyPendingMerge(pendingMerge)! } : {}),
  ...(pendingPatch ? { pendingPatch: copyPendingPatch(pendingPatch)! } : {}),
});

export const createParsedProjectReplacement = (
  project: ParsedVerifiedImageProjectFile,
  filename: string,
): ValidatedVerifiedReplacement => {
  const restored = project.restoredPendingMerge;
  const restoredPatch = project.restoredPendingPatch;
  const unresolvedConflictCount = restored
    ? restored.unresolvedConflicts.length +
      (restored.unresolvedCropConflict ? 1 : 0) +
      (restored.unresolvedResizeConflict ? 1 : 0) +
      (restored.unresolvedLevelsConflict ? 1 : 0) +
      (restored.unresolvedChannelGainsConflict ? 1 : 0)
    : 0;
  return {
    sourceName: project.sourceName,
    sourceDataUrl: project.sourceDataUrl,
    sourceHash: project.sourceHash,
    repository: copyRepository(project.repository),
    workingEdits: copyEdits(project.workingEdits),
    imageInfo: { ...project.imageInfo },
    mergeBranch:
      restored?.pendingMerge.incomingBranch ??
      Object.keys(project.repository.branches).find(
        (branch) => branch !== project.repository.currentBranch,
      ) ??
      '',
    mergePreview: restored ? copyMergePreview(restored.preview) : null,
    pendingMerge: copyPendingMerge(restored?.pendingMerge) ?? null,
    pendingPatch: copyPendingPatch(project.restoredPendingPatch?.pendingPatch) ?? null,
    stashes: copyStashes(project.stashes),
    restoredPendingPatch: project.restoredPendingPatch ?? null,
    commitMessage: restored
      ? `Merge ${restored.pendingMerge.incomingBranch} into ${project.repository.currentBranch}`
      : '',
    notice: restored
      ? `Opened ${filename} with ${unresolvedConflictCount} unresolved merge ` +
        `conflict${unresolvedConflictCount === 1 ? '' : 's'} from ` +
        `${restored.pendingMerge.incomingBranch}.`
      : restoredPatch
        ? `Opened ${filename} with ${restoredPatch.unresolvedCount} unresolved patch ` +
          `conflict${restoredPatch.unresolvedCount === 1 ? '' : 's'}.`
        : `Opened ${filename} on branch ${project.repository.currentBranch}.`,
  };
};
