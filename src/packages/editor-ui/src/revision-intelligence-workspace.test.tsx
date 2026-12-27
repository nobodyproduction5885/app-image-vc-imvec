import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_EDITS,
  buildVerifiedRevisionGraph,
  compareVerifiedImageRevisions,
  computeRgbaHistogram,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryState,
} from './verified-editor-model';
import {
  RevisionIntelligenceWorkspaceView,
  revisionWorkspaceFocusableSelector,
} from './revision-intelligence-workspace';
import {
  type OpenRevisionCompareState,
  type ReadyRevisionCompareState,
  type RevisionCompareMode,
} from './revision-compare-workflow';

const revisionId = (character: string): RevisionId =>
  ('imagevc-revision-v1-sha256:' + character.repeat(64)) as RevisionId;
const snapshotId = (character: string): SnapshotId =>
  ('imagevc-snapshot-v1-sha256:' + character.repeat(64)) as SnapshotId;

const ROOT = revisionId('1');
const LEFT = revisionId('2');
const RIGHT = revisionId('3');
const ROOT_SNAPSHOT = snapshotId('a');
const LEFT_SNAPSHOT = snapshotId('b');
const RIGHT_SNAPSHOT = snapshotId('c');
const SOURCE_HASH = 'sha256:' + 'd'.repeat(64);

