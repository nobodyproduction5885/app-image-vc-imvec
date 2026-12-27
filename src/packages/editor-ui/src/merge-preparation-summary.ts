import type { VerifiedImageMergePreview } from './verified-editor-model';

export interface MergePreparationSummary {
  conflictCount: number;
  changeGroupCount: number;
  notice: string;
}

export const summarizeMergePreparation = (
  preview: VerifiedImageMergePreview,
): MergePreparationSummary => {
  const conflictCount =
    preview.conflicts.length +
    (preview.cropConflict ? 1 : 0) +
    (preview.resizeConflict ? 1 : 0) +
    (preview.levelsConflict ? 1 : 0) +
    (preview.channelGainsConflict ? 1 : 0);
  const changeGroupCount =
    preview.differences.length +
    (preview.cropDifference ? 1 : 0) +
    (preview.resizeDifference ? 1 : 0) +
    (preview.levelsDifference ? 1 : 0) +
    (preview.channelGainsDifference ? 1 : 0);
  return {
    conflictCount,
    changeGroupCount,
    notice:
      conflictCount > 0
        ? `Merge prepared with ${conflictCount} unresolved conflict${conflictCount === 1 ? '' : 's'}.`
        : `Merge preview ready. ${changeGroupCount} edit group${changeGroupCount === 1 ? '' : 's'} changed.`,
  };
};
