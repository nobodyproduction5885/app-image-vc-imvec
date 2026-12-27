import {
  EDIT_SETTING_KEYS,
  compareVerifiedImageRevisions,
  computeRgbaHistogram,
  computeRgbaDifference,
  copyRgbaHistogram,
  projectResizeDimensionsForPreview,
  renderedFrameOutputDimensions,
  type EditSettings,
  type RevisionId,
  type RgbaHistogram,
  type SnapshotId,
  type VerifiedImageRepositoryState,
  type VerifiedRevisionComparison,
} from './verified-editor-model';
import {
  REVISION_COMPARE_ALIGNMENT_VERSION,
  alignRevisionCompareFrames,
  type RevisionCompareFrameAlignment,
} from './rgba-frame-alignment';
import { validateDecodedImageDimensions } from './source-integrity';

export const MAX_REVISION_COMPARE_EDGE = 1024;
export const MAX_REVISION_COMPARE_CACHE_ENTRIES = 2;
export const MAX_REVISION_COMPARE_CACHE_BYTES = 8 * 1024 * 1024;
export const REVISION_COMPARE_RESIZE_PROJECTION_VERSION = 1;

export type RevisionCompareMode = 'side-by-side' | 'overlay' | 'wipe' | 'heatmap';

export interface RevisionCompareDimensions {
  width: number;
  height: number;
}

