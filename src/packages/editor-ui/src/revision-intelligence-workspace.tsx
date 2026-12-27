'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import {
  boundedPreviewDimensions,
  commitRenderedPreviewRgbaToCanvas,
  renderEditedPreviewRgba,
  type ImageInfo,
} from './image-canvas';
import { isAbortError } from './rgba-worker-client';
import {
  buildVerifiedRevisionGraph,
  type CropEditSettings,
  type ChannelGainsEditSettings,
  type HistogramChannel,
  type LevelsEditSettings,
  type RgbaHistogram,
  type ResizeEditSettings,
  type ScalarEditSettingKey,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryState,
  type VerifiedRevisionGraph,
} from './verified-editor-model';
import {
  MAX_REVISION_COMPARE_EDGE,
  captureRevisionCompareRequest,
  closeRevisionCompareWorkspace,
  completeRevisionCompare,
  createRevisionCompareState,
  failRevisionCompare,
  findRevisionCompareCache,
  isRevisionCompareRequestCurrent,
  openRevisionCompareWorkspace,
  reconcileRevisionCompareSelection,
  renderCapturedRevisionComparePreviews,
  resetRevisionCompareSelection,
  revisionCompareRequestIdentity,
  selectRevisionCompareSide,
  setRevisionCompareMode,
  setRevisionCompareOverlayOpacity,
  setRevisionCompareWipePosition,
  swapRevisionCompareSides,
  type LoadingRevisionCompareState,
  type OpenRevisionCompareState,
  type RevisionCompareMode,
  type RevisionComparePreview,
  type RevisionCompareInitialSelection,
  type RevisionCompareState,
} from './revision-compare-workflow';
import {
  revisionIdPresentation,
  shortRevisionId,
  shortSnapshotId,
  snapshotIdPresentation,
} from './verified-editor-state';

const EDIT_LABELS = {
  rotationQuarterTurns: 'Rotation',
  flipHorizontal: 'Horizontal flip',
  flipVertical: 'Vertical flip',
  brightness: 'Brightness',
  contrast: 'Contrast',
  saturation: 'Saturation',
  grayscale: 'Grayscale',
  sepia: 'Sepia',
  invert: 'Invert',
  hue: 'Hue rotation',
} as const;

const EDIT_SUFFIXES: Record<ScalarEditSettingKey, string> = {
  rotationQuarterTurns: '',
  flipHorizontal: '',
  flipVertical: '',
  brightness: '%',
  contrast: '%',
  saturation: '%',
  grayscale: '%',
  sepia: '%',
  invert: '%',
  hue: '°',
} as const;

const orientationValueLabel = (key: ScalarEditSettingKey, value: number): string => {
  if (key === 'rotationQuarterTurns') {
    return ['0°', '90° clockwise', '180°', '270° clockwise'][value] ?? 'Invalid rotation';
  }
  if (key === 'flipHorizontal' || key === 'flipVertical') return value === 1 ? 'On' : 'Off';
  return `${value}${EDIT_SUFFIXES[key]}`;
};

const cropValueLabel = (crop: CropEditSettings): string =>
  crop.cropEnabled === 0
    ? 'No crop'
    : `x=${crop.cropX}, y=${crop.cropY}, ${crop.cropWidth} × ${crop.cropHeight}`;

const resizeValueLabel = (resize: ResizeEditSettings): string =>
  resize.resizeEnabled === 0
    ? 'No resize'
    : `${resize.resizeWidth} × ${resize.resizeHeight} nearest neighbor`;

const levelsValueLabel = (levels: LevelsEditSettings): string =>
  levels.levelsEnabled === 0
    ? 'No levels'
    : `input ${levels.inputBlack}-${levels.inputWhite} → output ${levels.outputBlack}-${levels.outputWhite}`;

const channelGainsValueLabel = (gains: ChannelGainsEditSettings): string =>
  gains.channelGainsEnabled === 0
    ? 'No channel gains'
    : `R/G/B = ${gains.redGain}%/${gains.greenGain}%/${gains.blueGain}%`;