const repository = (): VerifiedImageRepositoryState =>
  ({
    repositoryVersion: 1,
    identityVersion: 1,
    editSchemaVersion: 5,
    rendererSemanticsVersion: 'imagevc-rgba-v5',
    sourceHash: SOURCE_HASH,
    currentBranch: 'main',
    branches: { main: LEFT, topic: RIGHT },
    revisions: {
      [ROOT]: {
        id: ROOT,
        snapshotId: ROOT_SNAPSHOT,
        parentId: null,
        mergeParentId: null,
        message: 'Root image',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      [LEFT]: {
        id: LEFT,
        snapshotId: LEFT_SNAPSHOT,
        parentId: ROOT,
        mergeParentId: RIGHT,
        message: 'Merge topic',
        createdAt: '2026-01-01T00:02:00.000Z',
      },
      [RIGHT]: {
        id: RIGHT,
        snapshotId: RIGHT_SNAPSHOT,
        parentId: ROOT,
        mergeParentId: null,
        message: 'Topic edit',
        createdAt: '2026-01-01T00:01:00.000Z',
      },
    },
    snapshots: {
      [ROOT_SNAPSHOT]: {
        id: ROOT_SNAPSHOT,
        edits: { ...DEFAULT_EDITS },
      },
      [LEFT_SNAPSHOT]: {
        id: LEFT_SNAPSHOT,
        edits: {
          ...DEFAULT_EDITS,
          brightness: 120,
          contrast: 130,
          rotationQuarterTurns: 1,
          flipHorizontal: 1,
          cropEnabled: 1,
          cropX: 2,
          cropY: 3,
          cropWidth: 7,
          cropHeight: 5,
          resizeEnabled: 1,
          resizeWidth: 8,
          resizeHeight: 6,
          levelsEnabled: 1,
          inputBlack: 10,
          inputWhite: 240,
          outputBlack: 20,
          outputWhite: 230,
          channelGainsEnabled: 1,
          redGain: 90,
          greenGain: 110,
          blueGain: 125,
        },
      },
      [RIGHT_SNAPSHOT]: {
        id: RIGHT_SNAPSHOT,
        edits: { ...DEFAULT_EDITS, contrast: 130 },
      },
    },
  }) as VerifiedImageRepositoryState;

const readyState = (mode: RevisionCompareMode = 'side-by-side'): ReadyRevisionCompareState => {
  const value = repository();
  const comparison = compareVerifiedImageRevisions(value, LEFT, RIGHT);
  return {
    status: 'ready',
    generation: 1,
    leftRevisionId: LEFT,
    rightRevisionId: RIGHT,
    initialLeftRevisionId: LEFT,
    initialRightRevisionId: RIGHT,
    leftBranch: null,
    rightBranch: null,
    initialLeftBranch: null,
    initialRightBranch: null,
    mode,
    overlayOpacity: 0.4,
    wipePosition: 0.6,
    cache: null,
    request: {
      generation: 1,
      sourceHash: SOURCE_HASH,
      repositorySignature: 'fixture',
      leftRevisionId: LEFT,
      rightRevisionId: RIGHT,
      leftSnapshotId: LEFT_SNAPSHOT,
      rightSnapshotId: RIGHT_SNAPSHOT,
      dimensions: { width: 1, height: 1 },
      sourceDimensions: { width: 1, height: 1 },
      leftOutputDimensions: { width: 1, height: 1 },
      rightOutputDimensions: { width: 1, height: 1 },
      cacheKey: 'fixture-cache-key',
    },
    result: {
      comparison,
      left: {
        width: 1,
        height: 1,
        rgba: Uint8ClampedArray.from([0, 0, 0, 255]),
      },
      right: {
        width: 1,
        height: 1,
        rgba: Uint8ClampedArray.from([1, 0, 0, 255]),
      },
      alignedLeft: {
        width: 1,
        height: 1,
        rgba: Uint8ClampedArray.from([0, 0, 0, 255]),
      },
      alignedRight: {
        width: 1,
        height: 1,
        rgba: Uint8ClampedArray.from([1, 0, 0, 255]),
      },
      alignment: {
        canvasWidth: 1,
        canvasHeight: 1,
        leftX: 0,
        leftY: 0,
        rightX: 0,
        rightY: 0,
      },
      heatmapRgba: Uint8ClampedArray.from([1, 1, 1, 255]),
      metrics: {
        width: 1,
        height: 1,
        pixelCount: 1,
        changedPixelCount: 1,
        changedPixelRatio: 1,
        meanAbsoluteChannelDelta: 0.25,
        maxChannelDelta: 1,
        totalAbsoluteChannelDelta: 1,
      },
      leftHistogram: computeRgbaHistogram({
        rgba: Uint8ClampedArray.from([0, 0, 0, 255]),
        width: 1,
        height: 1,
      }),
      rightHistogram: computeRgbaHistogram({
        rgba: Uint8ClampedArray.from([1, 0, 0, 255]),
        width: 1,
        height: 1,
      }),
    },
  };
};

const callbacks = () => ({
  onClose: vi.fn(),
  onSelect: vi.fn(),
  onSwap: vi.fn(),
  onReset: vi.fn(),
  onModeChange: vi.fn(),
  onOverlayOpacityChange: vi.fn(),
  onWipePositionChange: vi.fn(),
  onRestore: vi.fn(),
  onBranch: vi.fn(),
  onCherryPick: vi.fn(),
  onRevert: vi.fn(),
  onExportPatch: vi.fn(),
});

const markupFor = (state: OpenRevisionCompareState, operationActive = false): string =>
  renderToStaticMarkup(
    <RevisionIntelligenceWorkspaceView
      graph={buildVerifiedRevisionGraph(repository())}
      state={state}
      operationActive={operationActive}
      {...callbacks()}
    />,
  );

describe('RevisionIntelligenceWorkspaceView static markup', () => {
  it('shows graph identity, branch, HEAD, merge, and ordered parent details', () => {
    const markup = markupFor(readyState());

    expect(markup).toContain('All revisions');
    expect(markup).toContain('Merge topic');
    expect(markup).toContain('HEAD');
    expect(markup).toContain('MERGE');
    expect(markup).toContain('Primary parent');
    expect(markup).toContain('Merge parent');
    expect(markup).toContain('Branch labels: main');
    expect(markup).toContain('Full revision ID ' + LEFT);
    expect(markup).toContain('Full snapshot ID ' + LEFT_SNAPSHOT);
    expect(markup).toContain('title="' + ROOT + '"');
  });

  it('shows complete selected identities, branches, relationship, base, and unique lists', () => {
    const markup = markupFor(readyState());

    expect(markup).toContain('Left revision');
    expect(markup).toContain('Right revision');
    expect(markup).toContain('Left snapshot');
    expect(markup).toContain('Right snapshot');
    expect(markup).toContain('Left branch labels');
    expect(markup).toContain('Right branch labels');
    expect(markup).toContain('main');
    expect(markup).toContain('topic');
    expect(markup).toContain('Right Ancestor');
    expect(markup).toContain('Merge base');
    expect(markup).toContain('Left unique revisions');
    expect(markup).toContain('Right unique revisions');
    expect(markup).toContain('Full revision ID ' + RIGHT);
  });

  it('presents orientation differences with enum labels instead of numeric deltas', () => {
    const markup = markupFor(readyState());
    expect(markup).toContain('Rotation: 90° clockwise → 0°');
    expect(markup).toContain('Horizontal flip: On → Off');
    expect(markup).not.toContain('Rotation: 1 → 0 (-1)');
  });

  it('presents crop as one complete source-coordinate tuple', () => {
    const markup = markupFor(readyState());
    expect(markup).toContain('Crop: x=2, y=3, 7 × 5 → No crop');
    expect(markup).not.toContain('Crop X:');
  });

  it('presents resize as one complete output tuple', () => {
    const markup = markupFor(readyState());
    expect(markup).toContain('Resize: 8 × 6 nearest neighbor → No resize');
    expect(markup).not.toContain('Resize width:');
  });

  it('presents levels and channel gains as complete grouped differences', () => {
    const markup = markupFor(readyState());
    expect(markup).toContain('Levels: input 10-240 → output 20-230 → No levels');
    expect(markup).toContain('Channel gains: R/G/B = 90%/110%/125% → No channel gains');
    expect(markup).not.toContain('Input black:');
    expect(markup).not.toContain('Red gain:');
  });

  it('shows edit deltas, metrics, and explicit mutation actions', () => {
    const markup = markupFor(readyState());

    expect(markup).toContain('Brightness: 120% → 100% (-20%)');
    expect(markup).toContain('Changed pixels');
    expect(markup).toContain('100.00%');
    expect(markup).toContain('Mean absolute channel delta');
    expect(markup).toContain('Left preview histogram');
    expect(markup).toContain('Right preview histogram');
    expect(markup).toContain('statistics are not color-managed');
    expect(markup).toContain('clipped 0: 1; clipped 255: 0');
    expect(markup).toContain('Restore left revision');
    expect(markup).toContain('Restore right revision');
    expect(markup).toContain('Branch from left revision');
    expect(markup).toContain('Branch from right revision');
  });

  it.each([
    ['side-by-side', 'Left revision preview'],
    ['overlay', 'Right revision overlay'],
    ['wipe', 'Right revision wipe'],
    ['heatmap', 'RGBA difference heatmap'],
  ] as const)('renders %s mode without allocating a composite result', (mode, label) => {
    const markup = markupFor(readyState(mode));

    expect(markup).toContain(label);
    expect(markup).toContain('data-comparison-status="ready"');
    if (mode === 'overlay') {
      expect(markup).toContain('--revision-overlay-opacity:0.4');
    }
    if (mode === 'wipe') {
      expect(markup).toContain('--revision-wipe-position:60%');
    }
  });

  it('renders loading, error, and idle states explicitly', () => {
    const base = readyState();
    const loading = {
      ...base,
      status: 'loading' as const,
      result: undefined,
    } as unknown as OpenRevisionCompareState;
    const error = {
      ...base,
      status: 'error' as const,
      message: 'Comparison failed.',
      result: undefined,
      request: undefined,
    } as unknown as OpenRevisionCompareState;
    const idle = {
      ...base,
      status: 'idle' as const,
      result: undefined,
      request: undefined,
    } as unknown as OpenRevisionCompareState;

    expect(markupFor(loading)).toContain('Rendering bounded previews');
    expect(markupFor(error)).toContain('role="alert"');
    expect(markupFor(error)).toContain('Comparison failed.');
    expect(markupFor(idle)).toContain('Preparing the selected revisions');
  });

  it('disables close and mutation actions during a protected operation', () => {
    const markup = markupFor(readyState(), true);

    expect(markup.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('shows preferred same-head branch labels and ignores labels that no longer match', () => {
    const value = repository();
    value.branches.alias = LEFT;
    const state = readyState();
    state.rightRevisionId = LEFT;
    state.leftBranch = 'alias';
    state.rightBranch = 'main';
    const render = () =>
      renderToStaticMarkup(
        <RevisionIntelligenceWorkspaceView
          graph={buildVerifiedRevisionGraph(value)}
          state={state}
          operationActive={false}
          {...callbacks()}
        />,
      );
    const selected = (markup: string, side: string) =>
      markup.match(
        new RegExp('<select aria-label="' + side + ' branch head">([\\s\\S]*?)</select>'),
      )?.[1];
    expect(selected(render(), 'Left')).toContain('<option value="alias" selected="">');
    expect(selected(render(), 'Right')).toContain('<option value="main" selected="">');
    value.branches.alias = RIGHT;
    expect(selected(render(), 'Left')).toContain('<option value="main" selected="">');
  });

  it('exposes both branch-head selectors and the focusable ordering contract', () => {
    const markup = markupFor(readyState());

    expect(markup).toContain('aria-label="Left branch head"');
    expect(markup).toContain('aria-label="Right branch head"');
    expect(revisionWorkspaceFocusableSelector).toContain('button:not([disabled])');
    expect(revisionWorkspaceFocusableSelector).toContain('select:not([disabled])');
  });
});

describe('RevisionIntelligenceWorkspaceView snapshot reuse', () => {
  it('announces same-snapshot metadata-only reuse', () => {
    const state = readyState();
    state.result.comparison.rightSnapshotId = state.result.comparison.leftSnapshotId;
    state.result.comparison.sameSnapshot = true;
    state.result.comparison.editDifferences = [];
    state.result.comparison.cropDifference = null;
    state.result.comparison.resizeDifference = null;
    state.result.comparison.levelsDifference = null;
    state.result.comparison.channelGainsDifference = null;

    const markup = markupFor(state);

    expect(markup).toContain('Same snapshot; metadata-only preview reused.');
    expect(markup).toContain('No edit-setting differences.');
  });
});
