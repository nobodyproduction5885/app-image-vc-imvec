'use client';

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { flushSync } from 'react-dom';

import { createEditorDocumentBridge, createEditorProjectSnapshot } from './editor-document';
import type { EditorEnvironment } from './editor-environment';
import {
  DEFAULT_EDITS,
  checkoutVerifiedImageBranch,
  commitVerifiedImageMerge,
  commitVerifiedImageRevision,
  createVerifiedImageBranch,
  createVerifiedImageRepository,
  createVerifiedPendingImageMerge,
  createRevisionCherryPickPatch,
  createRevisionRevertPatch,
  editsEqual,
  getVerifiedBranchHistory,
  getVerifiedCurrentRevision,
  getVerifiedCurrentSnapshot,
  previewVerifiedImageBranchMerge,
  restoreVerifiedImageRevisionToWorkingEdits,
  suggestedCherryPickMessage,
  suggestedRevertMessage,
  type EditSettingKey,
  type CropEditSettings,
  type ChannelGainsEditSettings,
  type LevelsEditSettings,
  type ResizeEditSettings,
  type ScalarEditSettingKey,
  type EditSettings,
  type ImageMergeResolutionChoice,
  type VerifiedImageMergePreview,
  type VerifiedImageRepositoryState,
  type VerifiedImageRevision,
  type VerifiedPendingImageMerge,
  type ImageVcEditPatch,
  type VerifiedImageStash,
  type VerifiedImageStashId,
} from './verified-editor-model';
import {
  drawImagePreview,
  renderEditedPng,
  validateImageSourceDimensions,
  type ImageInfo,
} from './image-canvas';
import {
  MAX_IMAGEVC_BUNDLE_BYTES,
  createImageVcBundleBytes,
  imageVcBundleFilename,
  imageVcBundleV2MigrationReportFilename,
  imageVcBundleV3MigrationReportFilename,
  imageVcBundleV4MigrationReportFilename,
  imageVcBundleV5MigrationReportFilename,
  imageVcBundleV6MigrationReportFilename,
  identifyMigratableImageVcBundleProjectVersion,
  isImageVcBundleBytes,
  migrateImageVcBundleV2,
  migrateImageVcBundleV3,
  migrateImageVcBundleV4,
  migrateImageVcBundleV5,
  migrateImageVcBundleV6,
  parseImageVcBundleBytes,
} from './imagevc-bundle';
import { isAbortError } from './rgba-worker-client';
import { ServerRenderResultPanel } from './server-render-result';
import {
  captureServerRenderRequest,
  copyServerRenderCache,
  isCapturedServerRenderRequestCurrent,
  isServerRenderGenerationCurrent,
  nextServerRenderGeneration,
  serverRenderCacheMatches,
  serverRenderedPngFilename,
  serverRenderEligibility,
  validateServerRenderResponse,
  validateServerUploadResponse,
  type ServerRenderWorkflowState,
} from './server-render-workflow';
import {
  MAX_SOURCE_BYTES,
  decodeSourceDataUrl,
  hashSourceBytes,
  type SourceHash,
} from './source-integrity';
import { RevisionIntelligenceWorkspace } from './revision-intelligence-workspace';
import { PatchReviewPanel } from './patch-review-panel';
import { StashWorkspace } from './stash-workspace';
import { VariationGallery } from './variation-gallery';
import { CropWorkspace } from './crop-workspace';
import { ResizeWorkspace } from './resize-workspace';
import { ToneHistogramWorkspace } from './tone-histogram-workspace';
import { preResizeOutputDimensions, resolveCropRectangle } from './engine-rgba';
import { migrateLegacyProjectV1 } from './legacy-project-migration';
import {
  canonicalCommitMessage,
  canonicalSourceName,
  captureEditorState,
  createParsedProjectReplacement,
  createVerifiedProjectExportInput,
  editedPngFilename,
  historyOperationLocksWorkingEdits,
  isCapturedEditorStateCurrent,
  isMetadataOnlyCommitEligible,
  revisionIdPresentation,
  shortRevisionId,
  shortSnapshotId,
  snapshotIdPresentation,
  type HistoryOperation,
  type ValidatedVerifiedReplacement,
} from './verified-editor-state';
import { summarizeMergePreparation } from './merge-preparation-summary';
import {
  MAX_VERIFIED_PROJECT_BYTES,
  createVerifiedProjectFile,
  parseVerifiedProjectFile,
  serializeVerifiedProjectFile,
  verifiedProjectFilename,
} from './verified-project-file';
import {
  migrateVerifiedProjectV2,
  verifiedProjectV2MigrationReportFilename,
} from './verified-project-v2-migration';
import {
  migrateVerifiedProjectV3,
  verifiedProjectV3MigrationReportFilename,
} from './verified-project-v3-migration';
import {
  migrateVerifiedProjectV4,
  verifiedProjectV4MigrationReportFilename,
} from './verified-project-v4-migration';
import {
  migrateVerifiedProjectV5,
  verifiedProjectV5MigrationReportFilename,
} from './verified-project-v5-migration';
import {
  migrateVerifiedProjectV6,
  verifiedProjectV6MigrationReportFilename,
} from './verified-project-v6-migration';
import {
  imageVcEditPatchFilename,
  isImageVcEditPatchFilename,
  parseOrMigrateImageVcEditPatchFile,
  readImageVcEditPatchBrowserFile,
  serializeImageVcEditPatchFile,
} from './edit-patch-file';
import {
  applyPatchReviewWorkflow,
  canBeginPatchReviewApply,
  capturePatchReviewMutation,
  capturePatchReviewOperation,
  capturePatchReviewCommitMessage,
  captureRevisionPatchExport,
  captureStashPatchExport,
  cancelPatchReviewWorkflow,
  commitMessageAfterPatchApply,
  commitMessageAfterPatchCancel,
  closedPatchReviewWorkflow,
  openPatchReviewWorkflow,
  isPatchReviewOperationCaptureCurrent,
  isPatchReviewMutationCaptureCurrent,
  isRevisionPatchExportCaptureCurrent,
  isStashPatchExportCaptureCurrent,
  nextPatchExportGeneration,
  nextPatchReviewMutationGeneration,
  nextPatchReviewOperationGeneration,
  resolvePatchCropConflict,
  resolvePatchChannelGainsConflict,
  resolvePatchLevelsConflict,
  resolvePatchResizeConflict,
  resolvePatchScalarConflict,
  resumePatchReviewWorkflow,
  type PatchReviewProjectContext,
  type PatchReviewMutationCapture,
  type PatchReviewOperationCapture,
  type PatchReviewWorkflowState,
  type ReviewingPatchReviewWorkflow,
} from './patch-review-workflow';
import {
  createPatchFromStash,
  dropStash,
  orderStashesNewestFirst,
  renameStash,
  stashWorkingChangesAndReset,
} from './stash-workflow';

type OrientationMigrationKind =
  | 'legacy-project-v1'
  | 'verified-project-v2'
  | 'verified-project-v3'
  | 'verified-project-v4'
  | 'verified-project-v5'
  | 'verified-project-v6'
  | 'imagevc-bundle-project-v2'
  | 'imagevc-bundle-project-v3'
  | 'imagevc-bundle-project-v4'
  | 'imagevc-bundle-project-v5'
  | 'imagevc-bundle-project-v6';

interface OrientationMigrationOutput {
  kind: OrientationMigrationKind;
  inputFilename: string;
  sourceName: string;
  sourceHash: SourceHash;
  oldRevisionCount: number;
  newRevisionCount: number;
  oldSnapshotCount: number;
  newSnapshotCount: number;
  branchCount: number;
  currentBranch: string;
  pendingMergeDisposition: 'absent' | 'preserved';
  projectText: string;
  projectFilename: string;
  bundleBytes?: Uint8Array;
  bundleFilename?: string;
  reportText: string;
  reportFilename: string;
  warnings: string[];
  cropDefaulting: string;
  resizeDefaulting: string;
  levelsDefaulting: string;
  channelGainsDefaulting: string;
}

type OrientationMigrationState =
  | { status: 'idle'; generation: number }
  | {
      status: 'migrating';
      generation: number;
      kind: OrientationMigrationKind;
      inputFilename: string;
    }
  | { status: 'ready'; generation: number; result: OrientationMigrationOutput }
  | {
      status: 'error';
      generation: number;
      kind: OrientationMigrationKind;
      inputFilename: string;
      message: string;
    };

type ColorEditSettingKey = Exclude<
  EditSettingKey,
  | 'cropEnabled'
  | 'cropX'
  | 'cropY'
  | 'cropWidth'
  | 'cropHeight'
  | 'resizeEnabled'
  | 'resizeWidth'
  | 'resizeHeight'
  | 'levelsEnabled'
  | 'inputBlack'
  | 'inputWhite'
  | 'outputBlack'
  | 'outputWhite'
  | 'channelGainsEnabled'
  | 'redGain'
  | 'greenGain'
  | 'blueGain'
  | 'rotationQuarterTurns'
  | 'flipHorizontal'
  | 'flipVertical'
>;

const EDIT_CONTROLS: ReadonlyArray<{
  key: ColorEditSettingKey;
  label: string;
  min: number;
  max: number;
  step: number;
  suffix: string;
}> = [
  { key: 'brightness', label: 'Brightness', min: 0, max: 200, step: 1, suffix: '%' },
  { key: 'contrast', label: 'Contrast', min: 0, max: 200, step: 1, suffix: '%' },
  { key: 'saturation', label: 'Saturation', min: 0, max: 200, step: 1, suffix: '%' },
  { key: 'grayscale', label: 'Grayscale', min: 0, max: 100, step: 1, suffix: '%' },
  { key: 'sepia', label: 'Sepia', min: 0, max: 100, step: 1, suffix: '%' },
  { key: 'invert', label: 'Invert', min: 0, max: 100, step: 1, suffix: '%' },
  { key: 'hue', label: 'Hue rotation', min: -180, max: 180, step: 1, suffix: '°' },
];

const editLabel = (key: ScalarEditSettingKey): string => {
  if (key === 'rotationQuarterTurns') return 'Rotation';
  if (key === 'flipHorizontal') return 'Horizontal flip';
  if (key === 'flipVertical') return 'Vertical flip';
  return EDIT_CONTROLS.find((definition) => definition.key === key)!.label;
};

const editValueLabel = (key: ScalarEditSettingKey, value: number): string => {
  if (key === 'rotationQuarterTurns') {
    return ['0°', '90° clockwise', '180°', '270° clockwise'][value] ?? 'Invalid rotation';
  }
  if (key === 'flipHorizontal' || key === 'flipVertical') return value === 1 ? 'On' : 'Off';
  const control = EDIT_CONTROLS.find((definition) => definition.key === key)!;
  return `${value}${control.suffix}`;
};

const cropValueLabel = (crop: CropEditSettings): string =>
  crop.cropEnabled === 0
    ? 'No crop'
    : `x=${crop.cropX}, y=${crop.cropY}, ${crop.cropWidth} × ${crop.cropHeight}`;

const resizeValueLabel = (resize: ResizeEditSettings): string =>
  resize.resizeEnabled === 0
    ? 'No resize'
    : `${resize.resizeWidth} × ${resize.resizeHeight} nearest-center`;

const levelsValueLabel = (levels: LevelsEditSettings): string =>
  levels.levelsEnabled === 0
    ? 'No levels'
    : `input ${levels.inputBlack}–${levels.inputWhite} → output ${levels.outputBlack}–${levels.outputWhite}`;

const channelGainsValueLabel = (gains: ChannelGainsEditSettings): string =>
  gains.channelGainsEnabled === 0
    ? 'No channel gains'
    : `R/G/B = ${gains.redGain}%/${gains.greenGain}%/${gains.blueGain}%`;

const readAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('The selected file could not be read as an image.'));
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error('The selected file could not be read.'));
    reader.readAsDataURL(file);
  });

const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

const formatTimestamp = (value: string): string =>
  new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));

const demoSource = (): string => {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#0f766e" />
          <stop offset="0.5" stop-color="#2563eb" />
          <stop offset="1" stop-color="#7c3aed" />
        </linearGradient>
        <radialGradient id="sun">
          <stop offset="0" stop-color="#fff7c2" />
          <stop offset="1" stop-color="#f59e0b" />
        </radialGradient>
      </defs>
      <rect width="1200" height="800" fill="url(#sky)" />
      <circle cx="890" cy="220" r="105" fill="url(#sun)" opacity="0.92" />
      <path d="M0 620 L250 360 L430 560 L650 300 L900 610 L1080 430 L1200 560 L1200 800 L0 800 Z" fill="#111827" opacity="0.72" />
      <path d="M0 690 C250 620 430 760 670 670 C890 590 1030 710 1200 640 L1200 800 L0 800 Z" fill="#052e2b" opacity="0.82" />
      <text x="70" y="120" fill="white" font-family="system-ui, sans-serif" font-size="58" font-weight="700">ImageVC</text>
      <text x="73" y="170" fill="white" opacity="0.78" font-family="system-ui, sans-serif" font-size="26">Edit. Commit. Branch. Compare.</text>
    </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
};

const prepareNewSourceReplacement = async (
  rawSourceName: string,
  sourceDataUrl: string,
  now: number,
): Promise<ValidatedVerifiedReplacement> => {
  const sourceName = canonicalSourceName(rawSourceName);
  const decodedSource = decodeSourceDataUrl(sourceDataUrl);
  const [sourceHash, imageInfo] = await Promise.all([
    hashSourceBytes(decodedSource.bytes),
    validateImageSourceDimensions(sourceDataUrl, decodedSource),
  ]);
  const repository = await createVerifiedImageRepository({
    sourceHash,
    sourceName,
    now,
  });
  return {
    sourceName,
    sourceDataUrl,
    sourceHash,
    repository,
    workingEdits: { ...DEFAULT_EDITS },
    imageInfo,
    mergeBranch: '',
    mergePreview: null,
    pendingMerge: null,
    pendingPatch: null,
    stashes: [],
    restoredPendingPatch: null,
    commitMessage: '',
    notice: `Imported ${sourceName}. Make an edit and commit it.`,
  };
};

interface SliderProps {
  definition: (typeof EDIT_CONTROLS)[number];
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}

const Slider = ({ definition, value, disabled = false, onChange }: SliderProps) => (
  <label className="control">
    <span className="control__heading">
      <span>{definition.label}</span>
      <output>
        {value}
        {definition.suffix}
      </output>
    </span>
    <input
      aria-label={definition.label}
      type="range"
      min={definition.min}
      max={definition.max}
      step={definition.step}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(Number(event.target.value))}
    />
  </label>
);

declare global {
  interface Window {
    __IMAGEVC_TEST_HISTORY_OPERATION__?: (
      operation: Exclude<HistoryOperation, null>,
      controls?: {
        invalidateProjectGeneration: () => void;
      },
    ) => Promise<void>;
    __IMAGEVC_TEST_MIGRATION_OPERATION__?: () => Promise<void>;
    __IMAGEVC_TEST_SERVER_RENDER_OPERATION__?: (
      stage: 'after-upload' | 'after-render',
    ) => Promise<void>;
    __IMAGEVC_TEST_PATCH_OPERATION__?: (
      stage:
        | 'after-revision-patch'
        | 'after-import-verify'
        | 'after-stash-patch'
        | 'before-review-publish'
        | 'after-scalar-resolution'
        | 'after-crop-resolution'
        | 'after-resize-resolution'
        | 'after-levels-resolution'
        | 'after-channel-gains-resolution'
        | 'after-apply',
    ) => Promise<void>;
  }
}

const waitForHistoryOperationTestHook = async (
  operation: Exclude<HistoryOperation, null>,
  controls?: {
    invalidateProjectGeneration: () => void;
  },
): Promise<void> => {
  await window.__IMAGEVC_TEST_HISTORY_OPERATION__?.(operation, controls);
};

const waitForMigrationOperationTestHook = async (): Promise<void> => {
  await window.__IMAGEVC_TEST_MIGRATION_OPERATION__?.();
};

const waitForServerRenderTestHook = async (
  stage: 'after-upload' | 'after-render',
): Promise<void> => {
  await window.__IMAGEVC_TEST_SERVER_RENDER_OPERATION__?.(stage);
};

const waitForPatchOperationTestHook = async (
  stage:
    | 'after-revision-patch'
    | 'after-import-verify'
    | 'after-stash-patch'
    | 'before-review-publish'
    | 'after-scalar-resolution'
    | 'after-crop-resolution'
    | 'after-resize-resolution'
    | 'after-levels-resolution'
    | 'after-channel-gains-resolution'
    | 'after-apply',
): Promise<void> => {
  await window.__IMAGEVC_TEST_PATCH_OPERATION__?.(stage);
};