const histogramChannelSummary = (channel: HistogramChannel): string =>
  `occupied ${channel.minOccupied ?? 'none'}–${channel.maxOccupied ?? 'none'}; ` +
  `mean ${channel.mean.toFixed(3)}; clipped 0: ${channel.clippedLow}; clipped 255: ${channel.clippedHigh}`;

const RevisionHistogramSummary = ({
  side,
  histogram,
}: {
  side: 'Left' | 'Right';
  histogram: RgbaHistogram;
}) => (
  <section aria-labelledby={`revision-${side.toLowerCase()}-histogram-title`}>
    <h5 id={`revision-${side.toLowerCase()}-histogram-title`}>{side} preview histogram</h5>
    <p>{histogram.pixelCount} byte-domain pixels; statistics are not color-managed.</p>
    <dl className="revision-comparison__metrics">
      {(
        [
          ['Red', histogram.red],
          ['Green', histogram.green],
          ['Blue', histogram.blue],
          ['Luma', histogram.luma],
        ] as const
      ).map(([label, channel]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{histogramChannelSummary(channel)}</dd>
        </div>
      ))}
    </dl>
  </section>
);

const VISUAL_MODES: readonly RevisionCompareMode[] = ['side-by-side', 'overlay', 'wipe', 'heatmap'];

export const revisionWorkspaceFocusableSelector =
  'button:not([disabled]), select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const relationshipLabel = (value: string): string =>
  value
    .split('-')
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join(' ');

const branchLabels = (branches: string[]): string =>
  branches.length > 0 ? branches.join(', ') : 'None';

export interface RevisionIntelligenceWorkspaceProps {
  repository: VerifiedImageRepositoryState;
  sourceDataUrl: string;
  sourceHash: string;
  imageInfo: ImageInfo;
  operationActive: boolean;
  initialSelection?: RevisionCompareInitialSelection;
  onClose(): void;
  onRestore(revisionId: RevisionId): boolean;
  onBranch(revisionId: RevisionId): boolean;
  onCherryPick(revisionId: RevisionId): boolean;
  onRevert(revisionId: RevisionId): boolean;
  onExportPatch(revisionId: RevisionId): boolean;
}

export interface RevisionIntelligenceWorkspaceViewProps {
  graph: VerifiedRevisionGraph;
  state: OpenRevisionCompareState;
  operationActive: boolean;
  onClose(): void;
  onSelect(side: 'left' | 'right', revisionId: RevisionId, branch?: string): void;
  onSwap(): void;
  onReset(): void;
  onModeChange(mode: RevisionCompareMode): void;
  onOverlayOpacityChange(value: number): void;
  onWipePositionChange(value: number): void;
  onRestore(side: 'left' | 'right'): void;
  onBranch(side: 'left' | 'right'): void;
  onCherryPick(revisionId: RevisionId): void;
  onRevert(revisionId: RevisionId): void;
  onExportPatch(revisionId: RevisionId): void;
}

const PreviewCanvas = ({
  preview,
  label,
  className = '',
}: {
  preview: RevisionComparePreview;
  label: string;
  className?: string;
}) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (ref.current) {
      commitRenderedPreviewRgbaToCanvas(ref.current, preview);
    }
  }, [preview]);

  return (
    <canvas
      ref={ref}
      className={'revision-workspace__canvas ' + className}
      role="img"
      aria-label={label}
    />
  );
};

const RevisionIdentifier = ({
  revisionId,
  prefix,
}: {
  revisionId: RevisionId;
  prefix?: string;
}) => {
  const presentation = revisionIdPresentation(revisionId);
  return (
    <code className="verified-id" title={revisionId} aria-label={presentation.ariaLabel}>
      {prefix ? <span aria-hidden="true">{prefix} </span> : null}
      <span className="verified-id__short" aria-hidden="true">
        {shortRevisionId(revisionId)}
      </span>
      <span className="visually-hidden">Full revision ID {revisionId}</span>
    </code>
  );
};

const SnapshotIdentifier = ({
  snapshotId,
  prefix,
}: {
  snapshotId: SnapshotId;
  prefix?: string;
}) => {
  const presentation = snapshotIdPresentation(snapshotId);
  return (
    <code className="verified-id" title={snapshotId} aria-label={presentation.ariaLabel}>
      {prefix ? <span aria-hidden="true">{prefix} </span> : null}
      <span className="verified-id__short" aria-hidden="true">
        {shortSnapshotId(snapshotId)}
      </span>
      <span className="visually-hidden">Full snapshot ID {snapshotId}</span>
    </code>
  );
};