export interface RevisionComparePreview {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface CapturedRevisionCompareRequest {
  generation: number;
  sourceHash: string;
  repositorySignature: string;
  leftRevisionId: RevisionId;
  rightRevisionId: RevisionId;
  leftSnapshotId: SnapshotId;
  rightSnapshotId: SnapshotId;
  dimensions: RevisionCompareDimensions;
  sourceDimensions: RevisionCompareDimensions;
  leftOutputDimensions: RevisionCompareDimensions;
  rightOutputDimensions: RevisionCompareDimensions;
  cacheKey: string;
}

export interface RevisionCompareResult {
  comparison: VerifiedRevisionComparison;
  left: RevisionComparePreview;
  right: RevisionComparePreview;
  alignedLeft: RevisionComparePreview;
  alignedRight: RevisionComparePreview;
  alignment: RevisionCompareFrameAlignment;
  heatmapRgba: Uint8ClampedArray;
  metrics: ReturnType<typeof computeRgbaDifference>['metrics'];
  leftHistogram: RgbaHistogram;
  rightHistogram: RgbaHistogram;
}

export interface RevisionCompareCacheEntry {
  key: string;
  leftSnapshotId: SnapshotId;
  rightSnapshotId: SnapshotId;
  left: RevisionComparePreview;
  right: RevisionComparePreview;
  heatmapRgba: Uint8ClampedArray;
  metrics: RevisionCompareResult['metrics'];
  leftHistogram: RgbaHistogram;
  rightHistogram: RgbaHistogram;
}

export interface RevisionCompareCache {
  entries: RevisionCompareCacheEntry[];
  byteLength: number;
}

export interface RevisionCompareInitialSelection {
  leftRevisionId: RevisionId;
  rightRevisionId: RevisionId;
  leftBranch?: string;
  rightBranch?: string;
}

interface RevisionCompareOpenFields {
  leftRevisionId: RevisionId;
  rightRevisionId: RevisionId;
  initialLeftRevisionId: RevisionId;
  initialRightRevisionId: RevisionId;
  leftBranch: string | null;
  rightBranch: string | null;
  initialLeftBranch: string | null;
  initialRightBranch: string | null;
  mode: RevisionCompareMode;
  overlayOpacity: number;
  wipePosition: number;
  cache: RevisionCompareCache | null;
}

export type RevisionCompareState =
  | { status: 'closed'; generation: number; cache: RevisionCompareCache | null }
  | ({ status: 'idle'; generation: number } & RevisionCompareOpenFields)
  | ({
      status: 'loading';
      generation: number;
      request: CapturedRevisionCompareRequest;
    } & RevisionCompareOpenFields)
  | ({
      status: 'ready';
      generation: number;
      request: CapturedRevisionCompareRequest;
      result: RevisionCompareResult;
    } & RevisionCompareOpenFields)
  | ({
      status: 'error';
      generation: number;
      message: string;
    } & RevisionCompareOpenFields);

export type OpenRevisionCompareState = Exclude<RevisionCompareState, { status: 'closed' }>;
export type LoadingRevisionCompareState = Extract<RevisionCompareState, { status: 'loading' }>;
export type IdleRevisionCompareState = Extract<RevisionCompareState, { status: 'idle' }>;
export type ReadyRevisionCompareState = Extract<RevisionCompareState, { status: 'ready' }>;

export type RevisionPreviewRenderer = (
  edits: EditSettings,
  dimensions: RevisionCompareDimensions,
  signal?: AbortSignal,
) => Promise<RevisionComparePreview>;

const copyDimensions = (dimensions: RevisionCompareDimensions): RevisionCompareDimensions => ({
  width: dimensions.width,
  height: dimensions.height,
});

const copyPreview = (preview: RevisionComparePreview): RevisionComparePreview => ({
  width: preview.width,
  height: preview.height,
  rgba: new Uint8ClampedArray(preview.rgba),
});

const copyCacheEntry = (entry: RevisionCompareCacheEntry): RevisionCompareCacheEntry => ({
  ...entry,
  left: copyPreview(entry.left),
  right: copyPreview(entry.right),
  heatmapRgba: new Uint8ClampedArray(entry.heatmapRgba),
  metrics: { ...entry.metrics },
  leftHistogram: copyRgbaHistogram(entry.leftHistogram),
  rightHistogram: copyRgbaHistogram(entry.rightHistogram),
});

const openFields = (state: OpenRevisionCompareState): RevisionCompareOpenFields => ({
  leftRevisionId: state.leftRevisionId,
  rightRevisionId: state.rightRevisionId,
  initialLeftRevisionId: state.initialLeftRevisionId,
  initialRightRevisionId: state.initialRightRevisionId,
  leftBranch: state.leftBranch,
  rightBranch: state.rightBranch,
  initialLeftBranch: state.initialLeftBranch,
  initialRightBranch: state.initialRightBranch,
  mode: state.mode,
  overlayOpacity: state.overlayOpacity,
  wipePosition: state.wipePosition,
  cache: state.cache,
});

const clampUnitInterval = (value: number, fallback: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;

export const assertBoundedComparisonDimensions = (dimensions: RevisionCompareDimensions): void => {
  if (
    !Number.isSafeInteger(dimensions.width) ||
    dimensions.width <= 0 ||
    !Number.isSafeInteger(dimensions.height) ||
    dimensions.height <= 0 ||
    dimensions.width > MAX_REVISION_COMPARE_EDGE ||
    dimensions.height > MAX_REVISION_COMPARE_EDGE
  ) {
    throw new RangeError(
      'Revision comparison dimensions must be positive safe integers no larger than ' +
        MAX_REVISION_COMPARE_EDGE +
        '.',
    );
  }
  const pixels = dimensions.width * dimensions.height;
  if (!Number.isSafeInteger(pixels) || !Number.isSafeInteger(pixels * 4)) {
    throw new RangeError('Revision comparison dimensions exceed the safe RGBA byte range.');
  }
};

export const assertSourceDimensions = (dimensions: RevisionCompareDimensions): void => {
  validateDecodedImageDimensions(dimensions.width, dimensions.height);
};

const initialRevisionSelection = (
  repository: VerifiedImageRepositoryState,
): { leftRevisionId: RevisionId; rightRevisionId: RevisionId } => {
  const head = repository.branches[repository.currentBranch];
  if (!head || !repository.revisions[head]) {
    throw new Error('The current revision is unavailable.');
  }
  return {
    leftRevisionId: head,
    rightRevisionId: repository.revisions[head]!.parentId ?? head,
  };
};

export const revisionCompareRepositorySignature = (
  repository: VerifiedImageRepositoryState,
): string =>
  JSON.stringify([
    repository.repositoryVersion,
    repository.identityVersion,
    repository.editSchemaVersion,
    repository.rendererSemanticsVersion,
    repository.sourceHash,
    repository.currentBranch,
    Object.keys(repository.branches)
      .sort()
      .map((name) => [name, repository.branches[name]]),
    Object.keys(repository.revisions)
      .sort()
      .map((key) => {
        const revision = repository.revisions[key]!;
        return [
          revision.id,
          revision.snapshotId,
          revision.parentId,
          revision.mergeParentId,
          revision.message,
          revision.createdAt,
        ];
      }),
    Object.keys(repository.snapshots)
      .sort()
      .map((key) => {
        const snapshot = repository.snapshots[key]!;
        return [snapshot.id, EDIT_SETTING_KEYS.map((editKey) => snapshot.edits[editKey])];
      }),
  ]);

export const revisionCompareRequestIdentity = (input: {
  sourceHash: string;
  repository: VerifiedImageRepositoryState;
  leftRevisionId: RevisionId;
  rightRevisionId: RevisionId;
  dimensions: RevisionCompareDimensions;
  sourceDimensions?: RevisionCompareDimensions;
}): string => {
  assertBoundedComparisonDimensions(input.dimensions);
  const sourceDimensions = input.sourceDimensions ?? input.dimensions;
  assertSourceDimensions(sourceDimensions);
  return JSON.stringify([
    input.sourceHash,
    revisionCompareRepositorySignature(input.repository),
    input.leftRevisionId,
    input.rightRevisionId,
    input.dimensions.width,
    input.dimensions.height,
    sourceDimensions.width,
    sourceDimensions.height,
  ]);
};

export const createRevisionCompareState = (): RevisionCompareState => ({
  status: 'closed',
  generation: 0,
  cache: null,
});

export const openRevisionCompareWorkspace = (
  state: RevisionCompareState,
  repository: VerifiedImageRepositoryState,
  initialSelection?: RevisionCompareInitialSelection,
): IdleRevisionCompareState => {
  const validInitialSelection =
    initialSelection &&
    repository.revisions[initialSelection.leftRevisionId] &&
    repository.revisions[initialSelection.rightRevisionId]
      ? initialSelection
      : null;
  const selection = validInitialSelection ?? initialRevisionSelection(repository);
  const leftBranch =
    validInitialSelection?.leftBranch &&
    repository.branches[validInitialSelection.leftBranch] === selection.leftRevisionId
      ? validInitialSelection.leftBranch
      : null;
  const rightBranch =
    validInitialSelection?.rightBranch &&
    repository.branches[validInitialSelection.rightBranch] === selection.rightRevisionId
      ? validInitialSelection.rightBranch
      : null;
  return {
    status: 'idle',
    generation: state.generation + 1,
    ...selection,
    initialLeftRevisionId: selection.leftRevisionId,
    initialRightRevisionId: selection.rightRevisionId,
    leftBranch,
    rightBranch,
    initialLeftBranch: leftBranch,
    initialRightBranch: rightBranch,
    mode: 'side-by-side',
    overlayOpacity: 0.5,
    wipePosition: 0.5,
    cache: state.cache,
  };
};

export const closeRevisionCompareWorkspace = (
  state: RevisionCompareState,
): RevisionCompareState => ({
  status: 'closed',
  generation: state.generation + 1,
  cache: state.cache,
});

export const reconcileRevisionCompareSelection = (
  state: OpenRevisionCompareState,
  repository: VerifiedImageRepositoryState,
): OpenRevisionCompareState => {
  if (repository.revisions[state.leftRevisionId] && repository.revisions[state.rightRevisionId]) {
    return state;
  }
  const selection = initialRevisionSelection(repository);
  return {
    status: 'idle',
    generation: state.generation + 1,
    ...openFields(state),
    ...selection,
    initialLeftRevisionId: selection.leftRevisionId,
    initialRightRevisionId: selection.rightRevisionId,
    leftBranch: null,
    rightBranch: null,
    initialLeftBranch: null,
    initialRightBranch: null,
  };
};

export const selectRevisionCompareSide = (
  state: OpenRevisionCompareState,
  side: 'left' | 'right',
  revisionId: RevisionId,
  branch: string | null = null,
): OpenRevisionCompareState => {
  const key = side === 'left' ? 'leftRevisionId' : 'rightRevisionId';
  const branchKey = side === 'left' ? 'leftBranch' : 'rightBranch';
  if (state[key] === revisionId) {
    return state[branchKey] === branch ? state : { ...state, [branchKey]: branch };
  }
  return {
    status: 'idle',
    generation: state.generation + 1,
    ...openFields(state),
    [key]: revisionId,
    [branchKey]: branch,
  };
};

export const swapRevisionCompareSides = (
  state: OpenRevisionCompareState,
): OpenRevisionCompareState =>
  state.leftRevisionId === state.rightRevisionId
    ? { ...state, leftBranch: state.rightBranch, rightBranch: state.leftBranch }
    : {
        status: 'idle',
        generation: state.generation + 1,
        ...openFields(state),
        leftRevisionId: state.rightRevisionId,
        rightRevisionId: state.leftRevisionId,
        leftBranch: state.rightBranch,
        rightBranch: state.leftBranch,
      };

export const resetRevisionCompareSelection = (
  state: OpenRevisionCompareState,
): OpenRevisionCompareState =>
  state.leftRevisionId === state.initialLeftRevisionId &&
  state.rightRevisionId === state.initialRightRevisionId
    ? { ...state, leftBranch: state.initialLeftBranch, rightBranch: state.initialRightBranch }
    : {
        status: 'idle',
        generation: state.generation + 1,
        ...openFields(state),
        leftRevisionId: state.initialLeftRevisionId,
        rightRevisionId: state.initialRightRevisionId,
        leftBranch: state.initialLeftBranch,
        rightBranch: state.initialRightBranch,
      };

export const setRevisionCompareMode = (
  state: OpenRevisionCompareState,
  mode: RevisionCompareMode,
): OpenRevisionCompareState => ({ ...state, mode });

export const setRevisionCompareOverlayOpacity = (
  state: OpenRevisionCompareState,
  value: number,
): OpenRevisionCompareState => ({
  ...state,
  overlayOpacity: clampUnitInterval(value, state.overlayOpacity),
});

export const setRevisionCompareWipePosition = (
  state: OpenRevisionCompareState,
  value: number,
): OpenRevisionCompareState => ({
  ...state,
  wipePosition: clampUnitInterval(value, state.wipePosition),
});

export const cancelRevisionCompare = (
  state: OpenRevisionCompareState,
): IdleRevisionCompareState => ({
  status: 'idle',
  generation: state.generation + 1,
  ...openFields(state),
});

export const failRevisionCompare = (
  state: LoadingRevisionCompareState,
  request: CapturedRevisionCompareRequest,
  message: string,
): RevisionCompareState => {
  if (state.generation !== request.generation) return state;
  return {
    status: 'error',
    generation: state.generation,
    ...openFields(state),
    message,
  };
};

export const revisionCompareCacheKey = (
  sourceHash: string,
  leftSnapshotId: SnapshotId,
  rightSnapshotId: SnapshotId,
  dimensions: RevisionCompareDimensions,
  leftOutputDimensions: RevisionCompareDimensions = dimensions,
  rightOutputDimensions: RevisionCompareDimensions = dimensions,
  sourceDimensions: RevisionCompareDimensions = dimensions,
): string => {
  assertBoundedComparisonDimensions(dimensions);
  assertBoundedComparisonDimensions(leftOutputDimensions);
  assertBoundedComparisonDimensions(rightOutputDimensions);
  assertSourceDimensions(sourceDimensions);
  return JSON.stringify([
    REVISION_COMPARE_ALIGNMENT_VERSION,
    REVISION_COMPARE_RESIZE_PROJECTION_VERSION,
    sourceHash,
    leftSnapshotId,
    rightSnapshotId,
    dimensions.width,
    dimensions.height,
    leftOutputDimensions.width,
    leftOutputDimensions.height,
    rightOutputDimensions.width,
    rightOutputDimensions.height,
    sourceDimensions.width,
    sourceDimensions.height,
  ]);
};

export const revisionCompareCacheEntryBytes = (
  entry: Pick<
    RevisionCompareCacheEntry,
    'left' | 'right' | 'heatmapRgba' | 'leftHistogram' | 'rightHistogram'
  >,
): number =>
  entry.left.rgba.byteLength +
  entry.right.rgba.byteLength +
  entry.heatmapRgba.byteLength +
  rgbaHistogramBinBytes(entry.leftHistogram) +
  rgbaHistogramBinBytes(entry.rightHistogram);

export const rgbaHistogramBinBytes = (histogram: RgbaHistogram): number =>
  histogram.red.bins.byteLength +
  histogram.green.bins.byteLength +
  histogram.blue.bins.byteLength +
  histogram.alpha.bins.byteLength +
  histogram.luma.bins.byteLength;

export const retainRevisionCompareCacheEntry = (
  cache: RevisionCompareCache | null,
  entry: RevisionCompareCacheEntry,
): RevisionCompareCache | null => {
  const entryBytes = revisionCompareCacheEntryBytes(entry);
  const entries = cache?.entries.filter((value) => value.key !== entry.key) ?? [];

  if (entryBytes > MAX_REVISION_COMPARE_CACHE_BYTES) {
    if (entries.length === 0) return null;
    return {
      entries,
      byteLength: entries.reduce(
        (total, value) => total + revisionCompareCacheEntryBytes(value),
        0,
      ),
    };
  }

  entries.unshift(entry);
  let byteLength = entries.reduce(
    (total, value) => total + revisionCompareCacheEntryBytes(value),
    0,
  );
  while (
    entries.length > MAX_REVISION_COMPARE_CACHE_ENTRIES ||
    byteLength > MAX_REVISION_COMPARE_CACHE_BYTES
  ) {
    const removed = entries.pop();
    if (removed) byteLength -= revisionCompareCacheEntryBytes(removed);
  }
  return { entries, byteLength };
};

export const findRevisionCompareCache = (
  cache: RevisionCompareCache | null,
  key: string,
): RevisionCompareCacheEntry | null => {
  const entry = cache?.entries.find((value) => value.key === key);
  return entry ? copyCacheEntry(entry) : null;
};

export const captureRevisionCompareRequest = (
  state: OpenRevisionCompareState,
  repository: VerifiedImageRepositoryState,
  sourceHash: string,
  dimensions: RevisionCompareDimensions,
  sourceDimensions: RevisionCompareDimensions = dimensions,
): LoadingRevisionCompareState => {
  assertBoundedComparisonDimensions(dimensions);
  assertSourceDimensions(sourceDimensions);
  const left = repository.revisions[state.leftRevisionId];
  const right = repository.revisions[state.rightRevisionId];
  if (!left || !right) {
    throw new Error('A selected revision is no longer available.');
  }

  const generation = state.generation + 1;
  const projectedOutputDimensions = (edits: EditSettings): RevisionCompareDimensions =>
    edits.resizeEnabled === 1
      ? projectResizeDimensionsForPreview(
          edits.resizeWidth,
          edits.resizeHeight,
          MAX_REVISION_COMPARE_EDGE,
          MAX_REVISION_COMPARE_EDGE * MAX_REVISION_COMPARE_EDGE,
        )
      : renderedFrameOutputDimensions(
          sourceDimensions.width,
          sourceDimensions.height,
          dimensions.width,
          dimensions.height,
          edits,
        );
  const leftOutputDimensions = projectedOutputDimensions(
    repository.snapshots[left.snapshotId]!.edits,
  );
  const rightOutputDimensions = projectedOutputDimensions(
    repository.snapshots[right.snapshotId]!.edits,
  );
  assertBoundedComparisonDimensions(leftOutputDimensions);
  assertBoundedComparisonDimensions(rightOutputDimensions);
  const cacheKey = revisionCompareCacheKey(
    sourceHash,
    left.snapshotId,
    right.snapshotId,
    dimensions,
    leftOutputDimensions,
    rightOutputDimensions,
    sourceDimensions,
  );
  const request: CapturedRevisionCompareRequest = {
    generation,
    sourceHash,
    repositorySignature: revisionCompareRepositorySignature(repository),
    leftRevisionId: left.id,
    rightRevisionId: right.id,
    leftSnapshotId: left.snapshotId,
    rightSnapshotId: right.snapshotId,
    dimensions: copyDimensions(dimensions),
    sourceDimensions: copyDimensions(sourceDimensions),
    leftOutputDimensions,
    rightOutputDimensions,
    cacheKey,
  };
  return {
    status: 'loading',
    generation,
    ...openFields(state),
    request,
  };
};

export const isRevisionCompareRequestCurrent = (
  state: RevisionCompareState,
  request: CapturedRevisionCompareRequest,
  repository: VerifiedImageRepositoryState,
  sourceHash: string,
): boolean =>
  state.status === 'loading' &&
  state.generation === request.generation &&
  request.sourceHash === sourceHash &&
  request.repositorySignature === revisionCompareRepositorySignature(repository) &&
  Boolean(
    repository.revisions[request.leftRevisionId] && repository.revisions[request.rightRevisionId],
  );

const assertPreviewDimensions = (
  preview: RevisionComparePreview,
  dimensions: RevisionCompareDimensions,
): void => {
  if (preview.width !== dimensions.width || preview.height !== dimensions.height) {
    throw new Error('Comparison preview dimensions changed.');
  }
  if (preview.rgba.byteLength !== dimensions.width * dimensions.height * 4) {
    throw new Error('Comparison preview RGBA length does not match its dimensions.');
  }
};

export const renderCapturedRevisionComparePreviews = async (
  request: CapturedRevisionCompareRequest,
  repository: VerifiedImageRepositoryState,
  render: RevisionPreviewRenderer,
  signal?: AbortSignal,
): Promise<{
  left: RevisionComparePreview;
  right: RevisionComparePreview;
  renderCount: number;
}> => {
  if (request.repositorySignature !== revisionCompareRepositorySignature(repository)) {
    throw new Error('The comparison repository changed before rendering.');
  }
  const leftRevision = repository.revisions[request.leftRevisionId];
  const rightRevision = repository.revisions[request.rightRevisionId];
  if (!leftRevision || !rightRevision) {
    throw new Error('A selected revision is no longer available.');
  }
  const leftSnapshot = repository.snapshots[leftRevision.snapshotId];
  const rightSnapshot = repository.snapshots[rightRevision.snapshotId];
  if (!leftSnapshot || !rightSnapshot) {
    throw new Error('A selected snapshot is no longer available.');
  }

  const left = await render(leftSnapshot.edits, request.dimensions, signal);
  assertPreviewDimensions(left, request.leftOutputDimensions);
  if (leftRevision.snapshotId === rightRevision.snapshotId) {
    return { left, right: copyPreview(left), renderCount: 1 };
  }

  const right = await render(rightSnapshot.edits, request.dimensions, signal);
  assertPreviewDimensions(right, request.rightOutputDimensions);
  return { left, right, renderCount: 2 };
};

export const completeRevisionCompare = (
  state: LoadingRevisionCompareState,
  repository: VerifiedImageRepositoryState,
  sourceHash: string,
  leftInput: RevisionComparePreview,
  rightInput: RevisionComparePreview,
  cachedHistograms?: {
    left: RgbaHistogram;
    right: RgbaHistogram;
  },
): ReadyRevisionCompareState => {
  if (!isRevisionCompareRequestCurrent(state, state.request, repository, sourceHash)) {
    throw new Error('The comparison result is stale.');
  }
  assertPreviewDimensions(leftInput, state.request.leftOutputDimensions);
  assertPreviewDimensions(rightInput, state.request.rightOutputDimensions);

  const left = copyPreview(leftInput);
  const right = copyPreview(rightInput);
  const aligned = alignRevisionCompareFrames(left, right);
  const difference = computeRgbaDifference({
    left: aligned.left.rgba,
    right: aligned.right.rgba,
    width: aligned.alignment.canvasWidth,
    height: aligned.alignment.canvasHeight,
  });
  const comparison = compareVerifiedImageRevisions(
    repository,
    state.request.leftRevisionId,
    state.request.rightRevisionId,
  );
  const leftHistogram = cachedHistograms
    ? copyRgbaHistogram(cachedHistograms.left)
    : computeRgbaHistogram(left);
  const rightHistogram = cachedHistograms
    ? copyRgbaHistogram(cachedHistograms.right)
    : state.request.leftSnapshotId === state.request.rightSnapshotId
      ? copyRgbaHistogram(leftHistogram)
      : computeRgbaHistogram(right);
  const result: RevisionCompareResult = {
    comparison,
    left,
    right,
    alignedLeft: aligned.left,
    alignedRight: aligned.right,
    alignment: { ...aligned.alignment },
    heatmapRgba: difference.heatmapRgba,
    metrics: { ...difference.metrics },
    leftHistogram,
    rightHistogram,
  };
  const entry: RevisionCompareCacheEntry = {
    key: state.request.cacheKey,
    leftSnapshotId: state.request.leftSnapshotId,
    rightSnapshotId: state.request.rightSnapshotId,
    left,
    right,
    heatmapRgba: result.heatmapRgba,
    metrics: result.metrics,
    leftHistogram: copyRgbaHistogram(result.leftHistogram),
    rightHistogram: copyRgbaHistogram(result.rightHistogram),
  };

  return {
    status: 'ready',
    generation: state.generation,
    ...openFields(state),
    request: {
      ...state.request,
      dimensions: copyDimensions(state.request.dimensions),
      leftOutputDimensions: copyDimensions(state.request.leftOutputDimensions),
      rightOutputDimensions: copyDimensions(state.request.rightOutputDimensions),
      sourceDimensions: copyDimensions(state.request.sourceDimensions),
    },
    result,
    cache: retainRevisionCompareCacheEntry(state.cache, entry),
  };
};