export default function Home({ environment }: { environment?: EditorEnvironment } = {}) {
  const [hydrated, setHydrated] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const bundleInputRef = useRef<HTMLInputElement>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);
  const patchInputRef = useRef<HTMLInputElement>(null);
  const olderMigrationInputRef = useRef<HTMLInputElement>(null);
  const olderMigrationErrorRef = useRef<HTMLDivElement>(null);
  const previewGenerationRef = useRef(0);
  const processingGenerationRef = useRef(0);
  const exportInProgressRef = useRef(false);
  const exportAbortControllerRef = useRef<AbortController | null>(null);
  const projectGenerationRef = useRef(0);
  const historyOperationGenerationRef = useRef(0);
  const orientationMigrationGenerationRef = useRef(0);
  const serverRenderGenerationRef = useRef(0);
  const patchReviewOperationGenerationRef = useRef<number | null>(0);
  const patchReviewMutationGenerationRef = useRef<number | null>(0);
  const patchReviewMutationActiveRef = useRef<PatchReviewMutationCapture | null>(null);
  const patchExportGenerationRef = useRef<number | null>(0);
  const patchReviewCommitMessageRef = useRef<ReturnType<
    typeof capturePatchReviewCommitMessage
  > | null>(null);
  const historyOperationRef = useRef<{
    operation: Exclude<HistoryOperation, null>;
    generation: number;
  } | null>(null);

  const [sourceName, setSourceName] = useState('');
  const [sourceDataUrl, setSourceDataUrl] = useState<string | null>(null);
  const [sourceHash, setSourceHash] = useState<SourceHash | null>(null);
  const [repository, setRepository] = useState<VerifiedImageRepositoryState | null>(null);
  const [workingEdits, setWorkingEdits] = useState<EditSettings>({ ...DEFAULT_EDITS });
  const [imageInfo, setImageInfo] = useState<ImageInfo | null>(null);
  const [commitMessage, setCommitMessage] = useState('');
  const commitMessageRef = useRef(commitMessage);
  commitMessageRef.current = commitMessage;
  const replaceCommitMessage = (next: string): void => {
    commitMessageRef.current = next;
    setCommitMessage(next);
  };
  const [branchName, setBranchName] = useState('');
  const [mergeBranch, setMergeBranch] = useState('');
  const [mergePreview, setMergePreview] = useState<VerifiedImageMergePreview | null>(null);
  const [pendingMerge, setPendingMerge] = useState<VerifiedPendingImageMerge | null>(null);
  const [stashes, setStashes] = useState<VerifiedImageStash[]>([]);
  const [patchReviewState, setPatchReviewState] = useState<PatchReviewWorkflowState>(() =>
    closedPatchReviewWorkflow(),
  );
  const patchReviewStateRef = useRef(patchReviewState);
  patchReviewStateRef.current = patchReviewState;
  const replacePatchReviewState = (next: PatchReviewWorkflowState): void => {
    patchReviewStateRef.current = next;
    setPatchReviewState(next);
  };
  const [patchReviewMutationActive, setPatchReviewMutationActive] = useState(false);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [projectGeneration, setProjectGeneration] = useState(0);
  const [historyOperation, setHistoryOperation] = useState<HistoryOperation>(null);
  const [revisionWorkspaceOpen, setRevisionWorkspaceOpen] = useState(false);
  const [revisionWorkspaceInitialSelection, setRevisionWorkspaceInitialSelection] = useState<{
    leftRevisionId: VerifiedImageRevision['id'];
    rightRevisionId: VerifiedImageRevision['id'];
    leftBranch: string;
    rightBranch: string;
  } | null>(null);
  const [cropWorkspaceOpen, setCropWorkspaceOpen] = useState(false);
  const [resizeWorkspaceOpen, setResizeWorkspaceOpen] = useState(false);
  const [toneWorkspaceOpen, setToneWorkspaceOpen] = useState(false);
  const [toneConflictTarget, setToneConflictTarget] = useState<'levels' | 'channelGains' | null>(
    null,
  );
  const [stashWorkspaceOpen, setStashWorkspaceOpen] = useState(false);
  const [notice, setNotice] = useState('Open an image or load the demo to begin.');
  const [orientationMigrationState, setOrientationMigrationState] =
    useState<OrientationMigrationState>({ status: 'idle', generation: 0 });
  const [serverRenderState, setServerRenderState] = useState<ServerRenderWorkflowState>({
    status: 'idle',
    generation: 0,
    cache: null,
  });

  useEffect(() => {
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (orientationMigrationState.status === 'error') {
      olderMigrationErrorRef.current?.focus();
    }
  }, [orientationMigrationState.generation, orientationMigrationState.status]);

  useEffect(
    () => () => {
      orientationMigrationGenerationRef.current += 1;
      const advanced = nextPatchReviewOperationGeneration(
        patchReviewOperationGenerationRef.current,
      );
      patchReviewOperationGenerationRef.current =
        advanced.status === 'advanced' ? advanced.generation : null;
      const mutationAdvanced = nextPatchReviewMutationGeneration(
        patchReviewMutationGenerationRef.current,
      );
      patchReviewMutationGenerationRef.current =
        mutationAdvanced.status === 'advanced' ? mutationAdvanced.generation : null;
      patchReviewMutationActiveRef.current = null;
      const exportAdvanced = nextPatchExportGeneration(patchExportGenerationRef.current);
      patchExportGenerationRef.current =
        exportAdvanced.status === 'advanced' ? exportAdvanced.generation : null;
      patchReviewCommitMessageRef.current = null;
    },
    [],
  );

  const serverRenderStateRef = useRef(serverRenderState);
  serverRenderStateRef.current = serverRenderState;
  const liveEditorStateRef = useRef({
    sourceName,
    sourceDataUrl,
    sourceHash,
    repository,
    workingEdits,
    imageInfo,
    pendingMerge,
    pendingPatch:
      patchReviewState.status === 'reviewing' ? patchReviewState.restored.pendingPatch : null,
    stashes,
    commitMessage,
  });
  liveEditorStateRef.current = {
    sourceName,
    sourceDataUrl,
    sourceHash,
    repository,
    workingEdits,
    imageInfo,
    pendingMerge,
    pendingPatch:
      patchReviewState.status === 'reviewing' ? patchReviewState.restored.pendingPatch : null,
    stashes,
    commitMessage,
  };

  const currentRevision = useMemo(
    () => (repository ? getVerifiedCurrentRevision(repository) : null),
    [repository],
  );
  const currentSnapshot = useMemo(
    () => (repository ? getVerifiedCurrentSnapshot(repository) : null),
    [repository],
  );
  const history = useMemo(
    () => (repository ? getVerifiedBranchHistory(repository) : []),
    [repository],
  );
  const branchNames = useMemo(
    () => (repository ? Object.keys(repository.branches).sort() : []),
    [repository],
  );
  const mergeCandidates = repository
    ? branchNames.filter((name) => name !== repository.currentBranch)
    : [];
  const isDirty = currentSnapshot ? !editsEqual(currentSnapshot.edits, workingEdits) : false;
  const serverRenderActive =
    serverRenderState.status === 'uploading' || serverRenderState.status === 'rendering';
  const serverRenderEligibilityResult = useMemo(
    () =>
      serverRenderEligibility({
        sourceDataUrl,
        repository,
        workingEdits,
        pendingMerge,
        operationActive:
          Boolean(historyOperation) ||
          serverRenderActive ||
          patchReviewState.status === 'reviewing',
      }),
    [
      historyOperation,
      patchReviewState.status,
      pendingMerge,
      repository,
      serverRenderActive,
      sourceDataUrl,
      workingEdits,
    ],
  );
  const unresolvedConflicts = mergePreview
    ? mergePreview.conflicts.filter((conflict) => !pendingMerge?.resolutions[conflict.key])
    : [];
  const unresolvedCropConflict = Boolean(
    mergePreview?.cropConflict && !pendingMerge?.cropResolution,
  );
  const unresolvedResizeConflict = Boolean(
    mergePreview?.resizeConflict && !pendingMerge?.resizeResolution,
  );
  const unresolvedLevelsConflict = Boolean(
    mergePreview?.levelsConflict && !pendingMerge?.levelsResolution,
  );
  const unresolvedChannelGainsConflict = Boolean(
    mergePreview?.channelGainsConflict && !pendingMerge?.channelGainsResolution,
  );
  const unresolvedConflictCount =
    unresolvedConflicts.length +
    (unresolvedCropConflict ? 1 : 0) +
    (unresolvedResizeConflict ? 1 : 0) +
    (unresolvedLevelsConflict ? 1 : 0) +
    (unresolvedChannelGainsConflict ? 1 : 0);
  const canCommit = Boolean(
    repository &&
      !historyOperation &&
      patchReviewState.status !== 'reviewing' &&
      (mergePreview
        ? pendingMerge && unresolvedConflictCount === 0
        : isDirty || isMetadataOnlyCommitEligible(repository, workingEdits, commitMessage)),
  );
  const workingEditsLocked =
    historyOperationLocksWorkingEdits(historyOperation) || patchReviewState.status === 'reviewing';
  const hasProtectedWork = Boolean(
    repository &&
      (isDirty || mergePreview || patchReviewState.status === 'reviewing' || historyOperation),
  );

  const beginHistoryOperation = (operation: Exclude<HistoryOperation, null>): number | null => {
    if (historyOperationRef.current) return null;
    if (
      operation === 'new-source' ||
      operation === 'project-import' ||
      operation === 'bundle-import'
    ) {
      const advanced = nextPatchReviewOperationGeneration(
        patchReviewOperationGenerationRef.current,
      );
      patchReviewOperationGenerationRef.current =
        advanced.status === 'advanced' ? advanced.generation : null;
      patchReviewCommitMessageRef.current = null;
      invalidatePatchReviewMutations();
      invalidatePatchExports();
    }
    const generation = historyOperationGenerationRef.current + 1;
    historyOperationGenerationRef.current = generation;
    historyOperationRef.current = { operation, generation };
    setHistoryOperation(operation);
    return generation;
  };

  const isHistoryOperationCurrent = (
    operation: Exclude<HistoryOperation, null>,
    generation: number,
  ): boolean => {
    const current = historyOperationRef.current;
    return current?.operation === operation && current.generation === generation;
  };

  const finishHistoryOperation = (
    operation: Exclude<HistoryOperation, null>,
    generation: number,
  ): void => {
    if (!isHistoryOperationCurrent(operation, generation)) return;
    historyOperationRef.current = null;
    setHistoryOperation(null);
  };

  const advanceProjectGeneration = (): void => {
    const advanced = nextPatchReviewOperationGeneration(patchReviewOperationGenerationRef.current);
    patchReviewOperationGenerationRef.current =
      advanced.status === 'advanced' ? advanced.generation : null;
    patchReviewCommitMessageRef.current = null;
    invalidatePatchReviewMutations();
    invalidatePatchExports();
    projectGenerationRef.current += 1;
    setProjectGeneration(projectGenerationRef.current);
  };

  const beginPatchReviewOperation = (
    stashCollectionIdentity: object | null = null,
  ): PatchReviewOperationCapture | null => {
    const advanced = nextPatchReviewOperationGeneration(patchReviewOperationGenerationRef.current);
    if (advanced.status === 'exhausted') {
      patchReviewOperationGenerationRef.current = null;
      patchReviewCommitMessageRef.current = null;
      setNotice('Patch operations are unavailable because their freshness counter is exhausted.');
      return null;
    }
    patchReviewOperationGenerationRef.current = advanced.generation;
    patchReviewCommitMessageRef.current = null;
    return capturePatchReviewOperation(
      advanced.generation,
      captureCurrentEditorState(),
      commitMessageRef.current,
      stashCollectionIdentity,
    );
  };

  const invalidatePatchReviewOperations = (): void => {
    const advanced = nextPatchReviewOperationGeneration(patchReviewOperationGenerationRef.current);
    patchReviewOperationGenerationRef.current =
      advanced.status === 'advanced' ? advanced.generation : null;
    patchReviewCommitMessageRef.current = null;
    invalidatePatchReviewMutations();
  };

  const currentReviewState = (): ReviewingPatchReviewWorkflow | null =>
    patchReviewStateRef.current.status === 'reviewing' ? patchReviewStateRef.current : null;

  const beginPatchReviewMutation = (
    state: ReviewingPatchReviewWorkflow,
    requireIdle = false,
  ): PatchReviewMutationCapture | null => {
    if (requireIdle && !canBeginPatchReviewApply(patchReviewMutationActiveRef.current !== null)) {
      return null;
    }
    const advanced = nextPatchReviewMutationGeneration(patchReviewMutationGenerationRef.current);
    if (advanced.status === 'exhausted') {
      patchReviewMutationGenerationRef.current = null;
      patchReviewMutationActiveRef.current = null;
      setPatchReviewMutationActive(false);
      setNotice(
        'Patch review changes are unavailable because their freshness counter is exhausted.',
      );
      return null;
    }
    patchReviewMutationGenerationRef.current = advanced.generation;
    const capture = capturePatchReviewMutation(
      advanced.generation,
      state,
      commitMessageRef.current,
    );
    const visibleReview = currentReviewState();
    if (
      !isPatchReviewMutationCaptureCurrent(
        capture,
        patchReviewMutationGenerationRef.current,
        visibleReview,
        commitMessageRef.current,
      )
    ) {
      patchReviewMutationActiveRef.current = null;
      setPatchReviewMutationActive(false);
      return null;
    }
    patchReviewMutationActiveRef.current = capture;
    setPatchReviewMutationActive(true);
    return capture;
  };

  const isPatchReviewMutationCurrent = (capture: PatchReviewMutationCapture): boolean =>
    isPatchReviewMutationCaptureCurrent(
      capture,
      patchReviewMutationGenerationRef.current,
      currentReviewState(),
      commitMessageRef.current,
    );

  const finishPatchReviewMutation = (capture: PatchReviewMutationCapture): void => {
    if (patchReviewMutationActiveRef.current?.generation !== capture.generation) return;
    patchReviewMutationActiveRef.current = null;
    setPatchReviewMutationActive(false);
  };

  const invalidatePatchReviewMutations = (): void => {
    const advanced = nextPatchReviewMutationGeneration(patchReviewMutationGenerationRef.current);
    patchReviewMutationGenerationRef.current =
      advanced.status === 'advanced' ? advanced.generation : null;
    patchReviewMutationActiveRef.current = null;
    setPatchReviewMutationActive(false);
  };

  const beginPatchExport = (): number | null => {
    const advanced = nextPatchExportGeneration(patchExportGenerationRef.current);
    if (advanced.status === 'exhausted') {
      patchExportGenerationRef.current = null;
      setNotice('Patch exports are unavailable because their freshness counter is exhausted.');
      return null;
    }
    patchExportGenerationRef.current = advanced.generation;
    return advanced.generation;
  };

  const invalidatePatchExports = (): void => {
    const advanced = nextPatchExportGeneration(patchExportGenerationRef.current);
    patchExportGenerationRef.current = advanced.status === 'advanced' ? advanced.generation : null;
  };

  const captureCurrentEditorState = () => {
    const current = liveEditorStateRef.current;
    return captureEditorState(
      projectGenerationRef.current,
      current.sourceName,
      current.sourceDataUrl,
      current.sourceHash,
      current.repository,
      current.workingEdits,
      current.pendingMerge,
      current.pendingPatch,
    );
  };

  const isPatchReviewOperationCurrent = (
    capture: PatchReviewOperationCapture,
    selectedObjectStillExists = true,
  ): boolean =>
    isPatchReviewOperationCaptureCurrent(
      capture,
      patchReviewOperationGenerationRef.current,
      isCapturedEditorStateCurrent(capture.editorState, captureCurrentEditorState()),
      commitMessageRef.current,
      liveEditorStateRef.current.stashes,
      selectedObjectStillExists,
    );

  const replaceServerRenderState = (next: ServerRenderWorkflowState): void => {
    serverRenderStateRef.current = next;
    setServerRenderState(next);
  };

  const advanceServerRenderGeneration = (): number => {
    const generation = nextServerRenderGeneration(serverRenderGenerationRef.current);
    serverRenderGenerationRef.current = generation;
    return generation;
  };

  const confirmDiscardProtectedWork = (action: string): boolean => {
    if (!hasProtectedWork) return true;
    const work = historyOperation
      ? 'a history operation in progress'
      : mergePreview
        ? 'a pending merge'
        : patchReviewState.status === 'reviewing'
          ? 'a pending patch review'
          : 'uncommitted image edits';
    return window.confirm(`You have ${work}. Discard that work and ${action}?`);
  };

  useEffect(() => {
    if (!sourceDataUrl) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const controller = new AbortController();
    const previewGeneration = previewGenerationRef.current + 1;
    previewGenerationRef.current = previewGeneration;
    void drawImagePreview(canvas, sourceDataUrl, workingEdits, compareOriginal, {
      signal: controller.signal,
    })
      .then((info) => {
        if (!controller.signal.aborted && previewGeneration === previewGenerationRef.current) {
          setImageInfo(info);
        }
      })
      .catch((error: unknown) => {
        if (
          !controller.signal.aborted &&
          previewGeneration === previewGenerationRef.current &&
          !isAbortError(error)
        ) {
          setNotice(error instanceof Error ? error.message : 'The image preview failed.');
        }
      });

    return () => {
      controller.abort();
    };
  }, [compareOriginal, projectGeneration, sourceDataUrl, workingEdits]);

  useEffect(() => {
    processingGenerationRef.current += 1;
    if (exportAbortControllerRef.current) {
      exportAbortControllerRef.current.abort();
      setNotice('PNG export cancelled because the source, project, or working edits changed.');
    }
  }, [projectGeneration, sourceDataUrl, workingEdits]);

  useEffect(
    () => () => {
      exportAbortControllerRef.current?.abort();
    },
    [],
  );

  useEffect(
    () => () => {
      serverRenderGenerationRef.current = nextServerRenderGeneration(
        serverRenderGenerationRef.current,
      );
    },
    [],
  );

  useEffect(() => {
    setServerRenderState((current) => {
      if (current.status === 'uploading' || current.status === 'rendering') {
        const generation = nextServerRenderGeneration(serverRenderGenerationRef.current);
        serverRenderGenerationRef.current = generation;
        const next: ServerRenderWorkflowState = {
          status: 'error',
          generation,
          message:
            'Server rendering was cancelled because the open editor changed before completion.',
          cache: current.cache ? copyServerRenderCache(current.cache) : null,
        };
        serverRenderStateRef.current = next;
        return next;
      }
      if (current.status === 'ready' || current.status === 'error') {
        const next: ServerRenderWorkflowState = {
          status: 'idle',
          generation: current.generation,
          cache:
            current.status === 'ready'
              ? copyServerRenderCache(current.cache)
              : current.cache
                ? copyServerRenderCache(current.cache)
                : null,
        };
        serverRenderStateRef.current = next;
        return next;
      }
      return current;
    });
  }, [
    currentRevision?.id,
    currentSnapshot?.id,
    isDirty,
    pendingMerge,
    projectGeneration,
    repository?.currentBranch,
    sourceDataUrl,
    sourceHash,
    sourceName,
  ]);

  useEffect(() => {
    if (environment || !hasProtectedWork) return;
    const protectUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protectUnload);
    return () => window.removeEventListener('beforeunload', protectUnload);
  }, [environment, hasProtectedWork]);

  const clearMerge = (): void => {
    setMergePreview(null);
    setPendingMerge(null);
  };

  const openToneWorkspace = (conflictTarget: 'levels' | 'channelGains' | null = null): void => {
    setToneConflictTarget(conflictTarget);
    setToneWorkspaceOpen(true);
  };

  const closeToneWorkspace = (): void => {
    setToneWorkspaceOpen(false);
    setToneConflictTarget(null);
  };

  const applyReplacement = (replacement: ValidatedVerifiedReplacement): void => {
    setCropWorkspaceOpen(false);
    setResizeWorkspaceOpen(false);
    closeToneWorkspace();
    setRevisionWorkspaceOpen(false);
    setRevisionWorkspaceInitialSelection(null);
    setStashWorkspaceOpen(false);
    advanceProjectGeneration();
    setSourceName(replacement.sourceName);
    setSourceDataUrl(replacement.sourceDataUrl);
    setSourceHash(replacement.sourceHash);
    setRepository(replacement.repository);
    setWorkingEdits(replacement.workingEdits);
    setImageInfo(replacement.imageInfo);
    replaceCommitMessage(replacement.commitMessage);
    setBranchName('');
    setMergeBranch(replacement.mergeBranch);
    setMergePreview(replacement.mergePreview);
    setPendingMerge(replacement.pendingMerge);
    setStashes(replacement.stashes);
    const patchGeneration = patchReviewOperationGenerationRef.current;
    if (replacement.restoredPendingPatch && patchGeneration !== null) {
      patchReviewCommitMessageRef.current = capturePatchReviewCommitMessage(
        replacement.commitMessage,
        null,
        patchGeneration,
      );
      replacePatchReviewState(
        resumePatchReviewWorkflow(
          {
            projectGeneration: projectGenerationRef.current,
            sourceHash: replacement.sourceHash,
            sourceWidth: replacement.imageInfo.originalWidth,
            sourceHeight: replacement.imageInfo.originalHeight,
            repository: replacement.repository,
            workingEdits: replacement.workingEdits,
            pendingMerge: false,
          },
          replacement.restoredPendingPatch,
          patchGeneration,
        ),
      );
    } else {
      patchReviewCommitMessageRef.current = null;
      replacePatchReviewState(closedPatchReviewWorkflow());
    }
    setCompareOriginal(false);
    setNotice(replacement.notice);
  };

  const loadImageFile = async (file: File): Promise<void> => {
    if (historyOperationRef.current) {
      setNotice('Wait for the current history operation before opening another image.');
      return;
    }
    if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
      setNotice('Choose a PNG or JPEG image file.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_SOURCE_BYTES) {
      setNotice('The selected image must be between 1 byte and 32 MiB.');
      return;
    }
    if (
      !(environment
        ? await environment.confirmDocumentReplacement('open another image')
        : confirmDiscardProtectedWork('open another image'))
    ) {
      setNotice('Kept the current working tree. The selected image was not opened.');
      return;
    }
    const operationGeneration = beginHistoryOperation('new-source');
    if (operationGeneration === null) return;
    const captured = captureCurrentEditorState();
    setNotice('Opening image…');
    try {
      const replacement = await prepareNewSourceReplacement(
        file.name,
        await readAsDataUrl(file),
        Date.now(),
      );
      await waitForHistoryOperationTestHook('new-source');
      if (
        !isHistoryOperationCurrent('new-source', operationGeneration) ||
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState())
      ) {
        setNotice('The image finished opening after the editor changed, so it was not applied.');
        return;
      }
      applyReplacement(replacement);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The image could not be opened.');
    } finally {
      finishHistoryOperation('new-source', operationGeneration);
    }
  };

  const handleImageInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file) void loadImageFile(file);
    event.target.value = '';
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void loadImageFile(file);
  };

  const updateEdit = (key: ScalarEditSettingKey, value: number): void => {
    if (patchReviewState.status === 'reviewing') {
      setNotice('Apply or cancel the pending patch review before changing working edits.');
      return;
    }
    setWorkingEdits((current) => ({ ...current, [key]: value }));
    if (mergePreview?.conflicts.some((conflict) => conflict.key === key)) {
      setPendingMerge((current) =>
        current
          ? {
              ...current,
              resolutions: {
                ...current.resolutions,
                [key]: { choice: 'custom', value },
              },
            }
          : current,
      );
    }
  };

  const resetOrientation = (): void => {
    updateEdit('rotationQuarterTurns', 0);
    updateEdit('flipHorizontal', 0);
    updateEdit('flipVertical', 0);
  };

  const resolveConflict = (
    key: ScalarEditSettingKey,
    value: number,
    resolution: ImageMergeResolutionChoice,
  ): void => {
    setWorkingEdits((current) => ({ ...current, [key]: value }));
    setPendingMerge((current) =>
      current
        ? {
            ...current,
            resolutions: {
              ...current.resolutions,
              [key]: { choice: resolution, value },
            },
          }
        : current,
    );
    setNotice(`Resolved ${editLabel(key)} using ${resolution}.`);
  };

  const resolveCropConflict = (
    value: CropEditSettings,
    resolution: ImageMergeResolutionChoice,
  ): void => {
    setWorkingEdits((current) => ({ ...current, ...value }));
    setPendingMerge((current) =>
      current
        ? {
            ...current,
            cropResolution: {
              choice: resolution,
              value: { ...value },
            },
          }
        : current,
    );
    setNotice(`Resolved the grouped crop conflict using ${resolution}.`);
  };

  const resolveResizeConflict = (
    value: ResizeEditSettings,
    resolution: ImageMergeResolutionChoice,
  ): void => {
    setWorkingEdits((current) => ({ ...current, ...value }));
    setPendingMerge((current) =>
      current
        ? {
            ...current,
            resizeResolution: {
              choice: resolution,
              value: { ...value },
            },
          }
        : current,
    );
    setNotice(`Resolved the grouped resize conflict using ${resolution}.`);
  };

  const resolveLevelsConflict = (
    value: LevelsEditSettings,
    resolution: ImageMergeResolutionChoice,
  ): void => {
    setWorkingEdits((current) => ({ ...current, ...value }));
    setPendingMerge((current) =>
      current
        ? {
            ...current,
            levelsResolution: { choice: resolution, value: { ...value } },
          }
        : current,
    );
    setNotice(`Resolved the grouped levels conflict using ${resolution}.`);
  };

  const resolveChannelGainsConflict = (
    value: ChannelGainsEditSettings,
    resolution: ImageMergeResolutionChoice,
  ): void => {
    setWorkingEdits((current) => ({ ...current, ...value }));
    setPendingMerge((current) =>
      current
        ? {
            ...current,
            channelGainsResolution: { choice: resolution, value: { ...value } },
          }
        : current,
    );
    setNotice(`Resolved the grouped channel-gains conflict using ${resolution}.`);
  };

  const commit = async (): Promise<void> => {
    if (!repository) return;
    if (historyOperationRef.current) {
      setNotice('Wait for the current history operation before committing again.');
      return;
    }
    if (mergePreview && !pendingMerge) {
      setNotice('The pending merge state is unavailable. Cancel and prepare the merge again.');
      return;
    }
    if (mergePreview && unresolvedConflictCount > 0) {
      setNotice(
        `Resolve ${unresolvedConflictCount} remaining merge conflict${unresolvedConflictCount === 1 ? '' : 's'} before committing.`,
      );
      return;
    }
    if (!canCommit) return;

    const operation = mergePreview ? 'merge' : 'commit';
    const operationGeneration = beginHistoryOperation(operation);
    if (operationGeneration === null) return;
    const captured = captureCurrentEditorState();
    const capturedRepository = repository;
    const capturedEdits = { ...workingEdits };
    const capturedIncomingBranch = mergePreview?.incomingBranch ?? '';
    const capturedPendingMerge = pendingMerge;
    const message = mergePreview
      ? canonicalCommitMessage(
          commitMessage,
          `Merge ${capturedIncomingBranch} into ${repository.currentBranch}`,
        )
      : canonicalCommitMessage(commitMessage, 'Update image');
    setNotice(mergePreview ? 'Merging…' : 'Committing…');

    try {
      let next: VerifiedImageRepositoryState;
      if (mergePreview) {
        if (!capturedPendingMerge) {
          throw new Error(
            'The pending merge state is unavailable. Cancel and prepare the merge again.',
          );
        }
        next = await commitVerifiedImageMerge(
          capturedRepository,
          capturedIncomingBranch,
          capturedEdits,
          message,
          capturedPendingMerge,
        );
      } else {
        next = await commitVerifiedImageRevision(capturedRepository, capturedEdits, message);
      }
      await waitForHistoryOperationTestHook(operation);
      if (
        !isHistoryOperationCurrent(operation, operationGeneration) ||
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState()) ||
        !editsEqual(capturedEdits, liveEditorStateRef.current.workingEdits)
      ) {
        setNotice(
          `${mergePreview ? 'Merge' : 'Commit'} finished after the editor changed, so its stale result was not applied.`,
        );
        return;
      }
      const revision = getVerifiedCurrentRevision(next);
      const snapshot = getVerifiedCurrentSnapshot(next);
      invalidatePatchReviewOperations();
      setRepository(next);
      setWorkingEdits({ ...snapshot.edits });
      replaceCommitMessage('');
      clearMerge();
      setNotice(
        revision.mergeParentId
          ? `Merged ${capturedIncomingBranch || 'branch'} as ${shortRevisionId(revision.id)}.`
          : `Committed ${shortRevisionId(revision.id)} on ${next.currentBranch}.`,
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The revision could not be committed.');
    } finally {
      finishHistoryOperation(operation, operationGeneration);
    }
  };

  const createBranch = (): void => {
    if (!repository) return;
    if (historyOperationRef.current) {
      setNotice('Wait for the current history operation before creating a branch.');
      return;
    }
    if (mergePreview) {
      setNotice('Finish or cancel the pending merge before creating another branch.');
      return;
    }
    if (patchReviewState.status === 'reviewing') {
      setNotice('Apply or cancel the pending patch review before creating a branch.');
      return;
    }
    try {
      const previousBranch = repository.currentBranch;
      const preservedEdits = { ...workingEdits };
      const next = createVerifiedImageBranch(repository, branchName);
      invalidatePatchReviewOperations();
      setRepository(next);
      setWorkingEdits(preservedEdits);
      setBranchName('');
      setMergeBranch(previousBranch);
      clearMerge();
      replaceCommitMessage('');
      setNotice(
        isDirty
          ? `Created ${next.currentBranch}; uncommitted edits remain in the working tree.`
          : `Created and checked out branch ${next.currentBranch}.`,
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The branch could not be created.');
    }
  };

  const createBranchFromRevision = (revision: VerifiedImageRevision): void => {
    if (!repository) return;
    if (
      isDirty ||
      mergePreview ||
      patchReviewState.status === 'reviewing' ||
      historyOperationRef.current
    ) {
      setNotice('Commit or discard the current working tree before branching from history.');
      return;
    }
    const visibleRevisionId = shortRevisionId(revision.id);
    const requested = window.prompt(`Branch from ${visibleRevisionId}`, 'experiment');
    if (!requested) return;
    try {
      const previousBranch = repository.currentBranch;
      const next = createVerifiedImageBranch(repository, requested, revision.id);
      invalidatePatchReviewOperations();
      setRepository(next);
      setWorkingEdits(restoreVerifiedImageRevisionToWorkingEdits(next, revision.id));
      setMergeBranch(previousBranch);
      clearMerge();
      replaceCommitMessage('');
      setNotice(`Created ${next.currentBranch} from ${visibleRevisionId}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The branch could not be created.');
    }
  };

  const checkoutBranch = (name: string): void => {
    if (!repository) return;
    if (
      isDirty ||
      mergePreview ||
      patchReviewState.status === 'reviewing' ||
      historyOperationRef.current
    ) {
      setNotice('Commit or discard the current working tree before checking out another branch.');
      return;
    }
    try {
      const next = checkoutVerifiedImageBranch(repository, name);
      invalidatePatchReviewOperations();
      setRepository(next);
      setWorkingEdits({ ...getVerifiedCurrentSnapshot(next).edits });
      setMergeBranch(Object.keys(next.branches).find((branch) => branch !== name) ?? '');
      clearMerge();
      replaceCommitMessage('');
      setCompareOriginal(false);
      setNotice(`Checked out ${name}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The branch could not be checked out.');
    }
  };

  const restoreRevision = (revision: VerifiedImageRevision): void => {
    if (!repository) return;
    if (
      isDirty ||
      mergePreview ||
      patchReviewState.status === 'reviewing' ||
      historyOperationRef.current
    ) {
      setNotice('Commit or discard the current working tree before restoring another revision.');
      return;
    }
    setWorkingEdits(restoreVerifiedImageRevisionToWorkingEdits(repository, revision.id));
    setCompareOriginal(false);
    setNotice(`Restored ${shortRevisionId(revision.id)} into the working tree. Commit to keep it.`);
  };

  const restoreRevisionFromWorkspace = (revisionId: VerifiedImageRevision['id']): boolean => {
    if (!repository || historyOperationRef.current) {
      setNotice('Wait for the current history operation before restoring another revision.');
      return false;
    }
    if (
      (isDirty || mergePreview || patchReviewState.status === 'reviewing') &&
      !confirmDiscardProtectedWork('restore the selected revision')
    ) {
      return false;
    }
    const revision = repository.revisions[revisionId];
    if (!revision) {
      setNotice('The selected revision is no longer available.');
      return false;
    }
    clearMerge();
    replaceCommitMessage('');
    setWorkingEdits(restoreVerifiedImageRevisionToWorkingEdits(repository, revision.id));
    setCompareOriginal(false);
    setNotice(`Restored ${shortRevisionId(revision.id)} into the working tree. Commit to keep it.`);
    return true;
  };

  const branchFromWorkspace = (revisionId: VerifiedImageRevision['id']): boolean => {
    if (!repository || historyOperationRef.current) {
      setNotice('Wait for the current history operation before creating a branch.');
      return false;
    }
    const revision = repository.revisions[revisionId];
    if (!revision) {
      setNotice('The selected revision is no longer available.');
      return false;
    }
    if (
      (isDirty || mergePreview || patchReviewState.status === 'reviewing') &&
      !confirmDiscardProtectedWork('branch from the selected revision')
    ) {
      return false;
    }
    const requested = window.prompt(`Branch from ${shortRevisionId(revision.id)}`, 'experiment');
    if (!requested) return false;
    try {
      const previousBranch = repository.currentBranch;
      const next = createVerifiedImageBranch(repository, requested, revision.id);
      invalidatePatchReviewOperations();
      setRepository(next);
      setWorkingEdits(restoreVerifiedImageRevisionToWorkingEdits(next, revision.id));
      setMergeBranch(previousBranch);
      clearMerge();
      replaceCommitMessage('');
      setNotice(`Created ${next.currentBranch} from ${shortRevisionId(revision.id)}.`);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The branch could not be created.');
      return false;
    }
  };

  const currentPatchContext = (): PatchReviewProjectContext => {
    const current = liveEditorStateRef.current;
    if (!current.repository || !current.sourceHash || !current.imageInfo) {
      throw new Error('Open a verified image project before reviewing a patch.');
    }
    return {
      projectGeneration: projectGenerationRef.current,
      sourceHash: current.sourceHash,
      sourceWidth: current.imageInfo.originalWidth,
      sourceHeight: current.imageInfo.originalHeight,
      repository: current.repository,
      workingEdits: current.workingEdits,
      pendingMerge: current.pendingMerge !== null,
    };
  };

  const openPatchReview = async (
    patch: ImageVcEditPatch,
    operation: PatchReviewOperationCapture,
    selectedObjectStillExists: () => boolean = () => true,
    noticePrefix = '',
  ): Promise<void> => {
    if (historyOperationRef.current) {
      if (isPatchReviewOperationCurrent(operation, selectedObjectStillExists())) {
        setNotice('Wait for the current protected operation before reviewing a patch.');
      }
      return;
    }
    try {
      const current = currentPatchContext();
      const next = await openPatchReviewWorkflow(current, patch, operation.generation);
      await waitForPatchOperationTestHook('before-review-publish');
      if (!isPatchReviewOperationCurrent(operation, selectedObjectStillExists())) return;
      invalidatePatchReviewMutations();
      replacePatchReviewState(next);
      setStashWorkspaceOpen(false);
      setNotice(
        `${noticePrefix}${noticePrefix ? ' ' : ''}Opened patch review with ` +
          `${next.restored.unresolvedCount} unresolved conflict` +
          `${next.restored.unresolvedCount === 1 ? '' : 's'}. Working edits are unchanged.`,
      );
    } catch (error) {
      if (!isPatchReviewOperationCurrent(operation, selectedObjectStillExists())) return;
      setNotice(error instanceof Error ? error.message : 'The patch review could not be opened.');
    }
  };

  const reviewRevisionPatch = (
    revisionId: VerifiedImageRevision['id'],
    kind: 'cherry-pick' | 'revert',
  ): boolean => {
    if (!repository || historyOperationRef.current || patchReviewState.status === 'reviewing') {
      setNotice('Finish the current protected operation before opening another patch review.');
      return false;
    }
    const revision = repository.revisions[revisionId];
    if (!revision || revision.parentId === null) {
      setNotice('Root revisions have no primary-parent patch baseline.');
      return false;
    }
    const operation = beginPatchReviewOperation();
    if (!operation) return false;
    const revisionStillExists = (): boolean =>
      Boolean(liveEditorStateRef.current.repository?.revisions[revisionId]);
    void (async () => {
      try {
        const patch =
          kind === 'cherry-pick'
            ? await createRevisionCherryPickPatch(repository, revisionId)
            : await createRevisionRevertPatch(repository, revisionId);
        await waitForPatchOperationTestHook('after-revision-patch');
        if (!isPatchReviewOperationCurrent(operation, revisionStillExists())) return;
        patchReviewCommitMessageRef.current = capturePatchReviewCommitMessage(
          operation.commitMessage,
          kind === 'cherry-pick'
            ? suggestedCherryPickMessage(patch)
            : suggestedRevertMessage(patch),
          operation.generation,
        );
        await openPatchReview(patch, operation, revisionStillExists);
      } catch (error) {
        if (!isPatchReviewOperationCurrent(operation, revisionStillExists())) return;
        setNotice(
          error instanceof Error ? error.message : 'The revision patch could not be created.',
        );
      }
    })();
    return true;
  };

  const exportPatch = (patch: ImageVcEditPatch): void => {
    downloadBlob(
      new Blob([serializeImageVcEditPatchFile(patch)], { type: 'application/json' }),
      imageVcEditPatchFilename(patch),
    );
    setNotice(`Exported verified edit patch ${patch.patchId}.`);
  };

  const exportRevisionPatch = (revisionId: VerifiedImageRevision['id']): boolean => {
    if (!repository || historyOperationRef.current) return false;
    const generation = beginPatchExport();
    if (generation === null) return false;
    const capture = captureRevisionPatchExport(generation, captureCurrentEditorState(), revisionId);
    const revisionStillExists = (): boolean =>
      Boolean(liveEditorStateRef.current.repository?.revisions[revisionId]);
    const exportIsCurrent = (): boolean =>
      isRevisionPatchExportCaptureCurrent(
        capture,
        patchExportGenerationRef.current,
        isCapturedEditorStateCurrent(capture.editorState, captureCurrentEditorState()),
        revisionId,
        revisionStillExists(),
      );
    void createRevisionCherryPickPatch(repository, revisionId)
      .then((patch) => {
        if (!exportIsCurrent()) return;
        exportPatch(patch);
      })
      .catch((error: unknown) => {
        if (!exportIsCurrent()) return;
        setNotice(
          error instanceof Error ? error.message : 'The revision patch could not be exported.',
        );
      });
    return true;
  };

  const applyPatchReview = async (state: ReviewingPatchReviewWorkflow): Promise<void> => {
    const mutation = beginPatchReviewMutation(state, true);
    if (!mutation) return;
    try {
      const nextEdits = await applyPatchReviewWorkflow(state, currentPatchContext());
      await waitForPatchOperationTestHook('after-apply');
      if (!isPatchReviewMutationCurrent(mutation)) return;
      const messageContext = patchReviewCommitMessageRef.current;
      setWorkingEdits(nextEdits);
      replacePatchReviewState(cancelPatchReviewWorkflow());
      replaceCommitMessage(
        commitMessageAfterPatchApply(
          messageContext,
          mutation.reviewGeneration,
          commitMessageRef.current,
        ),
      );
      invalidatePatchReviewOperations();
      setNotice('Applied the verified patch to working edits. Commit remains explicit.');
    } catch (error) {
      if (!isPatchReviewMutationCurrent(mutation)) return;
      setNotice(error instanceof Error ? error.message : 'The patch could not be applied.');
    } finally {
      finishPatchReviewMutation(mutation);
    }
  };

  const cancelPatchReview = (): void => {
    const reviewGeneration =
      patchReviewStateRef.current.status === 'reviewing'
        ? patchReviewStateRef.current.generationToken
        : -1;
    invalidatePatchReviewOperations();
    replaceCommitMessage(
      commitMessageAfterPatchCancel(
        patchReviewCommitMessageRef.current,
        reviewGeneration,
        commitMessageRef.current,
      ),
    );
    replacePatchReviewState(cancelPatchReviewWorkflow());
    setNotice('Cancelled patch review. Working edits and commit message were not changed.');
  };

  const resolveScalarPatch = async (
    state: ReviewingPatchReviewWorkflow,
    key: ScalarEditSettingKey,
    choice: 'current' | 'target' | 'custom',
    value?: number,
  ): Promise<void> => {
    const mutation = beginPatchReviewMutation(state);
    if (!mutation) return;
    try {
      const next = await resolvePatchScalarConflict(
        state,
        currentPatchContext(),
        key,
        choice,
        value,
      );
      await waitForPatchOperationTestHook('after-scalar-resolution');
      if (!isPatchReviewMutationCurrent(mutation)) return;
      replacePatchReviewState(next);
    } catch (error) {
      if (!isPatchReviewMutationCurrent(mutation)) return;
      setNotice(
        error instanceof Error ? error.message : 'The scalar conflict could not be resolved.',
      );
    } finally {
      finishPatchReviewMutation(mutation);
    }
  };

  const resolveCropPatch = async (
    state: ReviewingPatchReviewWorkflow,
    choice: 'current' | 'target' | 'custom',
    value?: CropEditSettings,
  ): Promise<void> => {
    const mutation = beginPatchReviewMutation(state);
    if (!mutation) return;
    try {
      const next = await resolvePatchCropConflict(state, currentPatchContext(), choice, value);
      await waitForPatchOperationTestHook('after-crop-resolution');
      if (!isPatchReviewMutationCurrent(mutation)) return;
      replacePatchReviewState(next);
    } catch (error) {
      if (!isPatchReviewMutationCurrent(mutation)) return;
      setNotice(
        error instanceof Error ? error.message : 'The crop conflict could not be resolved.',
      );
    } finally {
      finishPatchReviewMutation(mutation);
    }
  };

  const resolveResizePatch = async (
    state: ReviewingPatchReviewWorkflow,
    choice: 'current' | 'target' | 'custom',
    value?: ResizeEditSettings,
  ): Promise<void> => {
    const mutation = beginPatchReviewMutation(state);
    if (!mutation) return;
    try {
      const next = await resolvePatchResizeConflict(state, currentPatchContext(), choice, value);
      await waitForPatchOperationTestHook('after-resize-resolution');
      if (!isPatchReviewMutationCurrent(mutation)) return;
      replacePatchReviewState(next);
    } catch (error) {
      if (!isPatchReviewMutationCurrent(mutation)) return;
      setNotice(
        error instanceof Error ? error.message : 'The resize conflict could not be resolved.',
      );
    } finally {
      finishPatchReviewMutation(mutation);
    }
  };

  const resolveLevelsPatch = async (
    state: ReviewingPatchReviewWorkflow,
    choice: 'current' | 'target' | 'custom',
    value?: LevelsEditSettings,
  ): Promise<void> => {
    const mutation = beginPatchReviewMutation(state);
    if (!mutation) return;
    try {
      const next = await resolvePatchLevelsConflict(state, currentPatchContext(), choice, value);
      await waitForPatchOperationTestHook('after-levels-resolution');
      if (!isPatchReviewMutationCurrent(mutation)) return;
      replacePatchReviewState(next);
    } catch (error) {
      if (!isPatchReviewMutationCurrent(mutation)) return;
      setNotice(
        error instanceof Error ? error.message : 'The levels conflict could not be resolved.',
      );
    } finally {
      finishPatchReviewMutation(mutation);
    }
  };

  const resolveChannelGainsPatch = async (
    state: ReviewingPatchReviewWorkflow,
    choice: 'current' | 'target' | 'custom',
    value?: ChannelGainsEditSettings,
  ): Promise<void> => {
    const mutation = beginPatchReviewMutation(state);
    if (!mutation) return;
    try {
      const next = await resolvePatchChannelGainsConflict(
        state,
        currentPatchContext(),
        choice,
        value,
      );
      await waitForPatchOperationTestHook('after-channel-gains-resolution');
      if (!isPatchReviewMutationCurrent(mutation)) return;
      replacePatchReviewState(next);
    } catch (error) {
      if (!isPatchReviewMutationCurrent(mutation)) return;
      setNotice(
        error instanceof Error
          ? error.message
          : 'The channel-gains conflict could not be resolved.',
      );
    } finally {
      finishPatchReviewMutation(mutation);
    }
  };

  const protectedStashState = () => ({
    pendingMerge: pendingMerge !== null,
    pendingPatch: patchReviewState.status === 'reviewing',
    historyOperation: Boolean(historyOperationRef.current),
    replacementOperation: orientationMigrationState.status === 'migrating',
  });

  const createStash = async (name: string): Promise<boolean> => {
    if (!repository) return false;
    try {
      const captured = captureCurrentEditorState();
      const capturedStashes = stashes;
      const result = await stashWorkingChangesAndReset(
        repository,
        workingEdits,
        stashes,
        name,
        protectedStashState(),
      );
      if (
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState()) ||
        liveEditorStateRef.current.stashes !== capturedStashes
      ) {
        setNotice('Stash creation was cancelled because the editor changed.');
        return false;
      }
      setStashes(result.stashes);
      setWorkingEdits(result.workingEdits);
      replaceCommitMessage('');
      setNotice(result.notice);
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Working edits could not be stashed.');
      return false;
    }
  };

  const applyStash = async (stashId: VerifiedImageStashId): Promise<void> => {
    const operation = beginPatchReviewOperation(stashes);
    if (!operation) return;
    const stashStillExists = (): boolean =>
      liveEditorStateRef.current.stashes.some((stash) => stash.stashId === stashId);
    try {
      const patch = await createPatchFromStash(stashes, stashId);
      await waitForPatchOperationTestHook('after-stash-patch');
      if (!isPatchReviewOperationCurrent(operation, stashStillExists())) return;
      patchReviewCommitMessageRef.current = capturePatchReviewCommitMessage(
        operation.commitMessage,
        null,
        operation.generation,
      );
      await openPatchReview(patch, operation, stashStillExists);
    } catch (error) {
      if (!isPatchReviewOperationCurrent(operation, stashStillExists())) return;
      setNotice(error instanceof Error ? error.message : 'The stash could not be reviewed.');
    }
  };

  const renameStoredStash = (stashId: VerifiedImageStashId, name: string): void => {
    try {
      setStashes(renameStash(stashes, stashId, name, protectedStashState()));
      setNotice('Renamed the stash without changing its identity.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The stash could not be renamed.');
    }
  };

  const dropStoredStash = (stashId: VerifiedImageStashId): void => {
    try {
      setStashes(dropStash(stashes, stashId, true, protectedStashState()));
      setNotice('Dropped the stash. Working edits were not changed.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The stash could not be dropped.');
    }
  };

  const exportStoredStash = async (stashId: VerifiedImageStashId): Promise<void> => {
    const generation = beginPatchExport();
    if (generation === null) return;
    const capture = captureStashPatchExport(
      generation,
      captureCurrentEditorState(),
      stashes,
      stashId,
    );
    const stashStillExists = (): boolean =>
      liveEditorStateRef.current.stashes.some((stash) => stash.stashId === stashId);
    const exportIsCurrent = (): boolean =>
      isStashPatchExportCaptureCurrent(
        capture,
        patchExportGenerationRef.current,
        isCapturedEditorStateCurrent(capture.editorState, captureCurrentEditorState()),
        liveEditorStateRef.current.stashes,
        stashId,
        stashStillExists(),
      );
    try {
      const patch = await createPatchFromStash(stashes, stashId);
      if (!exportIsCurrent()) return;
      exportPatch(patch);
    } catch (error) {
      if (!exportIsCurrent()) return;
      setNotice(error instanceof Error ? error.message : 'The stash patch could not be exported.');
    }
  };

  const cancelMerge = (): void => {
    if (!currentSnapshot || historyOperationRef.current) return;
    setWorkingEdits({ ...currentSnapshot.edits });
    clearMerge();
    replaceCommitMessage('');
    setNotice('Cancelled the pending branch merge.');
  };

  const discardWorkingChanges = (): void => {
    if (patchReviewState.status === 'reviewing') {
      setNotice('Cancel the pending patch review before discarding working edits.');
      return;
    }
    if (mergePreview) {
      cancelMerge();
      return;
    }
    if (!currentSnapshot || historyOperationRef.current) return;
    setWorkingEdits({ ...currentSnapshot.edits });
    setCompareOriginal(false);
    setNotice('Discarded uncommitted edits.');
  };

  const prepareMerge = (requestedBranch: string = mergeBranch): void => {
    if (!repository || !requestedBranch) return;
    if (historyOperationRef.current) {
      setNotice('Wait for the current history operation before preparing a merge.');
      return;
    }
    if (mergePreview) {
      setNotice('Cancel the current pending merge before preparing another merge.');
      return;
    }
    if (patchReviewState.status === 'reviewing') {
      setNotice('Apply or cancel the pending patch review before preparing a merge.');
      return;
    }
    if (isDirty) {
      setNotice('Commit or discard uncommitted edits before preparing a branch merge.');
      return;
    }
    try {
      const preview = previewVerifiedImageBranchMerge(repository, requestedBranch);
      setMergeBranch(requestedBranch);
      setMergePreview(preview);
      setPendingMerge(createVerifiedPendingImageMerge(preview));
      setWorkingEdits({ ...preview.mergedEdits });
      replaceCommitMessage(`Merge ${requestedBranch} into ${repository.currentBranch}`);
      setCompareOriginal(false);
      setNotice(summarizeMergePreparation(preview).notice);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The branches could not be compared.');
    }
  };

  const exportPng = async (): Promise<void> => {
    if (!repository || !sourceDataUrl || exportInProgressRef.current) return;
    const controller = new AbortController();
    const generation = processingGenerationRef.current;
    exportInProgressRef.current = true;
    exportAbortControllerRef.current = controller;
    setIsExporting(true);
    try {
      const blob = await renderEditedPng(sourceDataUrl, workingEdits, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || generation !== processingGenerationRef.current) {
        return;
      }
      downloadBlob(blob, editedPngFilename(sourceName, repository.currentBranch));
      setNotice('Exported the edited working tree as PNG at source dimensions.');
    } catch (error) {
      if (!isAbortError(error)) {
        setNotice(error instanceof Error ? error.message : 'PNG export failed.');
      }
    } finally {
      if (exportAbortControllerRef.current === controller) {
        exportAbortControllerRef.current = null;
      }
      exportInProgressRef.current = false;
      setIsExporting(false);
    }
  };

  const renderCommittedRevisionOnServer = async (): Promise<void> => {
    const currentWorkflow = serverRenderStateRef.current;
    if (currentWorkflow.status === 'uploading' || currentWorkflow.status === 'rendering') return;

    const current = liveEditorStateRef.current;
    const eligibility = serverRenderEligibility({
      sourceDataUrl: current.sourceDataUrl,
      repository: current.repository,
      workingEdits: current.workingEdits,
      pendingMerge: current.pendingMerge,
      operationActive: Boolean(historyOperationRef.current || current.pendingPatch),
    });
    if (!eligibility.eligible) {
      replaceServerRenderState({
        status: 'error',
        generation: advanceServerRenderGeneration(),
        message: eligibility.message,
        cache: currentWorkflow.cache ? copyServerRenderCache(currentWorkflow.cache) : null,
      });
      return;
    }

    let request;
    try {
      request = captureServerRenderRequest({
        projectGeneration: projectGenerationRef.current,
        sourceName: current.sourceName,
        sourceDataUrl: current.sourceDataUrl,
        sourceHash: current.sourceHash,
        repository: current.repository,
        workingEdits: current.workingEdits,
        pendingMerge: current.pendingMerge,
        operationActive: Boolean(historyOperationRef.current || current.pendingPatch),
      });
    } catch (error) {
      replaceServerRenderState({
        status: 'error',
        generation: advanceServerRenderGeneration(),
        message: error instanceof Error ? error.message : 'The server render could not start.',
        cache: currentWorkflow.cache ? copyServerRenderCache(currentWorkflow.cache) : null,
      });
      return;
    }

    const generation = advanceServerRenderGeneration();
    const cache = currentWorkflow.cache ? copyServerRenderCache(currentWorkflow.cache) : null;
    replaceServerRenderState({
      status: 'uploading',
      generation,
      request,
      cache,
    });

    const requestIsCurrent = (): boolean =>
      isServerRenderGenerationCurrent(generation, serverRenderGenerationRef.current) &&
      isCapturedServerRenderRequestCurrent(
        request,
        captureCurrentEditorState(),
        liveEditorStateRef.current.repository,
      );

    try {
      const uploadResponse = await fetch(
        `/api/verified-render/sources/${encodeURIComponent(request.sourceHash)}`,
        {
          method: 'PUT',
          headers: {
            'content-type': 'image/png',
          },
          body: Uint8Array.from(request.sourceBytes),
        },
      );
      await validateServerUploadResponse(uploadResponse, request);
      await waitForServerRenderTestHook('after-upload');
      if (!isServerRenderGenerationCurrent(generation, serverRenderGenerationRef.current)) return;
      if (!requestIsCurrent()) {
        replaceServerRenderState({
          status: 'error',
          generation,
          message: 'The server render was discarded because the open editor changed after upload.',
          cache,
        });
        return;
      }

      replaceServerRenderState({
        status: 'rendering',
        generation,
        request,
        cache,
      });
      const matchingCache = serverRenderCacheMatches(cache, request.sourceHash, request.snapshotId)
        ? cache
        : null;
      const renderHeaders: Record<string, string> = {
        'content-type': 'application/json',
      };
      if (matchingCache) renderHeaders['if-none-match'] = matchingCache.etag;
      const renderResponse = await fetch(
        `/api/verified-render/sources/${encodeURIComponent(
          request.sourceHash,
        )}/revisions/${encodeURIComponent(request.revisionId)}`,
        {
          method: 'POST',
          headers: renderHeaders,
          body: JSON.stringify({ repository: request.repository }),
        },
      );
      const validated = await validateServerRenderResponse(renderResponse, request, matchingCache);
      await waitForServerRenderTestHook('after-render');
      if (!isServerRenderGenerationCurrent(generation, serverRenderGenerationRef.current)) return;
      if (!requestIsCurrent()) {
        replaceServerRenderState({
          status: 'error',
          generation,
          message:
            'The server render was discarded because the open editor changed before completion.',
          cache,
        });
        return;
      }
      replaceServerRenderState({
        status: 'ready',
        generation,
        result: validated.result,
        cache: validated.cache,
      });
    } catch (error) {
      if (!isServerRenderGenerationCurrent(generation, serverRenderGenerationRef.current)) return;
      replaceServerRenderState({
        status: 'error',
        generation,
        message:
          error instanceof Error
            ? error.message
            : 'The committed revision could not be rendered by the server.',
        cache,
      });
    }
  };

  const cancelServerRender = (): void => {
    const current = serverRenderStateRef.current;
    replaceServerRenderState({
      status: 'idle',
      generation: advanceServerRenderGeneration(),
      cache: current.cache ? copyServerRenderCache(current.cache) : null,
    });
  };

  const clearServerRenderResult = (): void => {
    replaceServerRenderState({
      status: 'idle',
      generation: advanceServerRenderGeneration(),
      cache: null,
    });
  };

  const downloadServerRender = (): void => {
    const current = serverRenderStateRef.current;
    if (current.status !== 'ready') return;
    downloadBlob(
      new Blob([Uint8Array.from(current.result.bytes)], {
        type: 'image/png',
      }),
      serverRenderedPngFilename(current.result.sourceName, current.result.currentBranch),
    );
  };

  const exportProject = async (): Promise<void> => {
    if (!repository || !sourceDataUrl || !sourceHash) return;
    const operationGeneration = beginHistoryOperation('project-export');
    if (operationGeneration === null) return;
    const captured = captureCurrentEditorState();
    const input = createVerifiedProjectExportInput(
      sourceName,
      sourceDataUrl,
      sourceHash,
      repository,
      workingEdits,
      pendingMerge,
      stashes,
      patchReviewState.status === 'reviewing' ? patchReviewState.restored.pendingPatch : null,
    );
    setNotice('Exporting project…');
    try {
      const project = await createVerifiedProjectFile(input);
      await waitForHistoryOperationTestHook('project-export');
      if (
        !isHistoryOperationCurrent('project-export', operationGeneration) ||
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState())
      ) {
        setNotice('Project export was cancelled because the editor changed during validation.');
        return;
      }
      const blob = new Blob([serializeVerifiedProjectFile(project)], {
        type: 'application/json',
      });
      downloadBlob(blob, verifiedProjectFilename(sourceName));
      setNotice(
        'Exported verified project v7 with canonical source, history, working tree, stashes, and pending review state.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The project could not be exported.');
    } finally {
      finishHistoryOperation('project-export', operationGeneration);
    }
  };

  const exportBundle = async (): Promise<void> => {
    if (!repository || !sourceDataUrl || !sourceHash) return;
    const operationGeneration = beginHistoryOperation('bundle-export');
    if (operationGeneration === null) return;
    const captured = captureCurrentEditorState();
    setNotice('Exporting bundle…');
    try {
      const input = createVerifiedProjectExportInput(
        sourceName,
        sourceDataUrl,
        sourceHash,
        repository,
        workingEdits,
        pendingMerge,
        stashes,
        patchReviewState.status === 'reviewing' ? patchReviewState.restored.pendingPatch : null,
      );
      const bundleBytes = await createImageVcBundleBytes(input);
      await waitForHistoryOperationTestHook('bundle-export');
      if (
        !isHistoryOperationCurrent('bundle-export', operationGeneration) ||
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState())
      ) {
        setNotice('Bundle export was cancelled because the editor changed during validation.');
        return;
      }
      downloadBlob(
        new Blob([Uint8Array.from(bundleBytes)], {
          type: 'application/octet-stream',
        }),
        imageVcBundleFilename(sourceName),
      );
      setNotice(
        'Exported a deterministic ImageVC bundle with verified history and its content-addressed source.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The bundle could not be exported.');
    } finally {
      finishHistoryOperation('bundle-export', operationGeneration);
    }
  };

  const importProject = async (file: File): Promise<void> => {
    if (historyOperationRef.current) {
      setNotice('Wait for the current history operation before opening another project.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_VERIFIED_PROJECT_BYTES) {
      setNotice('The selected project must be between 1 byte and 64 MiB.');
      return;
    }
    if (/\.imagevc$/i.test(file.name)) {
      setNotice('This is an ImageVC binary bundle. Use Open bundle for .imagevc files.');
      return;
    }
    if (isImageVcEditPatchFilename(file.name)) {
      setNotice('This is an edit patch. Use Import edit patch for review.');
      return;
    }
    if (
      !(environment
        ? await environment.confirmDocumentReplacement('open another project')
        : confirmDiscardProtectedWork('open another project'))
    ) {
      setNotice('Kept the current working tree. The selected project was not opened.');
      return;
    }
    const operationGeneration = beginHistoryOperation('project-import');
    if (operationGeneration === null) return;
    const captured = captureCurrentEditorState();
    setNotice('Opening project…');
    try {
      const project = await parseVerifiedProjectFile(await file.text());
      const replacement = createParsedProjectReplacement(project, file.name);
      await waitForHistoryOperationTestHook('project-import');
      if (
        !isHistoryOperationCurrent('project-import', operationGeneration) ||
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState())
      ) {
        setNotice('The project finished opening after the editor changed, so it was not applied.');
        return;
      }
      applyReplacement(replacement);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The project could not be opened.');
    } finally {
      finishHistoryOperation('project-import', operationGeneration);
    }
  };

  const importPatch = async (file: File): Promise<void> => {
    if (!repository || !sourceHash) {
      setNotice('Open the matching source project before importing an edit patch.');
      return;
    }
    if (historyOperationRef.current || pendingMerge || patchReviewState.status === 'reviewing') {
      setNotice('Finish the current protected operation before importing an edit patch.');
      return;
    }
    const operationGeneration = beginHistoryOperation('patch-import');
    if (operationGeneration === null) return;
    const patchOperation = beginPatchReviewOperation();
    if (!patchOperation) {
      finishHistoryOperation('patch-import', operationGeneration);
      return;
    }
    setNotice('Verifying edit patch…');
    try {
      const parsed = await parseOrMigrateImageVcEditPatchFile(
        await readImageVcEditPatchBrowserFile(file),
      );
      const patch = parsed.patch;
      await waitForPatchOperationTestHook('after-import-verify');
      if (patch.sourceHash !== patchOperation.editorState.sourceHash) {
        throw new Error('The imported edit patch belongs to a different source image.');
      }
      if (
        !isHistoryOperationCurrent('patch-import', operationGeneration) ||
        !isPatchReviewOperationCurrent(patchOperation)
      ) {
        return;
      }
      patchReviewCommitMessageRef.current = capturePatchReviewCommitMessage(
        patchOperation.commitMessage,
        null,
        patchOperation.generation,
      );
      finishHistoryOperation('patch-import', operationGeneration);
      await openPatchReview(
        patch,
        patchOperation,
        () => true,
        parsed.migration
          ? `Migrated schema-4 patch ${parsed.migration.oldPatchId} to schema 5 as ${parsed.migration.newPatchId}; nothing was applied.`
          : '',
      );
    } catch (error) {
      if (!isPatchReviewOperationCurrent(patchOperation)) return;
      setNotice(error instanceof Error ? error.message : 'The edit patch could not be imported.');
    } finally {
      finishHistoryOperation('patch-import', operationGeneration);
    }
  };

  const handlePatchInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file) void importPatch(file);
    event.target.value = '';
  };

  const handleProjectInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file) void importProject(file);
    event.target.value = '';
  };

  const importBundle = async (file: File): Promise<void> => {
    if (historyOperationRef.current) {
      setNotice('Wait for the current history operation before opening another bundle.');
      return;
    }
    if (file.size <= 0 || file.size > MAX_IMAGEVC_BUNDLE_BYTES) {
      setNotice('The selected bundle must be between 1 byte and 128 MiB.');
      return;
    }
    if (isImageVcEditPatchFilename(file.name)) {
      setNotice('This is an edit patch. Use Import edit patch for review.');
      return;
    }
    if (/\.json$/i.test(file.name)) {
      setNotice('This is not an ImageVC binary bundle. Use Open project for verified JSON files.');
      return;
    }
    if (
      !(environment
        ? await environment.confirmDocumentReplacement('open another bundle')
        : confirmDiscardProtectedWork('open another bundle'))
    ) {
      setNotice('Kept the current working tree. The selected bundle was not opened.');
      return;
    }
    const operationGeneration = beginHistoryOperation('bundle-import');
    if (operationGeneration === null) return;
    const captured = captureCurrentEditorState();
    setNotice('Opening bundle…');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsedBundle = await parseImageVcBundleBytes(bytes);
      const parsedReplacement = createParsedProjectReplacement(
        parsedBundle.parsedProject,
        file.name,
      );
      const replacement: ValidatedVerifiedReplacement = {
        ...parsedReplacement,
        notice: parsedReplacement.notice.replace(
          `Opened ${file.name}`,
          `Opened ${file.name} bundle`,
        ),
      };
      await waitForHistoryOperationTestHook('bundle-import', {
        invalidateProjectGeneration: advanceProjectGeneration,
      });
      if (
        !isHistoryOperationCurrent('bundle-import', operationGeneration) ||
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState())
      ) {
        setNotice('The bundle finished opening after the editor changed, so it was not applied.');
        return;
      }
      applyReplacement(replacement);
    } catch (error) {
      if (isHistoryOperationCurrent('bundle-import', operationGeneration)) {
        const message =
          error instanceof Error ? error.message : 'The bundle data could not be validated.';
        setNotice(`The bundle could not be opened: ${message}`);
      }
    } finally {
      finishHistoryOperation('bundle-import', operationGeneration);
    }
  };

  const handleBundleInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file) void importBundle(file);
    event.target.value = '';
  };

  const migrateOrientationInput = async (file: File): Promise<void> => {
    const generation = orientationMigrationGenerationRef.current + 1;
    orientationMigrationGenerationRef.current = generation;
    let kind: OrientationMigrationKind = 'verified-project-v3';
    setOrientationMigrationState({
      status: 'migrating',
      generation,
      kind,
      inputFilename: file.name,
    });

    const maximum = MAX_IMAGEVC_BUNDLE_BYTES;
    if (file.size <= 0 || file.size > maximum) {
      setOrientationMigrationState({
        status: 'error',
        generation,
        kind,
        inputFilename: file.name,
        message: `The migration input must be between 1 byte and ${maximum.toLocaleString('en-US')} bytes.`,
      });
      return;
    }

    try {
      let result: OrientationMigrationOutput;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (isImageVcBundleBytes(bytes)) {
        const version = identifyMigratableImageVcBundleProjectVersion(bytes);
        kind =
          version === 2
            ? 'imagevc-bundle-project-v2'
            : version === 3
              ? 'imagevc-bundle-project-v3'
              : version === 4
                ? 'imagevc-bundle-project-v4'
                : version === 5
                  ? 'imagevc-bundle-project-v5'
                  : 'imagevc-bundle-project-v6';
        const migrated =
          version === 2
            ? await migrateImageVcBundleV2(bytes)
            : version === 3
              ? await migrateImageVcBundleV3(bytes)
              : version === 4
                ? await migrateImageVcBundleV4(bytes)
                : version === 5
                  ? await migrateImageVcBundleV5(bytes)
                  : await migrateImageVcBundleV6(bytes);
        const sourceName = migrated.parsedProject.sourceName;
        const projectReport = migrated.report.projectMigration;
        result = {
          kind,
          inputFilename: file.name,
          sourceName,
          sourceHash: migrated.parsedProject.sourceHash,
          oldRevisionCount: projectReport.oldRevisionCount,
          newRevisionCount: projectReport.newRevisionCount,
          oldSnapshotCount: projectReport.oldSnapshotCount,
          newSnapshotCount: projectReport.newSnapshotCount,
          branchCount: Object.keys(migrated.parsedProject.repository.branches).length,
          currentBranch: migrated.parsedProject.repository.currentBranch,
          pendingMergeDisposition: projectReport.pendingMergeDisposition,
          projectText: migrated.verifiedProjectText,
          projectFilename: verifiedProjectFilename(sourceName),
          bundleBytes: migrated.bundleBytes,
          bundleFilename: imageVcBundleFilename(sourceName),
          reportText: migrated.reportText,
          reportFilename:
            version === 2
              ? imageVcBundleV2MigrationReportFilename(sourceName)
              : version === 3
                ? imageVcBundleV3MigrationReportFilename(sourceName)
                : version === 4
                  ? imageVcBundleV4MigrationReportFilename(sourceName)
                  : version === 5
                    ? imageVcBundleV5MigrationReportFilename(sourceName)
                    : imageVcBundleV6MigrationReportFilename(sourceName),
          warnings: [...projectReport.warnings],
          cropDefaulting: projectReport.cropDefaulting,
          resizeDefaulting: projectReport.resizeDefaulting,
          levelsDefaulting: projectReport.levelsDefaulting,
          channelGainsDefaulting: projectReport.channelGainsDefaulting,
        };
      } else {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        let wrapper: unknown;
        try {
          wrapper = JSON.parse(text);
        } catch (cause) {
          throw new Error(
            'Older-project migration input is not a supported bundle and is not valid JSON.',
            { cause },
          );
        }
        if (
          typeof wrapper !== 'object' ||
          wrapper === null ||
          Array.isArray(wrapper) ||
          !('format' in wrapper) ||
          wrapper.format !== 'imagevc-project' ||
          !('version' in wrapper)
        ) {
          throw new Error('Migration JSON must be an imagevc-project wrapper.');
        }
        const version = wrapper.version;
        if (version === 1) {
          kind = 'legacy-project-v1';
          const migrated = await migrateLegacyProjectV1(text);
          const sourceName = migrated.verifiedProject.sourceName;
          result = {
            kind,
            inputFilename: file.name,
            sourceName,
            sourceHash: migrated.verifiedProject.sourceHash,
            oldRevisionCount: migrated.report.revisionMappings.length,
            newRevisionCount: Object.keys(migrated.verifiedProject.repository.revisions).length,
            oldSnapshotCount: Object.keys(migrated.legacySnapshotMap).length,
            newSnapshotCount: Object.keys(migrated.verifiedProject.repository.snapshots).length,
            branchCount: Object.keys(migrated.verifiedProject.repository.branches).length,
            currentBranch: migrated.verifiedProject.repository.currentBranch,
            pendingMergeDisposition: migrated.report.pendingMerge.present ? 'preserved' : 'absent',
            projectText: migrated.verifiedProjectText,
            projectFilename: migrated.verifiedProjectFilename,
            reportText: migrated.reportText,
            reportFilename: migrated.reportFilename,
            warnings: [...migrated.report.warnings],
            cropDefaulting: migrated.report.cropDefaulting,
            resizeDefaulting: migrated.report.resizeDefaulting,
            levelsDefaulting: migrated.report.levelsDefaulting,
            channelGainsDefaulting: migrated.report.channelGainsDefaulting,
          };
        } else if (version === 2) {
          kind = 'verified-project-v2';
          const migrated = await migrateVerifiedProjectV2(text);
          const sourceName = migrated.parsedProject.sourceName;
          result = {
            kind,
            inputFilename: file.name,
            sourceName,
            sourceHash: migrated.parsedProject.sourceHash,
            oldRevisionCount: migrated.report.oldRevisionCount,
            newRevisionCount: migrated.report.newRevisionCount,
            oldSnapshotCount: migrated.report.oldSnapshotCount,
            newSnapshotCount: migrated.report.newSnapshotCount,
            branchCount: Object.keys(migrated.parsedProject.repository.branches).length,
            currentBranch: migrated.parsedProject.repository.currentBranch,
            pendingMergeDisposition: migrated.report.pendingMergeDisposition,
            projectText: migrated.verifiedProjectText,
            projectFilename: verifiedProjectFilename(sourceName),
            reportText: migrated.reportText,
            reportFilename: verifiedProjectV2MigrationReportFilename(sourceName),
            warnings: [...migrated.report.warnings],
            cropDefaulting: migrated.report.cropDefaulting,
            resizeDefaulting: migrated.report.resizeDefaulting,
            levelsDefaulting: migrated.report.levelsDefaulting,
            channelGainsDefaulting: migrated.report.channelGainsDefaulting,
          };
        } else if (version === 3) {
          kind = 'verified-project-v3';
          const migrated = await migrateVerifiedProjectV3(text);
          const sourceName = migrated.parsedProject.sourceName;
          result = {
            kind,
            inputFilename: file.name,
            sourceName,
            sourceHash: migrated.parsedProject.sourceHash,
            oldRevisionCount: migrated.report.oldRevisionCount,
            newRevisionCount: migrated.report.newRevisionCount,
            oldSnapshotCount: migrated.report.oldSnapshotCount,
            newSnapshotCount: migrated.report.newSnapshotCount,
            branchCount: Object.keys(migrated.parsedProject.repository.branches).length,
            currentBranch: migrated.parsedProject.repository.currentBranch,
            pendingMergeDisposition: migrated.report.pendingMergeDisposition,
            projectText: migrated.verifiedProjectText,
            projectFilename: verifiedProjectFilename(sourceName),
            reportText: migrated.reportText,
            reportFilename: verifiedProjectV3MigrationReportFilename(sourceName),
            warnings: [...migrated.report.warnings],
            cropDefaulting: migrated.report.cropDefaulting,
            resizeDefaulting: migrated.report.resizeDefaulting,
            levelsDefaulting: migrated.report.levelsDefaulting,
            channelGainsDefaulting: migrated.report.channelGainsDefaulting,
          };
        } else if (version === 4) {
          kind = 'verified-project-v4';
          const migrated = await migrateVerifiedProjectV4(text);
          const sourceName = migrated.parsedProject.sourceName;
          result = {
            kind,
            inputFilename: file.name,
            sourceName,
            sourceHash: migrated.parsedProject.sourceHash,
            oldRevisionCount: migrated.report.oldRevisionCount,
            newRevisionCount: migrated.report.newRevisionCount,
            oldSnapshotCount: migrated.report.oldSnapshotCount,
            newSnapshotCount: migrated.report.newSnapshotCount,
            branchCount: Object.keys(migrated.parsedProject.repository.branches).length,
            currentBranch: migrated.parsedProject.repository.currentBranch,
            pendingMergeDisposition: migrated.report.pendingMergeDisposition,
            projectText: migrated.verifiedProjectText,
            projectFilename: verifiedProjectFilename(sourceName),
            reportText: migrated.reportText,
            reportFilename: verifiedProjectV4MigrationReportFilename(sourceName),
            warnings: [...migrated.report.warnings],
            cropDefaulting: migrated.report.cropDefaulting,
            resizeDefaulting: migrated.report.resizeDefaulting,
            levelsDefaulting: migrated.report.levelsDefaulting,
            channelGainsDefaulting: migrated.report.channelGainsDefaulting,
          };
        } else if (version === 5) {
          kind = 'verified-project-v5';
          const migrated = await migrateVerifiedProjectV5(text);
          const sourceName = migrated.parsedProject.sourceName;
          result = {
            kind,
            inputFilename: file.name,
            sourceName,
            sourceHash: migrated.parsedProject.sourceHash,
            oldRevisionCount: migrated.report.oldRevisionCount,
            newRevisionCount: migrated.report.newRevisionCount,
            oldSnapshotCount: migrated.report.oldSnapshotCount,
            newSnapshotCount: migrated.report.newSnapshotCount,
            branchCount: migrated.report.branchCount,
            currentBranch: migrated.report.currentBranch,
            pendingMergeDisposition: migrated.report.pendingMergeDisposition,
            projectText: migrated.verifiedProjectText,
            projectFilename: verifiedProjectFilename(sourceName),
            reportText: migrated.reportText,
            reportFilename: verifiedProjectV5MigrationReportFilename(sourceName),
            warnings: [...migrated.report.warnings],
            cropDefaulting: migrated.report.cropDefaulting,
            resizeDefaulting: migrated.report.resizeDefaulting,
            levelsDefaulting: migrated.report.levelsDefaulting,
            channelGainsDefaulting: migrated.report.channelGainsDefaulting,
          };
        } else if (version === 6) {
          kind = 'verified-project-v6';
          const migrated = await migrateVerifiedProjectV6(text);
          const sourceName = migrated.parsedProject.sourceName;
          result = {
            kind,
            inputFilename: file.name,
            sourceName,
            sourceHash: migrated.parsedProject.sourceHash,
            oldRevisionCount: migrated.report.oldRevisionCount,
            newRevisionCount: migrated.report.newRevisionCount,
            oldSnapshotCount: migrated.report.oldSnapshotCount,
            newSnapshotCount: migrated.report.newSnapshotCount,
            branchCount: Object.keys(migrated.parsedProject.repository.branches).length,
            currentBranch: migrated.report.currentBranch,
            pendingMergeDisposition: migrated.report.pendingMergeDisposition,
            projectText: migrated.verifiedProjectText,
            projectFilename: migrated.verifiedProjectFilename,
            reportText: migrated.reportText,
            reportFilename: verifiedProjectV6MigrationReportFilename(sourceName),
            warnings: [...migrated.report.warnings],
            cropDefaulting: migrated.report.cropDefaulting,
            resizeDefaulting: migrated.report.resizeDefaulting,
            levelsDefaulting: migrated.report.levelsDefaulting,
            channelGainsDefaulting: migrated.report.channelGainsDefaulting,
          };
        } else {
          throw new Error(`Unsupported imagevc-project migration version: ${String(version)}.`);
        }
      }
      await waitForMigrationOperationTestHook();
      if (orientationMigrationGenerationRef.current !== generation) return;
      setOrientationMigrationState({
        status: 'ready',
        generation,
        result,
      });
    } catch (error) {
      if (orientationMigrationGenerationRef.current !== generation) return;
      setOrientationMigrationState({
        status: 'error',
        generation,
        kind,
        inputFilename: file.name,
        message: error instanceof Error ? error.message : 'The older input could not be migrated.',
      });
    }
  };

  const handleOrientationMigrationInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file) void migrateOrientationInput(file);
    event.target.value = '';
  };

  const cancelOrientationMigration = (): void => {
    const generation = orientationMigrationGenerationRef.current + 1;
    orientationMigrationGenerationRef.current = generation;
    setOrientationMigrationState({ status: 'idle', generation });
  };

  const downloadOrientationMigrationProject = (): void => {
    if (orientationMigrationState.status !== 'ready') return;
    downloadBlob(
      new Blob([orientationMigrationState.result.projectText], { type: 'application/json' }),
      orientationMigrationState.result.projectFilename,
    );
  };

  const downloadOrientationMigrationBundle = (): void => {
    if (
      orientationMigrationState.status !== 'ready' ||
      !orientationMigrationState.result.bundleBytes ||
      !orientationMigrationState.result.bundleFilename
    ) {
      return;
    }
    downloadBlob(
      new Blob([Uint8Array.from(orientationMigrationState.result.bundleBytes)], {
        type: 'application/octet-stream',
      }),
      orientationMigrationState.result.bundleFilename,
    );
  };

  const downloadOrientationMigrationReport = (): void => {
    if (orientationMigrationState.status !== 'ready') return;
    downloadBlob(
      new Blob([orientationMigrationState.result.reportText], { type: 'application/json' }),
      orientationMigrationState.result.reportFilename,
    );
  };

  const loadDemo = async (): Promise<void> => {
    if (historyOperationRef.current) {
      setNotice('Wait for the current history operation before loading the demo.');
      return;
    }
    if (
      !(environment
        ? await environment.confirmDocumentReplacement('load the demo')
        : confirmDiscardProtectedWork('load the demo'))
    ) {
      setNotice('Kept the current working tree. The demo was not loaded.');
      return;
    }
    const operationGeneration = beginHistoryOperation('new-source');
    if (operationGeneration === null) return;
    const captured = captureCurrentEditorState();
    setNotice('Opening demo…');
    try {
      const replacement = await prepareNewSourceReplacement(
        'imagevc-demo.svg',
        demoSource(),
        Date.now(),
      );
      await waitForHistoryOperationTestHook('new-source');
      if (
        !isHistoryOperationCurrent('new-source', operationGeneration) ||
        !isCapturedEditorStateCurrent(captured, captureCurrentEditorState())
      ) {
        setNotice('The demo finished opening after the editor changed, so it was not applied.');
        return;
      }
      applyReplacement(replacement);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The demo could not be opened.');
    } finally {
      finishHistoryOperation('new-source', operationGeneration);
    }
  };

  const portablePendingPatch =
    patchReviewState.status === 'reviewing' ? patchReviewState.restored.pendingPatch : null;
  const documentSnapshot = useMemo(() => {
    if (!environment || !repository || !sourceDataUrl || !sourceHash) return null;
    return createEditorProjectSnapshot(projectGeneration, {
      sourceName,
      sourceDataUrl,
      sourceHash,
      repository,
      workingEdits,
      stashes,
      ...(pendingMerge ? { pendingMerge } : {}),
      ...(portablePendingPatch ? { pendingPatch: portablePendingPatch } : {}),
    });
  }, [
    environment,
    projectGeneration,
    sourceName,
    sourceDataUrl,
    sourceHash,
    repository,
    workingEdits,
    pendingMerge,
    stashes,
    portablePendingPatch,
  ]);
  const documentSnapshotRef = useRef(documentSnapshot);
  documentSnapshotRef.current = documentSnapshot;
  const applyReplacementRef = useRef(applyReplacement);
  applyReplacementRef.current = applyReplacement;
  const exportPngRef = useRef(exportPng);
  exportPngRef.current = exportPng;
  const documentBridge = useMemo(
    () =>
      createEditorDocumentBridge({
        capture: () => documentSnapshotRef.current,
        isBusy: () =>
          historyOperationRef.current !== null ||
          exportInProgressRef.current ||
          patchReviewMutationActiveRef.current !== null,
        apply: (replacement) => flushSync(() => applyReplacementRef.current(replacement)),
        selectImage: () => imageInputRef.current?.click(),
        exportPng: () => exportPngRef.current(),
      }),
    [],
  );
  useEffect(() => {
    environment?.connect(documentBridge);
    return () => environment?.connect(null);
  }, [environment, documentBridge]);
  useEffect(() => {
    environment?.changed();
  }, [environment, documentSnapshot, historyOperation, isExporting, patchReviewMutationActive]);

  return (
    <main
      className="workspace"
      aria-busy={Boolean(historyOperation)}
      data-imagevc-ready={hydrated ? 'true' : 'false'}
    >
      <input
        ref={imageInputRef}
        className="visually-hidden"
        type="file"
        accept="image/png,image/jpeg"
        onChange={handleImageInput}
      />
      <input
        ref={bundleInputRef}
        className="visually-hidden"
        type="file"
        accept=".imagevc,application/octet-stream"
        aria-label="ImageVC bundle file"
        onChange={handleBundleInput}
      />
      <input
        ref={projectInputRef}
        className="visually-hidden"
        type="file"
        accept="application/json,.json"
        aria-label="Verified project file"
        onChange={handleProjectInput}
      />
      <input
        ref={patchInputRef}
        className="visually-hidden"
        type="file"
        accept=".imagevc.patch.v1.json,application/json"
        aria-label="Verified edit patch file"
        onChange={handlePatchInput}
      />
      <input
        ref={olderMigrationInputRef}
        className="visually-hidden"
        type="file"
        accept="application/json,.json,.imagevc,application/octet-stream"
        aria-label="Older ImageVC project or bundle to migrate"
        onChange={handleOrientationMigrationInput}
      />

      <header className="topbar">
        <div>
          <p className="eyebrow">Local-first image version control</p>
          <h1>ImageVC</h1>
        </div>
        <div className="topbar__actions">
          <button
            type="button"
            className="button"
            disabled={Boolean(historyOperation)}
            onClick={() => imageInputRef.current?.click()}
          >
            {historyOperation === 'new-source' ? 'Opening…' : 'Open image'}
          </button>
          <button
            type="button"
            className="button"
            disabled={Boolean(historyOperation)}
            aria-busy={historyOperation === 'bundle-import'}
            onClick={() =>
              environment ? void environment.open() : bundleInputRef.current?.click()
            }
          >
            {historyOperation === 'bundle-import' ? 'Opening bundle…' : 'Open bundle'}
          </button>
          <button
            type="button"
            className="button"
            disabled={Boolean(historyOperation)}
            aria-busy={historyOperation === 'project-import'}
            onClick={() => projectInputRef.current?.click()}
          >
            {historyOperation === 'project-import' ? 'Opening…' : 'Open project'}
          </button>
          <button
            type="button"
            className="button"
            disabled={
              !repository ||
              Boolean(historyOperation) ||
              Boolean(pendingMerge) ||
              patchReviewState.status === 'reviewing'
            }
            aria-busy={historyOperation === 'patch-import'}
            onClick={() => patchInputRef.current?.click()}
          >
            {historyOperation === 'patch-import' ? 'Verifying patch…' : 'Import edit patch'}
          </button>
          <button
            type="button"
            className="button"
            disabled={
              !repository ||
              Boolean(historyOperation) ||
              Boolean(pendingMerge) ||
              patchReviewState.status === 'reviewing'
            }
            onClick={() => setStashWorkspaceOpen(true)}
          >
            Stashes ({stashes.length})
          </button>
          <button
            type="button"
            className="button"
            aria-busy={orientationMigrationState.status === 'migrating'}
            onClick={() => olderMigrationInputRef.current?.click()}
          >
            Migrate older project or bundle
          </button>
          <button
            type="button"
            className="button"
            disabled={Boolean(historyOperation)}
            onClick={() => void loadDemo()}
          >
            {historyOperation === 'new-source' ? 'Opening…' : 'Load demo'}
          </button>
          <button
            type="button"
            className="button button--quiet"
            disabled={!repository || Boolean(historyOperation)}
            aria-busy={historyOperation === 'bundle-export'}
            onClick={() => void exportBundle()}
          >
            {historyOperation === 'bundle-export' ? 'Exporting bundle…' : 'Export bundle'}
          </button>
          <button
            type="button"
            className="button button--quiet"
            disabled={!repository || Boolean(historyOperation)}
            aria-busy={historyOperation === 'project-export'}
            onClick={() => void exportProject()}
          >
            {historyOperation === 'project-export' ? 'Exporting project…' : 'Export project'}
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={!repository || isExporting}
            aria-busy={isExporting}
            onClick={() => void exportPng()}
          >
            {isExporting ? 'Exporting…' : 'Export PNG'}
          </button>
        </div>
      </header>

      <section className="statusbar" aria-live="polite">
        <span className={isDirty || mergePreview ? 'status-dot status-dot--dirty' : 'status-dot'} />
        <span>{notice}</span>
        {repository && (
          <span className="statusbar__meta">
            {repository.currentBranch}
            {currentRevision && (
              <>
                {' · '}
                <span
                  className="verified-id"
                  title={currentRevision.id}
                  aria-label={revisionIdPresentation(currentRevision.id).ariaLabel}
                >
                  <span className="verified-id__short" aria-hidden="true">
                    {shortRevisionId(currentRevision.id)}
                  </span>
                  <span className="visually-hidden">Full revision ID {currentRevision.id}</span>
                </span>
              </>
            )}{' '}
            {mergePreview
              ? `· merging ${mergePreview.incomingBranch}`
              : isDirty
                ? '· modified'
                : '· clean'}
          </span>
        )}
      </section>

      {!environment && (
        <>
          <section
            className="server-render-control"
            aria-label="Committed revision server render controls"
          >
            <div>
              <p className="eyebrow">Opt-in server rendering</p>
              <h2>Render the clean committed PNG revision</h2>
              <p id="server-render-guidance">
                {serverRenderActive
                  ? 'The committed source is being uploaded and rendered without changing the local canvas.'
                  : serverRenderEligibilityResult.eligible
                    ? 'Upload and render this exact committed PNG revision through the configured same-origin service.'
                    : serverRenderEligibilityResult.message}
              </p>
            </div>
            <button
              type="button"
              className="button button--quiet"
              disabled={!serverRenderEligibilityResult.eligible || serverRenderActive}
              aria-busy={serverRenderActive}
              aria-describedby="server-render-guidance"
              onClick={() => void renderCommittedRevisionOnServer()}
            >
              {serverRenderState.status === 'uploading'
                ? 'Uploading committed PNG…'
                : serverRenderState.status === 'rendering'
                  ? 'Rendering committed revision…'
                  : 'Render committed PNG on server'}
            </button>
          </section>

          <ServerRenderResultPanel
            state={serverRenderState}
            onCancel={cancelServerRender}
            onClear={clearServerRenderResult}
            onDownload={downloadServerRender}
          />
        </>
      )}

      {orientationMigrationState.status !== 'idle' && (
        <section
          className="legacy-migration"
          aria-label="Edit-semantics migration review"
          aria-live="polite"
          aria-busy={orientationMigrationState.status === 'migrating'}
        >
          <div className="legacy-migration__panel">
            <div>
              <p className="eyebrow">Non-destructive schema migration</p>
              {orientationMigrationState.status === 'migrating' && (
                <>
                  <h2>Migrating to project version 7…</h2>
                  <p>
                    Validating <strong>{orientationMigrationState.inputFilename}</strong> without
                    changing the open editor.
                  </p>
                </>
              )}
              {orientationMigrationState.status === 'error' && (
                <div ref={olderMigrationErrorRef} role="alert" tabIndex={-1}>
                  <h2>Migration could not be completed</h2>
                  <p>
                    <strong>{orientationMigrationState.inputFilename}</strong>:{' '}
                    {orientationMigrationState.message}
                  </p>
                </div>
              )}
              {orientationMigrationState.status === 'ready' && (
                <>
                  <h2>Project version 7 migration ready</h2>
                  <p>
                    Source format: {orientationMigrationState.result.kind.replaceAll('-', ' ')}.
                    Target: project 7, edit schema 5, renderer semantics imagevc-rgba-v5.
                  </p>
                  <p>
                    Inputs before project v6 receive empty stash and pending-patch collections;
                    project-v6 stashes and pending review state are preserved and remapped.
                  </p>
                  <dl className="legacy-migration__summary">
                    <div>
                      <dt>Migration input</dt>
                      <dd>{orientationMigrationState.result.inputFilename}</dd>
                    </div>
                    <div>
                      <dt>Source</dt>
                      <dd>{orientationMigrationState.result.sourceName}</dd>
                    </div>
                    <div>
                      <dt>Source hash</dt>
                      <dd>
                        <code
                          title={orientationMigrationState.result.sourceHash}
                          aria-label={`Source SHA-256 ${orientationMigrationState.result.sourceHash}`}
                        >
                          {orientationMigrationState.result.sourceHash}
                        </code>
                      </dd>
                    </div>
                    <div>
                      <dt>Source revisions</dt>
                      <dd>{orientationMigrationState.result.oldRevisionCount}</dd>
                    </div>
                    <div>
                      <dt>Migrated revisions</dt>
                      <dd>{orientationMigrationState.result.newRevisionCount}</dd>
                    </div>
                    <div>
                      <dt>Source snapshots</dt>
                      <dd>{orientationMigrationState.result.oldSnapshotCount}</dd>
                    </div>
                    <div>
                      <dt>Migrated snapshots</dt>
                      <dd>{orientationMigrationState.result.newSnapshotCount}</dd>
                    </div>
                    <div>
                      <dt>Revision mapping</dt>
                      <dd>
                        {orientationMigrationState.result.oldRevisionCount} →{' '}
                        {orientationMigrationState.result.newRevisionCount}
                      </dd>
                    </div>
                    <div>
                      <dt>Snapshot mapping</dt>
                      <dd>
                        {orientationMigrationState.result.oldSnapshotCount} →{' '}
                        {orientationMigrationState.result.newSnapshotCount}
                      </dd>
                    </div>
                    <div>
                      <dt>Branches preserved</dt>
                      <dd>{orientationMigrationState.result.branchCount}</dd>
                    </div>
                    <div>
                      <dt>Current branch</dt>
                      <dd>{orientationMigrationState.result.currentBranch}</dd>
                    </div>
                    <div>
                      <dt>Pending merge</dt>
                      <dd>{orientationMigrationState.result.pendingMergeDisposition}</dd>
                    </div>
                  </dl>
                  <p>{orientationMigrationState.result.cropDefaulting}</p>
                  <p>{orientationMigrationState.result.resizeDefaulting}</p>
                  <p>{orientationMigrationState.result.levelsDefaulting}</p>
                  <p>{orientationMigrationState.result.channelGainsDefaulting}</p>
                  <p>
                    {orientationMigrationState.result.warnings.length === 0
                      ? 'No migration warnings.'
                      : orientationMigrationState.result.warnings.join(' ')}
                  </p>
                </>
              )}
              {orientationMigrationState.status === 'error' && (
                <button
                  type="button"
                  className="button"
                  onClick={() => olderMigrationInputRef.current?.click()}
                >
                  Choose another migration input
                </button>
              )}
            </div>
            <div className="legacy-migration__actions">
              {orientationMigrationState.status === 'ready' && (
                <>
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={downloadOrientationMigrationProject}
                  >
                    Download project v7
                  </button>
                  {orientationMigrationState.result.bundleBytes && (
                    <button
                      type="button"
                      className="button"
                      onClick={downloadOrientationMigrationBundle}
                    >
                      Download migrated bundle
                    </button>
                  )}
                  <button
                    type="button"
                    className="button"
                    onClick={downloadOrientationMigrationReport}
                  >
                    Download provenance report
                  </button>
                </>
              )}
              <button
                type="button"
                className="button button--quiet"
                onClick={cancelOrientationMigration}
              >
                Cancel migration review
              </button>
            </div>
          </div>
        </section>
      )}

      <div className="workspace__grid">
        <aside className="panel panel--controls">
          <div className="panel__header">
            <div>
              <p className="eyebrow">Working tree</p>
              <h2>Adjustments</h2>
            </div>
            <button
              type="button"
              className="text-button"
              disabled={!repository || Boolean(historyOperation) || (!isDirty && !mergePreview)}
              onClick={discardWorkingChanges}
            >
              {mergePreview ? 'Cancel merge' : 'Discard'}
            </button>
          </div>

          {!repository ? (
            <p className="empty-copy">Import an image to unlock non-destructive adjustments.</p>
          ) : (
            <div className="controls">
              <fieldset className="orientation-controls" disabled={workingEditsLocked}>
                <legend>Orientation</legend>
                <div className="orientation-controls__buttons">
                  <button
                    type="button"
                    onClick={() =>
                      updateEdit(
                        'rotationQuarterTurns',
                        ((workingEdits.rotationQuarterTurns + 3) % 4) as 0 | 1 | 2 | 3,
                      )
                    }
                  >
                    Rotate left 90°
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updateEdit(
                        'rotationQuarterTurns',
                        ((workingEdits.rotationQuarterTurns + 1) % 4) as 0 | 1 | 2 | 3,
                      )
                    }
                  >
                    Rotate right 90°
                  </button>
                  <button
                    type="button"
                    aria-pressed={workingEdits.flipHorizontal === 1}
                    onClick={() =>
                      updateEdit('flipHorizontal', workingEdits.flipHorizontal === 1 ? 0 : 1)
                    }
                  >
                    Flip horizontal
                  </button>
                  <button
                    type="button"
                    aria-pressed={workingEdits.flipVertical === 1}
                    onClick={() =>
                      updateEdit('flipVertical', workingEdits.flipVertical === 1 ? 0 : 1)
                    }
                  >
                    Flip vertical
                  </button>
                  <button type="button" onClick={resetOrientation}>
                    Reset orientation
                  </button>
                </div>
                <p aria-live="polite">
                  {editValueLabel('rotationQuarterTurns', workingEdits.rotationQuarterTurns)};
                  horizontal flip {editValueLabel('flipHorizontal', workingEdits.flipHorizontal)};
                  vertical flip {editValueLabel('flipVertical', workingEdits.flipVertical)}.
                </p>
              </fieldset>
              <fieldset className="orientation-controls" disabled={workingEditsLocked}>
                <legend>Tone and histogram</legend>
                <p aria-live="polite">
                  {levelsValueLabel(workingEdits)}; {channelGainsValueLabel(workingEdits)}.
                </p>
                <button
                  type="button"
                  disabled={workingEditsLocked || Boolean(pendingMerge)}
                  onClick={() => openToneWorkspace()}
                >
                  Edit tone and histograms
                </button>
              </fieldset>
              <fieldset className="orientation-controls" disabled={workingEditsLocked}>
                <legend>Output resize</legend>
                <p aria-live="polite">{resizeValueLabel(workingEdits)}</p>
                <button
                  type="button"
                  disabled={workingEditsLocked}
                  onClick={() => setResizeWorkspaceOpen(true)}
                >
                  Edit output resize
                </button>
                <button
                  type="button"
                  disabled={workingEditsLocked || workingEdits.resizeEnabled === 0}
                  onClick={() =>
                    setWorkingEdits((current) => ({
                      ...current,
                      resizeEnabled: 0,
                      resizeWidth: 0,
                      resizeHeight: 0,
                    }))
                  }
                >
                  Reset resize
                </button>
              </fieldset>
              <fieldset className="orientation-controls" disabled={workingEditsLocked}>
                <legend>Source crop</legend>
                <p aria-live="polite">
                  {workingEdits.cropEnabled === 0
                    ? 'No crop. The complete source frame is rendered.'
                    : `x=${workingEdits.cropX}, y=${workingEdits.cropY}, ${workingEdits.cropWidth} × ${workingEdits.cropHeight}`}
                </p>
                <button
                  type="button"
                  disabled={workingEditsLocked}
                  onClick={() => setCropWorkspaceOpen(true)}
                >
                  Edit source crop
                </button>
                <button
                  type="button"
                  disabled={workingEditsLocked || workingEdits.cropEnabled === 0}
                  onClick={() =>
                    setWorkingEdits((current) => ({
                      ...current,
                      cropEnabled: 0,
                      cropX: 0,
                      cropY: 0,
                      cropWidth: 0,
                      cropHeight: 0,
                    }))
                  }
                >
                  Reset crop
                </button>
              </fieldset>
              {EDIT_CONTROLS.map((definition) => (
                <Slider
                  key={definition.key}
                  definition={definition}
                  value={workingEdits[definition.key]}
                  disabled={workingEditsLocked}
                  onChange={(value) => updateEdit(definition.key, value)}
                />
              ))}
              <button
                type="button"
                className="button button--full"
                disabled={workingEditsLocked}
                onClick={() => setWorkingEdits({ ...DEFAULT_EDITS })}
              >
                Reset all adjustments
              </button>
            </div>
          )}
        </aside>

        <section className="stage-panel">
          <div className="stage-toolbar">
            <div>
              <strong>{sourceName || 'No image open'}</strong>
              {imageInfo && (
                <span>
                  {imageInfo.originalWidth} × {imageInfo.originalHeight}
                  {imageInfo.cropWidth && imageInfo.cropHeight
                    ? ` · crop x=${imageInfo.cropX}, y=${imageInfo.cropY}, ${imageInfo.cropWidth} × ${imageInfo.cropHeight}`
                    : ''}
                  {(imageInfo.workingWidth !== imageInfo.originalWidth ||
                    imageInfo.workingHeight !== imageInfo.originalHeight) &&
                    ` · preview ${imageInfo.workingWidth} × ${imageInfo.workingHeight}`}
                  {imageInfo.renderedWidth && imageInfo.renderedHeight
                    ? ` · bounded preview ${imageInfo.renderedWidth} × ${imageInfo.renderedHeight}`
                    : ''}
                  {imageInfo.fullRenderedWidth && imageInfo.fullRenderedHeight
                    ? ` · full render ${imageInfo.fullRenderedWidth} × ${imageInfo.fullRenderedHeight}`
                    : ''}
                </span>
              )}
            </div>
            <label className="compare-toggle">
              <input
                type="checkbox"
                checked={compareOriginal}
                disabled={!repository}
                onChange={(event) => setCompareOriginal(event.target.checked)}
              />
              Show original
            </label>
          </div>

          <div
            className={`stage ${isDragging ? 'stage--dragging' : ''}`}
            onDragEnter={(event) => {
              event.preventDefault();
              setIsDragging(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            {!sourceDataUrl && (
              <button
                type="button"
                className="drop-target"
                onClick={() => imageInputRef.current?.click()}
              >
                <span className="drop-target__icon">＋</span>
                <strong>Drop a PNG or JPEG here</strong>
                <span>or choose a file from this device</span>
              </button>
            )}
            <canvas
              ref={canvasRef}
              role="img"
              aria-label={sourceName ? `Edited preview of ${sourceName}` : 'Image preview'}
              className={sourceDataUrl ? 'image-canvas' : 'image-canvas image-canvas--hidden'}
            />
            {compareOriginal && sourceDataUrl && <span className="original-badge">Original</span>}
          </div>
        </section>

        <aside className="panel panel--history">
          <div className="panel__header">
            <div>
              <p className="eyebrow">Repository</p>
              <h2>Versions</h2>
            </div>
            {repository && (
              <div className="revision-workspace-entry">
                <span className="revision-count">{Object.keys(repository.revisions).length}</span>
                <button
                  type="button"
                  className="text-button"
                  disabled={Boolean(historyOperation)}
                  onClick={() => {
                    setRevisionWorkspaceInitialSelection(null);
                    setRevisionWorkspaceOpen(true);
                  }}
                >
                  Explore graph
                </button>
              </div>
            )}
          </div>

          {!repository ? (
            <p className="empty-copy">Commits and branches appear after an image is imported.</p>
          ) : (
            <>
              <VariationGallery
                key={`${projectGeneration}:${repository.sourceHash}`}
                repository={repository}
                sourceName={sourceName}
                sourceDataUrl={sourceDataUrl}
                operationActive={Boolean(historyOperation)}
                openBlockedReason={
                  isDirty || mergePreview || patchReviewState.status === 'reviewing'
                    ? 'Commit or discard current edits and finish pending review before opening another variation.'
                    : null
                }
                onCompareVariations={(leftRevisionId, rightRevisionId, leftBranch, rightBranch) => {
                  setRevisionWorkspaceInitialSelection({
                    leftRevisionId,
                    rightRevisionId,
                    leftBranch,
                    rightBranch,
                  });
                  setRevisionWorkspaceOpen(true);
                }}
                onOpenVariation={checkoutBranch}
              />

              <section className="branch-card">
                <label>
                  <span>Current branch</span>
                  <select
                    value={repository.currentBranch}
                    disabled={Boolean(historyOperation)}
                    onChange={(event) => checkoutBranch(event.target.value)}
                  >
                    {branchNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="branch-create">
                  <input
                    value={branchName}
                    placeholder="new-branch"
                    aria-label="New branch name"
                    disabled={Boolean(mergePreview || historyOperation)}
                    onChange={(event) => setBranchName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') createBranch();
                    }}
                  />
                  <button
                    type="button"
                    className="button"
                    disabled={!branchName.trim() || Boolean(mergePreview || historyOperation)}
                    onClick={createBranch}
                  >
                    Branch
                  </button>
                </div>
              </section>

              <section className="merge-card">
                <div className="merge-card__heading">
                  <div>
                    <span>Compare and merge</span>
                    <strong>Bring another branch into {repository.currentBranch}</strong>
                  </div>
                  {mergePreview && <span className="merge-badge">MERGING</span>}
                </div>
                {mergeCandidates.length === 0 ? (
                  <p className="empty-copy">Create another branch to compare edits.</p>
                ) : (
                  <div className="merge-picker">
                    <select
                      aria-label="Compare branch"
                      value={mergeBranch || mergeCandidates[0]}
                      disabled={Boolean(mergePreview || historyOperation)}
                      onChange={(event) => setMergeBranch(event.target.value)}
                    >
                      {mergeCandidates.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="button"
                      disabled={Boolean(mergePreview || historyOperation) || isDirty}
                      onClick={() => prepareMerge(mergeBranch || mergeCandidates[0] || '')}
                    >
                      Prepare merge
                    </button>
                  </div>
                )}

                {mergePreview && (
                  <div className="merge-preview">
                    <p>
                      Common base{' '}
                      <code
                        className="verified-id"
                        title={mergePreview.baseRevisionId}
                        aria-label={revisionIdPresentation(mergePreview.baseRevisionId).ariaLabel}
                      >
                        <span className="verified-id__short" aria-hidden="true">
                          {shortRevisionId(mergePreview.baseRevisionId)}
                        </span>
                        <span className="visually-hidden">
                          Full revision ID {mergePreview.baseRevisionId}
                        </span>
                      </code>
                    </p>
                    {mergePreview.differences.length === 0 &&
                    !mergePreview.cropDifference &&
                    !mergePreview.resizeDifference &&
                    !mergePreview.levelsDifference &&
                    !mergePreview.channelGainsDifference ? (
                      <p className="empty-copy">The branch has no different adjustment values.</p>
                    ) : (
                      <ul className="merge-differences">
                        {mergePreview.differences.map((difference) => {
                          const conflict = mergePreview.conflicts.some(
                            (entry) => entry.key === difference.key,
                          );
                          const resolution = pendingMerge?.resolutions[difference.key]?.choice;
                          return (
                            <li
                              key={difference.key}
                              className={
                                conflict
                                  ? 'merge-difference merge-difference--conflict'
                                  : 'merge-difference'
                              }
                            >
                              <div>
                                <strong>{editLabel(difference.key)}</strong>
                                <span>
                                  {conflict
                                    ? resolution
                                      ? `Resolved: ${resolution}`
                                      : 'Conflict unresolved'
                                    : 'Auto-merged'}
                                </span>
                              </div>
                              <p>
                                base {editValueLabel(difference.key, difference.base)} · current{' '}
                                {editValueLabel(difference.key, difference.current)} ·{' '}
                                {mergePreview.incomingBranch}{' '}
                                {editValueLabel(difference.key, difference.incoming)}
                              </p>
                              {conflict && (
                                <div className="revision__actions">
                                  <button
                                    type="button"
                                    className="text-button"
                                    disabled={Boolean(historyOperation)}
                                    aria-pressed={resolution === 'current'}
                                    onClick={() =>
                                      resolveConflict(difference.key, difference.current, 'current')
                                    }
                                  >
                                    Keep current
                                  </button>
                                  <button
                                    type="button"
                                    className="text-button"
                                    disabled={Boolean(historyOperation)}
                                    aria-pressed={resolution === 'incoming'}
                                    onClick={() =>
                                      resolveConflict(
                                        difference.key,
                                        difference.incoming,
                                        'incoming',
                                      )
                                    }
                                  >
                                    Use {mergePreview.incomingBranch}
                                  </button>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {mergePreview.cropDifference ? (
                      <div
                        className={
                          mergePreview.cropConflict
                            ? 'merge-difference merge-difference--conflict'
                            : 'merge-difference'
                        }
                      >
                        <div>
                          <strong>Source crop</strong>
                          <span>
                            {mergePreview.cropConflict
                              ? pendingMerge?.cropResolution
                                ? `Resolved: ${pendingMerge.cropResolution.choice}`
                                : 'Conflict unresolved'
                              : 'Auto-merged'}
                          </span>
                        </div>
                        <p>
                          base {cropValueLabel(mergePreview.cropDifference.base)} · current{' '}
                          {cropValueLabel(mergePreview.cropDifference.current)} ·{' '}
                          {mergePreview.incomingBranch}{' '}
                          {cropValueLabel(mergePreview.cropDifference.incoming)}
                        </p>
                        {mergePreview.cropConflict ? (
                          <div className="revision__actions">
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={pendingMerge?.cropResolution?.choice === 'current'}
                              onClick={() =>
                                resolveCropConflict(mergePreview.cropConflict!.current, 'current')
                              }
                            >
                              Keep current crop
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={pendingMerge?.cropResolution?.choice === 'incoming'}
                              onClick={() =>
                                resolveCropConflict(mergePreview.cropConflict!.incoming, 'incoming')
                              }
                            >
                              Use {mergePreview.incomingBranch} crop
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              onClick={() => setCropWorkspaceOpen(true)}
                            >
                              Choose custom crop
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {mergePreview.resizeDifference ? (
                      <div
                        className={
                          mergePreview.resizeConflict
                            ? 'merge-difference merge-difference--conflict'
                            : 'merge-difference'
                        }
                      >
                        <div>
                          <strong>Output resize</strong>
                          <span>
                            {mergePreview.resizeConflict
                              ? pendingMerge?.resizeResolution
                                ? `Resolved: ${pendingMerge.resizeResolution.choice}`
                                : 'Conflict unresolved'
                              : 'Auto-merged'}
                          </span>
                        </div>
                        <p>
                          base {resizeValueLabel(mergePreview.resizeDifference.base)} · current{' '}
                          {resizeValueLabel(mergePreview.resizeDifference.current)} ·{' '}
                          {mergePreview.incomingBranch}{' '}
                          {resizeValueLabel(mergePreview.resizeDifference.incoming)}
                        </p>
                        {mergePreview.resizeConflict ? (
                          <div className="revision__actions">
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={pendingMerge?.resizeResolution?.choice === 'current'}
                              onClick={() =>
                                resolveResizeConflict(
                                  mergePreview.resizeConflict!.current,
                                  'current',
                                )
                              }
                            >
                              Keep current resize
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={pendingMerge?.resizeResolution?.choice === 'incoming'}
                              onClick={() =>
                                resolveResizeConflict(
                                  mergePreview.resizeConflict!.incoming,
                                  'incoming',
                                )
                              }
                            >
                              Use {mergePreview.incomingBranch} resize
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {mergePreview.levelsDifference ? (
                      <div
                        className={
                          mergePreview.levelsConflict
                            ? 'merge-difference merge-difference--conflict'
                            : 'merge-difference'
                        }
                      >
                        <div>
                          <strong>Levels</strong>
                          <span>
                            {mergePreview.levelsConflict
                              ? pendingMerge?.levelsResolution
                                ? `Resolved: ${pendingMerge.levelsResolution.choice}`
                                : 'Conflict unresolved'
                              : 'Auto-merged'}
                          </span>
                        </div>
                        <p>
                          base {levelsValueLabel(mergePreview.levelsDifference.base)} · current{' '}
                          {levelsValueLabel(mergePreview.levelsDifference.current)} ·{' '}
                          {mergePreview.incomingBranch}{' '}
                          {levelsValueLabel(mergePreview.levelsDifference.incoming)}
                        </p>
                        {mergePreview.levelsConflict ? (
                          <div className="revision__actions">
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={pendingMerge?.levelsResolution?.choice === 'current'}
                              onClick={() =>
                                resolveLevelsConflict(
                                  mergePreview.levelsConflict!.current,
                                  'current',
                                )
                              }
                            >
                              Keep current levels
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={pendingMerge?.levelsResolution?.choice === 'incoming'}
                              onClick={() =>
                                resolveLevelsConflict(
                                  mergePreview.levelsConflict!.incoming,
                                  'incoming',
                                )
                              }
                            >
                              Use {mergePreview.incomingBranch} levels
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              onClick={() => openToneWorkspace('levels')}
                            >
                              Choose custom levels
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {mergePreview.channelGainsDifference ? (
                      <div
                        className={
                          mergePreview.channelGainsConflict
                            ? 'merge-difference merge-difference--conflict'
                            : 'merge-difference'
                        }
                      >
                        <div>
                          <strong>RGB channel gains</strong>
                          <span>
                            {mergePreview.channelGainsConflict
                              ? pendingMerge?.channelGainsResolution
                                ? `Resolved: ${pendingMerge.channelGainsResolution.choice}`
                                : 'Conflict unresolved'
                              : 'Auto-merged'}
                          </span>
                        </div>
                        <p>
                          base {channelGainsValueLabel(mergePreview.channelGainsDifference.base)} ·{' '}
                          current{' '}
                          {channelGainsValueLabel(mergePreview.channelGainsDifference.current)} ·{' '}
                          {mergePreview.incomingBranch}{' '}
                          {channelGainsValueLabel(mergePreview.channelGainsDifference.incoming)}
                        </p>
                        {mergePreview.channelGainsConflict ? (
                          <div className="revision__actions">
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={
                                pendingMerge?.channelGainsResolution?.choice === 'current'
                              }
                              onClick={() =>
                                resolveChannelGainsConflict(
                                  mergePreview.channelGainsConflict!.current,
                                  'current',
                                )
                              }
                            >
                              Keep current channel gains
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              aria-pressed={
                                pendingMerge?.channelGainsResolution?.choice === 'incoming'
                              }
                              onClick={() =>
                                resolveChannelGainsConflict(
                                  mergePreview.channelGainsConflict!.incoming,
                                  'incoming',
                                )
                              }
                            >
                              Use {mergePreview.incomingBranch} channel gains
                            </button>
                            <button
                              type="button"
                              className="text-button"
                              disabled={Boolean(historyOperation)}
                              onClick={() => openToneWorkspace('channelGains')}
                            >
                              Choose custom channel gains
                            </button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {unresolvedConflictCount > 0 && (
                      <p className="empty-copy">
                        Resolve every conflict before the merge commit is enabled.
                      </p>
                    )}
                    <button
                      type="button"
                      className="text-button"
                      disabled={Boolean(historyOperation)}
                      onClick={cancelMerge}
                    >
                      Cancel merge
                    </button>
                  </div>
                )}
              </section>

              <section className="commit-card">
                <label htmlFor="commit-message">
                  {mergePreview ? 'Merge commit message' : 'Commit message'}
                </label>
                <input
                  id="commit-message"
                  value={commitMessage}
                  placeholder={mergePreview ? 'Describe the merge' : 'Describe this edit'}
                  disabled={historyOperation === 'commit' || historyOperation === 'merge'}
                  onChange={(event) => replaceCommitMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && canCommit) void commit();
                  }}
                />
                <button
                  type="button"
                  className="button button--primary button--full"
                  disabled={!canCommit}
                  aria-busy={historyOperation === 'commit' || historyOperation === 'merge'}
                  onClick={() => void commit()}
                >
                  {historyOperation === 'merge'
                    ? 'Merging…'
                    : historyOperation === 'commit'
                      ? 'Committing…'
                      : mergePreview
                        ? 'Commit merge'
                        : 'Commit changes'}
                </button>
              </section>

              <section className="history">
                <div className="history__heading">
                  <h3>{repository.currentBranch} history</h3>
                  <span>Newest first</span>
                </div>
                <ol>
                  {history.map((revision, index) => (
                    <li key={revision.id} className="revision">
                      <span className="revision__rail" />
                      <div className="revision__body">
                        <div className="revision__title">
                          <strong>{revision.message}</strong>
                          {index === 0 && <span className="head-badge">HEAD</span>}
                          {revision.mergeParentId && <span className="merge-badge">MERGE</span>}
                        </div>
                        <code
                          className="verified-id"
                          title={revision.id}
                          aria-label={revisionIdPresentation(revision.id).ariaLabel}
                        >
                          <span className="verified-id__short" aria-hidden="true">
                            {shortRevisionId(revision.id)}
                          </span>
                          <span className="visually-hidden">Full revision ID {revision.id}</span>
                        </code>
                        <code
                          className="verified-id"
                          title={revision.snapshotId}
                          aria-label={snapshotIdPresentation(revision.snapshotId).ariaLabel}
                        >
                          <span className="verified-id__short" aria-hidden="true">
                            {shortSnapshotId(revision.snapshotId)}
                          </span>
                          <span className="visually-hidden">
                            Full snapshot ID {revision.snapshotId}
                          </span>
                        </code>
                        <span>{formatTimestamp(revision.createdAt)}</span>
                        {revision.mergeParentId && (
                          <span className="merge-parent">
                            Merged parent{' '}
                            <span
                              className="verified-id"
                              title={revision.mergeParentId}
                              aria-label={revisionIdPresentation(revision.mergeParentId).ariaLabel}
                            >
                              <span className="verified-id__short" aria-hidden="true">
                                {shortRevisionId(revision.mergeParentId)}
                              </span>
                              <span className="visually-hidden">
                                Full revision ID {revision.mergeParentId}
                              </span>
                            </span>
                          </span>
                        )}
                        {revision.mergeParentId ? (
                          <span>Patch actions use this revision’s primary parent only.</span>
                        ) : null}
                        <div className="revision__actions">
                          <button
                            type="button"
                            className="text-button"
                            disabled={Boolean(historyOperation)}
                            onClick={() => restoreRevision(revision)}
                          >
                            Restore
                          </button>
                          <button
                            type="button"
                            className="text-button"
                            disabled={Boolean(historyOperation)}
                            onClick={() => createBranchFromRevision(revision)}
                          >
                            Branch here
                          </button>
                          <button
                            type="button"
                            className="text-button"
                            disabled={
                              Boolean(historyOperation) ||
                              revision.parentId === null ||
                              Boolean(pendingMerge) ||
                              patchReviewState.status === 'reviewing'
                            }
                            title={
                              revision.parentId === null
                                ? 'Root revisions have no patch baseline.'
                                : undefined
                            }
                            onClick={() => reviewRevisionPatch(revision.id, 'cherry-pick')}
                          >
                            Cherry-pick
                          </button>
                          <button
                            type="button"
                            className="text-button"
                            disabled={
                              Boolean(historyOperation) ||
                              revision.parentId === null ||
                              Boolean(pendingMerge) ||
                              patchReviewState.status === 'reviewing'
                            }
                            title={
                              revision.parentId === null
                                ? 'Root revisions cannot be reverted.'
                                : undefined
                            }
                            onClick={() => reviewRevisionPatch(revision.id, 'revert')}
                          >
                            Revert
                          </button>
                          <button
                            type="button"
                            className="text-button"
                            disabled={Boolean(historyOperation) || revision.parentId === null}
                            title={
                              revision.parentId === null
                                ? 'Root revisions have no patch baseline.'
                                : undefined
                            }
                            onClick={() => exportRevisionPatch(revision.id)}
                          >
                            Export patch
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            </>
          )}
        </aside>
      </div>
      {revisionWorkspaceOpen && repository && sourceDataUrl && sourceHash && imageInfo && (
        <RevisionIntelligenceWorkspace
          key={
            projectGeneration +
            ':' +
            sourceHash +
            ':' +
            (revisionWorkspaceInitialSelection?.leftRevisionId ?? 'default-left') +
            ':' +
            (revisionWorkspaceInitialSelection?.rightRevisionId ?? 'default-right')
          }
          repository={repository}
          sourceDataUrl={sourceDataUrl}
          sourceHash={sourceHash}
          imageInfo={imageInfo}
          operationActive={Boolean(historyOperation) || patchReviewState.status === 'reviewing'}
          {...(revisionWorkspaceInitialSelection
            ? { initialSelection: revisionWorkspaceInitialSelection }
            : {})}
          onClose={() => {
            setRevisionWorkspaceOpen(false);
            setRevisionWorkspaceInitialSelection(null);
          }}
          onRestore={restoreRevisionFromWorkspace}
          onBranch={branchFromWorkspace}
          onCherryPick={(revisionId) => reviewRevisionPatch(revisionId, 'cherry-pick')}
          onRevert={(revisionId) => reviewRevisionPatch(revisionId, 'revert')}
          onExportPatch={exportRevisionPatch}
        />
      )}
      {patchReviewState.status === 'reviewing' ? (
        <PatchReviewPanel
          state={patchReviewState}
          protectedOperationActive={Boolean(historyOperation)}
          mutationActive={patchReviewMutationActive}
          onApply={() => void applyPatchReview(patchReviewState)}
          onCancel={cancelPatchReview}
          onExport={() => exportPatch(patchReviewState.restored.pendingPatch.patch)}
          onResolveScalar={(key, choice, value) =>
            void resolveScalarPatch(patchReviewState, key, choice, value)
          }
          onResolveCrop={(choice, value) => void resolveCropPatch(patchReviewState, choice, value)}
          onResolveResize={(choice, value) =>
            void resolveResizePatch(patchReviewState, choice, value)
          }
          onResolveLevels={(choice, value) =>
            void resolveLevelsPatch(patchReviewState, choice, value)
          }
          onResolveChannelGains={(choice, value) =>
            void resolveChannelGainsPatch(patchReviewState, choice, value)
          }
        />
      ) : null}
      {stashWorkspaceOpen && repository ? (
        <StashWorkspace
          stashes={orderStashesNewestFirst(stashes)}
          dirty={isDirty}
          operationActive={
            Boolean(historyOperation) ||
            Boolean(pendingMerge) ||
            patchReviewState.status === 'reviewing'
          }
          onClose={() => setStashWorkspaceOpen(false)}
          onCreate={createStash}
          onApply={(stashId) => void applyStash(stashId)}
          onRename={renameStoredStash}
          onDrop={dropStoredStash}
          onExport={(stashId) => void exportStoredStash(stashId)}
        />
      ) : null}
      {cropWorkspaceOpen && sourceDataUrl && sourceHash && imageInfo && (
        <CropWorkspace
          key={`${projectGeneration}:${sourceHash}`}
          projectGeneration={projectGeneration}
          sourceHash={sourceHash}
          sourceDataUrl={sourceDataUrl}
          sourceWidth={imageInfo.originalWidth}
          sourceHeight={imageInfo.originalHeight}
          crop={workingEdits as CropEditSettings}
          operationActive={workingEditsLocked}
          onApply={(crop) =>
            mergePreview?.cropConflict
              ? resolveCropConflict(crop, 'custom')
              : setWorkingEdits((current) => ({
                  ...current,
                  ...crop,
                }))
          }
          onClose={() => setCropWorkspaceOpen(false)}
        />
      )}
      {resizeWorkspaceOpen && sourceHash && imageInfo && (
        <ResizeWorkspace
          key={`${projectGeneration}:${sourceHash}`}
          projectGeneration={projectGeneration}
          sourceHash={sourceHash}
          sourceWidth={imageInfo.originalWidth}
          sourceHeight={imageInfo.originalHeight}
          crop={resolveCropRectangle(
            imageInfo.originalWidth,
            imageInfo.originalHeight,
            workingEdits,
          )}
          preResizeWidth={
            preResizeOutputDimensions(
              imageInfo.originalWidth,
              imageInfo.originalHeight,
              workingEdits,
            ).width
          }
          preResizeHeight={
            preResizeOutputDimensions(
              imageInfo.originalWidth,
              imageInfo.originalHeight,
              workingEdits,
            ).height
          }
          resize={workingEdits}
          operationActive={workingEditsLocked}
          onApply={(resize) =>
            mergePreview?.resizeConflict
              ? resolveResizeConflict(resize, 'custom')
              : setWorkingEdits((current) => ({ ...current, ...resize }))
          }
          onClose={() => setResizeWorkspaceOpen(false)}
        />
      )}
      {toneWorkspaceOpen && sourceDataUrl && sourceHash ? (
        <ToneHistogramWorkspace
          key={`${projectGeneration}:${sourceHash}`}
          projectGeneration={projectGeneration}
          sourceHash={sourceHash}
          sourceDataUrl={sourceDataUrl}
          edits={workingEdits}
          conflictTarget={toneConflictTarget ?? undefined}
          operationActive={workingEditsLocked || serverRenderActive}
          onApply={(levels, gains) => {
            if (mergePreview) {
              if (toneConflictTarget === 'levels' && mergePreview.levelsConflict) {
                resolveLevelsConflict(levels, 'custom');
              } else if (
                toneConflictTarget === 'channelGains' &&
                mergePreview.channelGainsConflict
              ) {
                resolveChannelGainsConflict(gains, 'custom');
              } else {
                setNotice(
                  'The selected grouped tone conflict is no longer current. Reopen its custom resolver.',
                );
              }
            } else {
              setWorkingEdits((current) => ({ ...current, ...levels, ...gains }));
            }
            closeToneWorkspace();
          }}
          onClose={closeToneWorkspace}
        />
      ) : null}
    </main>
  );
}