const branchForRevision = (
  graph: VerifiedRevisionGraph,
  revisionId: RevisionId,
  preferredBranch: string | null,
): string => {
  if (preferredBranch && graph.branchHeads[preferredBranch] === revisionId) return preferredBranch;
  return (
    Object.keys(graph.branchHeads)
      .sort()
      .find((name) => graph.branchHeads[name] === revisionId) ?? ''
  );
};

const BranchHeadSelect = ({
  side,
  graph,
  revisionId,
  preferredBranch,
  onSelect,
}: {
  side: 'Left' | 'Right';
  graph: VerifiedRevisionGraph;
  revisionId: RevisionId;
  preferredBranch: string | null;
  onSelect(revisionId: RevisionId, branch: string): void;
}) => {
  const selectedBranch = branchForRevision(graph, revisionId, preferredBranch);
  return (
    <label>
      <span>{side} branch head</span>
      <select
        aria-label={side + ' branch head'}
        value={selectedBranch}
        onChange={(event) => {
          const selected = graph.branchHeads[event.target.value];
          if (selected) onSelect(selected, event.target.value);
        }}
      >
        {selectedBranch ? null : <option value="">Selected revision</option>}
        {Object.keys(graph.branchHeads)
          .sort()
          .map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
      </select>
    </label>
  );
};

export const RevisionIntelligenceWorkspaceView = ({
  graph,
  state,
  operationActive,
  onClose,
  onSelect,
  onSwap,
  onReset,
  onModeChange,
  onOverlayOpacityChange,
  onWipePositionChange,
  onRestore,
  onBranch,
  onCherryPick,
  onRevert,
  onExportPatch,
}: RevisionIntelligenceWorkspaceViewProps) => {
  const ready = state.status === 'ready' ? state.result : null;
  const reusedSnapshots = new Set(
    graph.nodes
      .filter((node, index, nodes) =>
        nodes.some(
          (candidate, candidateIndex) =>
            candidateIndex !== index && candidate.snapshotId === node.snapshotId,
        ),
      )
      .map((node) => node.snapshotId),
  );

  return (
    <>
      <header className="revision-workspace__header">
        <div>
          <p className="eyebrow">Repository intelligence</p>
          <h2 id="revision-workspace-title">Revision graph and visual comparison</h2>
        </div>
        <button
          type="button"
          className="button"
          data-initial-focus
          disabled={operationActive}
          onClick={onClose}
        >
          Close
        </button>
      </header>

      <p className="visually-hidden" aria-live="polite">
        Left {shortRevisionId(state.leftRevisionId)}, right {shortRevisionId(state.rightRevisionId)}
        .
      </p>

      <div className="revision-workspace__layout">
        <section aria-labelledby="revision-graph-title">
          <h3 id="revision-graph-title">All revisions</h3>
          <ol className="revision-graph">
            {graph.nodes.map((node) => (
              <li key={node.revisionId} className="revision-graph__node">
                <div className="revision-graph__rail" aria-hidden="true" />
                <div className="revision-graph__body">
                  <div className="revision-graph__title">
                    <strong>{node.message}</strong>
                    {node.isCurrentHead ? <span className="head-badge">HEAD</span> : null}
                    {node.mergeParentId ? <span className="merge-badge">MERGE</span> : null}
                    {reusedSnapshots.has(node.snapshotId) ? (
                      <span className="snapshot-badge">SNAPSHOT REUSED</span>
                    ) : null}
                  </div>
                  <time dateTime={node.createdAt}>{node.createdAt}</time>
                  <RevisionIdentifier revisionId={node.revisionId} />
                  <SnapshotIdentifier snapshotId={node.snapshotId} />
                  <div>
                    <span>Primary parent: </span>
                    {node.parentId ? (
                      <RevisionIdentifier revisionId={node.parentId} />
                    ) : (
                      <span>Root</span>
                    )}
                  </div>
                  {node.mergeParentId ? (
                    <div>
                      <span>Merge parent: </span>
                      <RevisionIdentifier revisionId={node.mergeParentId} />
                    </div>
                  ) : null}
                  {node.mergeParentId ? (
                    <span>Patch actions replay only the ordered primary-parent delta.</span>
                  ) : null}
                  <span>Branch labels: {branchLabels(node.branches)}</span>
                  <div className="revision-graph__actions">
                    <button type="button" onClick={() => onSelect('left', node.revisionId)}>
                      Choose left
                    </button>
                    <button type="button" onClick={() => onSelect('right', node.revisionId)}>
                      Choose right
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect('left', node.revisionId);
                        onSelect('right', graph.currentRevisionId);
                      }}
                    >
                      Compare with HEAD
                    </button>
                    <button
                      type="button"
                      disabled={operationActive || node.parentId === null}
                      title={
                        node.parentId === null
                          ? 'Root revisions have no patch baseline.'
                          : undefined
                      }
                      onClick={() => onCherryPick(node.revisionId)}
                    >
                      Cherry-pick
                    </button>
                    <button
                      type="button"
                      disabled={operationActive || node.parentId === null}
                      title={
                        node.parentId === null ? 'Root revisions cannot be reverted.' : undefined
                      }
                      onClick={() => onRevert(node.revisionId)}
                    >
                      Revert
                    </button>
                    <button
                      type="button"
                      disabled={operationActive || node.parentId === null}
                      title={
                        node.parentId === null
                          ? 'Root revisions have no patch baseline.'
                          : undefined
                      }
                      onClick={() => onExportPatch(node.revisionId)}
                    >
                      Export patch
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="revision-comparison" aria-labelledby="revision-comparison-title">
          <h3 id="revision-comparison-title">A/B comparison</h3>
          <div className="revision-comparison__branch-selects">
            <BranchHeadSelect
              side="Left"
              graph={graph}
              revisionId={state.leftRevisionId}
              preferredBranch={state.leftBranch}
              onSelect={(revisionId, branch) => onSelect('left', revisionId, branch)}
            />
            <BranchHeadSelect
              side="Right"
              graph={graph}
              revisionId={state.rightRevisionId}
              preferredBranch={state.rightBranch}
              onSelect={(revisionId, branch) => onSelect('right', revisionId, branch)}
            />
          </div>
          <div className="revision-comparison__actions">
            <button type="button" onClick={onSwap}>
              Swap sides
            </button>
            <button type="button" onClick={onReset}>
              Reset
            </button>
          </div>

          <fieldset>
            <legend>Visual mode</legend>
            {VISUAL_MODES.map((mode) => (
              <label key={mode}>
                <input
                  type="radio"
                  name="revision-mode"
                  checked={state.mode === mode}
                  onChange={() => onModeChange(mode)}
                />
                {mode}
              </label>
            ))}
          </fieldset>

          {state.mode === 'overlay' ? (
            <label>
              Overlay opacity
              <input
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={state.overlayOpacity}
                onChange={(event) => onOverlayOpacityChange(Number(event.target.value))}
              />
              <output>{Math.round(state.overlayOpacity * 100)}%</output>
            </label>
          ) : null}
          {state.mode === 'wipe' ? (
            <label>
              Wipe position
              <input
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={state.wipePosition}
                onChange={(event) => onWipePositionChange(Number(event.target.value))}
              />
              <output>{Math.round(state.wipePosition * 100)}%</output>
            </label>
          ) : null}

          {state.status === 'idle' ? (
            <p className="revision-comparison__empty">Preparing the selected revisions…</p>
          ) : null}
          {state.status === 'loading' ? (
            <p role="status" data-comparison-status="loading">
              Rendering bounded previews…
            </p>
          ) : null}
          {state.status === 'error' ? <p role="alert">{state.message}</p> : null}

          {ready ? (
            <>
              <dl className="revision-comparison__summary">
                <div>
                  <dt>Left revision</dt>
                  <dd>
                    <RevisionIdentifier revisionId={ready.comparison.leftRevisionId} />
                  </dd>
                </div>
                <div>
                  <dt>Right revision</dt>
                  <dd>
                    <RevisionIdentifier revisionId={ready.comparison.rightRevisionId} />
                  </dd>
                </div>
                <div>
                  <dt>Left snapshot</dt>
                  <dd>
                    <SnapshotIdentifier snapshotId={ready.comparison.leftSnapshotId} />
                  </dd>
                </div>
                <div>
                  <dt>Right snapshot</dt>
                  <dd>
                    <SnapshotIdentifier snapshotId={ready.comparison.rightSnapshotId} />
                  </dd>
                </div>
                <div>
                  <dt>Left branch labels</dt>
                  <dd>{branchLabels(ready.comparison.leftBranches)}</dd>
                </div>
                <div>
                  <dt>Right branch labels</dt>
                  <dd>{branchLabels(ready.comparison.rightBranches)}</dd>
                </div>
                <div>
                  <dt>Relationship</dt>
                  <dd>{relationshipLabel(ready.comparison.relationship)}</dd>
                </div>
                <div>
                  <dt>Merge base</dt>
                  <dd>
                    <RevisionIdentifier revisionId={ready.comparison.mergeBaseRevisionId} />
                  </dd>
                </div>
                <div>
                  <dt>Distances from base</dt>
                  <dd>
                    Left {ready.comparison.leftDistanceFromBase}; right{' '}
                    {ready.comparison.rightDistanceFromBase}
                  </dd>
                </div>
                <div>
                  <dt>Ahead counts</dt>
                  <dd>
                    Left {ready.comparison.leftAheadCount}; right {ready.comparison.rightAheadCount}
                  </dd>
                </div>
                <div>
                  <dt>Snapshot reuse</dt>
                  <dd>
                    {ready.comparison.sameSnapshot
                      ? 'Same snapshot; metadata-only preview reused.'
                      : 'Distinct snapshots rendered.'}
                  </dd>
                </div>
              </dl>

              <div className="revision-comparison__unique-lists">
                <section aria-labelledby="left-unique-title">
                  <h4 id="left-unique-title">Left unique revisions</h4>
                  {ready.comparison.leftUniqueRevisionIds.length > 0 ? (
                    <ol>
                      {ready.comparison.leftUniqueRevisionIds.map((revisionId) => (
                        <li key={revisionId}>
                          <RevisionIdentifier revisionId={revisionId} />
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>None</p>
                  )}
                </section>
                <section aria-labelledby="right-unique-title">
                  <h4 id="right-unique-title">Right unique revisions</h4>
                  {ready.comparison.rightUniqueRevisionIds.length > 0 ? (
                    <ol>
                      {ready.comparison.rightUniqueRevisionIds.map((revisionId) => (
                        <li key={revisionId}>
                          <RevisionIdentifier revisionId={revisionId} />
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>None</p>
                  )}
                </section>
              </div>

              <section aria-labelledby="edit-differences-title">
                <h4 id="edit-differences-title">Edit-setting differences</h4>
                {ready.comparison.editDifferences.length > 0 ||
                ready.comparison.cropDifference ||
                ready.comparison.resizeDifference ||
                ready.comparison.levelsDifference ||
                ready.comparison.channelGainsDifference ? (
                  <ul>
                    {ready.comparison.cropDifference ? (
                      <li>
                        Crop: {cropValueLabel(ready.comparison.cropDifference.left)} →{' '}
                        {cropValueLabel(ready.comparison.cropDifference.right)}
                      </li>
                    ) : null}
                    {ready.comparison.resizeDifference ? (
                      <li>
                        Resize: {resizeValueLabel(ready.comparison.resizeDifference.left)} →{' '}
                        {resizeValueLabel(ready.comparison.resizeDifference.right)}
                      </li>
                    ) : null}
                    {ready.comparison.levelsDifference ? (
                      <li>
                        Levels: {levelsValueLabel(ready.comparison.levelsDifference.left)} →{' '}
                        {levelsValueLabel(ready.comparison.levelsDifference.right)}
                      </li>
                    ) : null}
                    {ready.comparison.channelGainsDifference ? (
                      <li>
                        Channel gains:{' '}
                        {channelGainsValueLabel(ready.comparison.channelGainsDifference.left)} →{' '}
                        {channelGainsValueLabel(ready.comparison.channelGainsDifference.right)}
                      </li>
                    ) : null}
                    {ready.comparison.editDifferences.map((difference) => (
                      <li key={difference.key}>
                        {EDIT_LABELS[difference.key]}:{' '}
                        {orientationValueLabel(difference.key, difference.left)} →{' '}
                        {orientationValueLabel(difference.key, difference.right)}
                        {difference.key === 'rotationQuarterTurns' ||
                        difference.key === 'flipHorizontal' ||
                        difference.key === 'flipVertical'
                          ? ''
                          : ` (${difference.delta >= 0 ? '+' : ''}${difference.delta}${
                              EDIT_SUFFIXES[difference.key]
                            })`}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No edit-setting differences.</p>
                )}
              </section>

              <div
                className={'revision-previews revision-previews--' + state.mode}
                data-comparison-status="ready"
              >
                {state.mode === 'side-by-side' ? (
                  <>
                    <PreviewCanvas preview={ready.left} label="Left revision preview" />
                    <PreviewCanvas preview={ready.right} label="Right revision preview" />
                  </>
                ) : null}
                {state.mode === 'overlay' ? (
                  <div
                    className="revision-preview-stack revision-preview-stack--overlay"
                    style={
                      {
                        '--revision-overlay-opacity': state.overlayOpacity,
                      } as CSSProperties
                    }
                  >
                    <PreviewCanvas preview={ready.alignedLeft} label="Left revision preview" />
                    <div className="revision-preview-stack__top">
                      <PreviewCanvas preview={ready.alignedRight} label="Right revision overlay" />
                    </div>
                  </div>
                ) : null}
                {state.mode === 'wipe' ? (
                  <div
                    className="revision-preview-stack revision-preview-stack--wipe"
                    style={
                      {
                        '--revision-wipe-position': state.wipePosition * 100 + '%',
                      } as CSSProperties
                    }
                  >
                    <PreviewCanvas preview={ready.alignedLeft} label="Left revision preview" />
                    <div className="revision-preview-stack__top">
                      <PreviewCanvas preview={ready.alignedRight} label="Right revision wipe" />
                    </div>
                  </div>
                ) : null}
                {state.mode === 'heatmap' ? (
                  <PreviewCanvas
                    preview={{
                      width: ready.metrics.width,
                      height: ready.metrics.height,
                      rgba: ready.heatmapRgba,
                    }}
                    label="RGBA difference heatmap"
                  />
                ) : null}
              </div>

              <dl className="revision-comparison__metrics">
                <div>
                  <dt>Left native dimensions</dt>
                  <dd>
                    {ready.left.width} × {ready.left.height}
                  </dd>
                </div>
                <div>
                  <dt>Right native dimensions</dt>
                  <dd>
                    {ready.right.width} × {ready.right.height}
                  </dd>
                </div>
                <div>
                  <dt>Aligned dimensions</dt>
                  <dd>
                    {ready.metrics.width} × {ready.metrics.height}
                  </dd>
                </div>
                <div>
                  <dt>Changed pixels</dt>
                  <dd>
                    {ready.metrics.changedPixelCount} (
                    {(ready.metrics.changedPixelRatio * 100).toFixed(2)}%)
                  </dd>
                </div>
                <div>
                  <dt>Mean absolute channel delta</dt>
                  <dd>{ready.metrics.meanAbsoluteChannelDelta.toFixed(3)}</dd>
                </div>
                <div>
                  <dt>Maximum channel delta</dt>
                  <dd>{ready.metrics.maxChannelDelta}</dd>
                </div>
                <div>
                  <dt>Total absolute channel delta</dt>
                  <dd>{ready.metrics.totalAbsoluteChannelDelta}</dd>
                </div>
              </dl>

              <div className="revision-comparison__unique-lists">
                <RevisionHistogramSummary side="Left" histogram={ready.leftHistogram} />
                <RevisionHistogramSummary side="Right" histogram={ready.rightHistogram} />
              </div>

              <div className="revision-comparison__actions">
                <button type="button" disabled={operationActive} onClick={() => onRestore('left')}>
                  Restore left revision
                </button>
                <button type="button" disabled={operationActive} onClick={() => onRestore('right')}>
                  Restore right revision
                </button>
                <button type="button" disabled={operationActive} onClick={() => onBranch('left')}>
                  Branch from left revision
                </button>
                <button type="button" disabled={operationActive} onClick={() => onBranch('right')}>
                  Branch from right revision
                </button>
              </div>
            </>
          ) : null}
        </section>
      </div>
    </>
  );
};

export const RevisionIntelligenceWorkspace = ({
  repository,
  sourceDataUrl,
  sourceHash,
  imageInfo,
  operationActive,
  initialSelection,
  onClose,
  onRestore,
  onBranch,
  onCherryPick,
  onRevert,
  onExportPatch,
}: RevisionIntelligenceWorkspaceProps) => {
  const graph = useMemo(() => buildVerifiedRevisionGraph(repository), [repository]);
  const dimensions = useMemo(
    () =>
      boundedPreviewDimensions(
        imageInfo.originalWidth,
        imageInfo.originalHeight,
        MAX_REVISION_COMPARE_EDGE,
      ),
    [imageInfo.originalHeight, imageInfo.originalWidth],
  );
  const [state, setState] = useState<RevisionCompareState>(() =>
    openRevisionCompareWorkspace(createRevisionCompareState(), repository, initialSelection),
  );
  const stateRef = useRef(state);
  const repositoryRef = useRef(repository);
  const sourceDataUrlRef = useRef(sourceDataUrl);
  const sourceHashRef = useRef(sourceHash);
  const operationActiveRef = useRef(operationActive);
  const onCloseRef = useRef(onClose);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  stateRef.current = state;
  repositoryRef.current = repository;
  sourceDataUrlRef.current = sourceDataUrl;
  sourceHashRef.current = sourceHash;
  operationActiveRef.current = operationActive;
  onCloseRef.current = onClose;

  const visibleState =
    state.status === 'closed' ? state : reconcileRevisionCompareSelection(state, repository);

  const selectedLeftRevisionId =
    visibleState.status === 'closed' ? null : visibleState.leftRevisionId;
  const selectedRightRevisionId =
    visibleState.status === 'closed' ? null : visibleState.rightRevisionId;
  const requestIdentity = useMemo(
    () =>
      selectedLeftRevisionId && selectedRightRevisionId
        ? revisionCompareRequestIdentity({
            sourceHash,
            repository,
            leftRevisionId: selectedLeftRevisionId,
            rightRevisionId: selectedRightRevisionId,
            dimensions,
            sourceDimensions: {
              width: imageInfo.originalWidth,
              height: imageInfo.originalHeight,
            },
          })
        : 'closed',
    [
      dimensions,
      imageInfo.originalHeight,
      imageInfo.originalWidth,
      repository,
      selectedLeftRevisionId,
      selectedRightRevisionId,
      sourceHash,
    ],
  );

  const updateState = (
    transform: (current: OpenRevisionCompareState) => RevisionCompareState,
  ): void => {
    setState((current) => {
      if (current.status === 'closed') return current;
      const next = transform(current);
      stateRef.current = next;
      return next;
    });
  };

  const requestClose = useCallback((): void => {
    if (operationActiveRef.current) return;
    const closed = closeRevisionCompareWorkspace(stateRef.current);
    stateRef.current = closed;
    setState(closed);
    onCloseRef.current();
  }, []);

  useEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const dialog = dialogRef.current;
    const initialFocus = dialog?.querySelector<HTMLElement>('[data-initial-focus]') ?? dialog;
    initialFocus?.focus();

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (!operationActiveRef.current) {
          event.preventDefault();
          requestClose();
        }
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(revisionWorkspaceFocusableSelector),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (
        event.shiftKey &&
        (document.activeElement === first || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      returnFocusRef.current?.focus();
    };
  }, [requestClose]);

  useEffect(() => {
    const current = stateRef.current;
    if (current.status === 'closed') return;

    const activeRepository = repositoryRef.current;
    const reconciled = reconcileRevisionCompareSelection(current, activeRepository);
    if (reconciled !== current) {
      stateRef.current = reconciled;
      setState(reconciled);
    }

    let loading: LoadingRevisionCompareState;
    try {
      loading = captureRevisionCompareRequest(
        reconciled,
        activeRepository,
        sourceHashRef.current,
        dimensions,
        {
          width: imageInfo.originalWidth,
          height: imageInfo.originalHeight,
        },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The comparison could not start.';
      const failed = {
        ...reconciled,
        status: 'error' as const,
        generation: reconciled.generation + 1,
        message,
      };
      stateRef.current = failed;
      setState(failed);
      return;
    }

    const cached = findRevisionCompareCache(reconciled.cache, loading.request.cacheKey);
    if (cached) {
      const ready = completeRevisionCompare(
        loading,
        activeRepository,
        sourceHashRef.current,
        cached.left,
        cached.right,
        { left: cached.leftHistogram, right: cached.rightHistogram },
      );
      stateRef.current = ready;
      setState(ready);
      return;
    }

    const controller = new AbortController();
    stateRef.current = loading;
    setState(loading);

    void renderCapturedRevisionComparePreviews(
      loading.request,
      activeRepository,
      (edits, _expectedDimensions, signal) =>
        renderEditedPreviewRgba(sourceDataUrlRef.current, edits, {
          maxEdge: MAX_REVISION_COMPARE_EDGE,
          ...(signal ? { signal } : {}),
        }),
      controller.signal,
    )
      .then(({ left, right }) => {
        const latest = stateRef.current;
        const latestRepository = repositoryRef.current;
        if (
          latest.status !== 'loading' ||
          latest.generation !== loading.generation ||
          !isRevisionCompareRequestCurrent(
            latest,
            loading.request,
            latestRepository,
            sourceHashRef.current,
          )
        ) {
          return;
        }
        const ready = completeRevisionCompare(
          latest,
          latestRepository,
          sourceHashRef.current,
          left,
          right,
        );
        stateRef.current = ready;
        setState(ready);
      })
      .catch((error: unknown) => {
        if (isAbortError(error) || controller.signal.aborted) return;
        const latest = stateRef.current;
        if (latest.status !== 'loading' || latest.generation !== loading.generation) {
          return;
        }
        const failed = failRevisionCompare(
          latest,
          loading.request,
          error instanceof Error ? error.message : 'The comparison could not render.',
        );
        stateRef.current = failed;
        setState(failed);
      });

    return () => controller.abort();
  }, [dimensions, imageInfo.originalHeight, imageInfo.originalWidth, requestIdentity]);

  if (visibleState.status === 'closed') return null;

  const perform = (side: 'left' | 'right', action: 'restore' | 'branch'): void => {
    const revisionId = side === 'left' ? visibleState.leftRevisionId : visibleState.rightRevisionId;
    const succeeded = action === 'restore' ? onRestore(revisionId) : onBranch(revisionId);
    if (succeeded) requestClose();
  };

  return (
    <div className="revision-workspace__backdrop">
      <div
        ref={dialogRef}
        className="revision-workspace"
        role="dialog"
        aria-modal="true"
        aria-labelledby="revision-workspace-title"
        aria-busy={visibleState.status === 'loading'}
        tabIndex={-1}
      >
        <RevisionIntelligenceWorkspaceView
          graph={graph}
          state={visibleState}
          operationActive={operationActive}
          onClose={requestClose}
          onSelect={(side, revisionId, branch) =>
            updateState((current) => selectRevisionCompareSide(current, side, revisionId, branch))
          }
          onSwap={() => updateState((current) => swapRevisionCompareSides(current))}
          onReset={() => updateState((current) => resetRevisionCompareSelection(current))}
          onModeChange={(mode) => updateState((current) => setRevisionCompareMode(current, mode))}
          onOverlayOpacityChange={(value) =>
            updateState((current) => setRevisionCompareOverlayOpacity(current, value))
          }
          onWipePositionChange={(value) =>
            updateState((current) => setRevisionCompareWipePosition(current, value))
          }
          onRestore={(side) => perform(side, 'restore')}
          onBranch={(side) => perform(side, 'branch')}
          onCherryPick={(revisionId) => {
            if (onCherryPick(revisionId)) requestClose();
          }}
          onRevert={(revisionId) => {
            if (onRevert(revisionId)) requestClose();
          }}
          onExportPatch={(revisionId) => {
            onExportPatch(revisionId);
          }}
        />
      </div>
    </div>
  );
};
