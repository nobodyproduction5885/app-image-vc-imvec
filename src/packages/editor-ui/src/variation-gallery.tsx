import { useEffect, useMemo, useRef, useState } from 'react';

import {
  commitRenderedPreviewRgbaToCanvas,
  prepareImagePreviewSource,
  renderPreparedImagePreviewRgba,
  type PreparedImagePreviewSource,
  type RenderedPreviewRgba,
} from './image-canvas';
import {
  getVerifiedBranchHistory,
  restoreVerifiedImageRevisionToWorkingEdits,
  type EditSettings,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryState,
} from './verified-editor-model';
import { shortRevisionId } from './verified-editor-state';

export const VARIATION_GALLERY_PREVIEW_EDGE = 256;
export const VARIATION_GALLERY_PREVIEW_CONCURRENCY = 2;
export const VARIATION_GALLERY_PREVIEW_POLICY_VERSION = 1;
export const VARIATION_GALLERY_PREVIEW_CACHE_ENTRIES = 16;
export const VARIATION_GALLERY_PREVIEW_CACHE_BYTES = 4 * 1024 * 1024;

export interface VariationGalleryCard {
  branch: string;
  headRevisionId: RevisionId;
  snapshotId: SnapshotId;
  edits: EditSettings;
  latestMessage: string;
  latestCreatedAt: string;
  versionCount: number;
  isCurrent: boolean;
}

export const buildVariationGalleryCards = (
  repository: VerifiedImageRepositoryState,
): VariationGalleryCard[] =>
  Object.keys(repository.branches)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((branch) => {
      const expectedHead = repository.branches[branch];
      if (!expectedHead) {
        throw new Error(`Variation ${branch} has no branch head.`);
      }
      const history = getVerifiedBranchHistory(repository, branch);
      const head = history[0];
      if (!head || head.id !== expectedHead) {
        throw new Error(`Variation ${branch} does not resolve to its expected head.`);
      }
      return {
        branch,
        headRevisionId: head.id,
        snapshotId: head.snapshotId,
        edits: restoreVerifiedImageRevisionToWorkingEdits(repository, head.id),
        latestMessage: head.message,
        latestCreatedAt: head.createdAt,
        versionCount: history.length,
        isCurrent: branch === repository.currentBranch,
      };
    });

export const VARIATION_GALLERY_COMPARE_SELECTION_LIMIT = 2;

export type VariationCompareSide = 'A' | 'B';

export interface VariationCompareSelectionSlot {
  side: VariationCompareSide;
  direction: 'left' | 'right';
  branch: string | null;
  headRevisionId: RevisionId | null;
}

export const variationCompareSideForBranch = (
  selectedBranches: readonly string[],
  branch: string,
): VariationCompareSide | null => {
  const index = selectedBranches.indexOf(branch);
  return index === 0 ? 'A' : index === 1 ? 'B' : null;
};

export const buildVariationCompareSelectionSlots = (
  repository: VerifiedImageRepositoryState,
  selectedBranches: readonly string[],
): [VariationCompareSelectionSlot, VariationCompareSelectionSlot] => {
  const slot = (
    index: 0 | 1,
    side: VariationCompareSide,
    direction: 'left' | 'right',
  ): VariationCompareSelectionSlot => {
    const branch = selectedBranches[index] ?? null;
    const headRevisionId = branch ? (repository.branches[branch] ?? null) : null;
    return {
      side,
      direction,
      branch: headRevisionId && repository.revisions[headRevisionId] ? branch : null,
      headRevisionId:
        headRevisionId && repository.revisions[headRevisionId] ? headRevisionId : null,
    };
  };
  return [slot(0, 'A', 'left'), slot(1, 'B', 'right')];
};

export const swapVariationCompareBranches = (selectedBranches: readonly string[]): string[] =>
  selectedBranches.length === VARIATION_GALLERY_COMPARE_SELECTION_LIMIT
    ? [selectedBranches[1]!, selectedBranches[0]!]
    : [...selectedBranches];

export const toggleVariationCompareBranch = (
  selectedBranches: readonly string[],
  branch: string,
): string[] => {
  if (selectedBranches.includes(branch)) {
    return selectedBranches.filter((selected) => selected !== branch);
  }
  if (selectedBranches.length >= VARIATION_GALLERY_COMPARE_SELECTION_LIMIT) {
    return [...selectedBranches];
  }
  return [...selectedBranches, branch];
};

export const resolveVariationCompareRevisionPair = (
  repository: VerifiedImageRepositoryState,
  selectedBranches: readonly string[],
): { leftRevisionId: RevisionId; rightRevisionId: RevisionId } | null => {
  if (
    selectedBranches.length !== VARIATION_GALLERY_COMPARE_SELECTION_LIMIT ||
    selectedBranches[0] === selectedBranches[1]
  ) {
    return null;
  }
  const leftRevisionId = repository.branches[selectedBranches[0]!];
  const rightRevisionId = repository.branches[selectedBranches[1]!];
  if (
    !leftRevisionId ||
    !rightRevisionId ||
    !repository.revisions[leftRevisionId] ||
    !repository.revisions[rightRevisionId]
  ) {
    return null;
  }
  return { leftRevisionId, rightRevisionId };
};

const previewAbortError = (): Error => {
  const error = new Error('The gallery preview operation was cancelled.');
  error.name = 'AbortError';
  return error;
};

const assertPreview = (preview: RenderedPreviewRgba): number => {
  if (
    !Number.isSafeInteger(preview.width) ||
    preview.width <= 0 ||
    !Number.isSafeInteger(preview.height) ||
    preview.height <= 0
  ) {
    throw new Error('Gallery preview dimensions must be positive safe integers.');
  }
  const byteLength = preview.width * preview.height * 4;
  if (!Number.isSafeInteger(byteLength) || preview.rgba.byteLength !== byteLength) {
    throw new Error('Gallery preview RGBA length does not match its dimensions.');
  }
  return byteLength;
};

const copyPreview = (preview: RenderedPreviewRgba): RenderedPreviewRgba => ({
  width: preview.width,
  height: preview.height,
  rgba: new Uint8ClampedArray(preview.rgba),
});

export interface VariationGalleryPreviewCacheStats {
  entries: number;
  byteLength: number;
  maxEntries: number;
  maxBytes: number;
}

export interface VariationGalleryPreviewCache {
  get(key: string): RenderedPreviewRgba | null;
  set(key: string, preview: RenderedPreviewRgba): void;
  clear(): void;
  stats(): VariationGalleryPreviewCacheStats;
}

export const createVariationGalleryPreviewCache = (
  maxEntries = VARIATION_GALLERY_PREVIEW_CACHE_ENTRIES,
  maxBytes = VARIATION_GALLERY_PREVIEW_CACHE_BYTES,
): VariationGalleryPreviewCache => {
  if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
    throw new RangeError('Gallery preview cache entries must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError('Gallery preview cache bytes must be a positive safe integer.');
  }

  const entries = new Map<string, RenderedPreviewRgba>();
  let byteLength = 0;

  const remove = (key: string): void => {
    const existing = entries.get(key);
    if (!existing) return;
    byteLength -= existing.rgba.byteLength;
    entries.delete(key);
  };

  const evict = (): void => {
    while (entries.size > maxEntries || byteLength > maxBytes) {
      const oldest = entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      remove(oldest);
    }
  };

  return {
    get(key) {
      const existing = entries.get(key);
      if (!existing) return null;
      entries.delete(key);
      entries.set(key, existing);
      return copyPreview(existing);
    },
    set(key, preview) {
      const previewBytes = assertPreview(preview);
      remove(key);
      if (previewBytes > maxBytes) return;
      const stored = copyPreview(preview);
      entries.set(key, stored);
      byteLength += stored.rgba.byteLength;
      evict();
    },
    clear() {
      entries.clear();
      byteLength = 0;
    },
    stats() {
      return {
        entries: entries.size,
        byteLength,
        maxEntries,
        maxBytes,
      };
    },
  };
};

export const variationGalleryPreviewCacheKey = (input: {
  sourceHash: string;
  snapshotId: SnapshotId;
  rendererSemanticsVersion: VerifiedImageRepositoryState['rendererSemanticsVersion'];
  maxEdge?: number;
}): string => {
  const maxEdge = input.maxEdge ?? VARIATION_GALLERY_PREVIEW_EDGE;
  if (!Number.isSafeInteger(maxEdge) || maxEdge <= 0) {
    throw new RangeError('Gallery preview cache edge must be a positive safe integer.');
  }
  return JSON.stringify([
    VARIATION_GALLERY_PREVIEW_POLICY_VERSION,
    input.sourceHash,
    input.snapshotId,
    input.rendererSemanticsVersion,
    maxEdge,
  ]);
};

export const resolveVariationGalleryPreview = async (
  cache: VariationGalleryPreviewCache,
  key: string,
  render: (signal?: AbortSignal) => Promise<RenderedPreviewRgba>,
  signal?: AbortSignal,
): Promise<{ preview: RenderedPreviewRgba; fromCache: boolean }> => {
  if (signal?.aborted) throw previewAbortError();
  const cached = cache.get(key);
  if (cached) return { preview: cached, fromCache: true };

  const preview = await render(signal);
  if (signal?.aborted) throw previewAbortError();
  assertPreview(preview);
  cache.set(key, preview);
  return { preview: copyPreview(preview), fromCache: false };
};

interface QueuedPreviewTask {
  cancelled: boolean;
  run(): Promise<void>;
}

export interface VariationGalleryPreviewScheduler {
  schedule<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}

export const createVariationGalleryPreviewScheduler = (
  maxConcurrent = VARIATION_GALLERY_PREVIEW_CONCURRENCY,
): VariationGalleryPreviewScheduler => {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent <= 0) {
    throw new RangeError('Gallery preview concurrency must be a positive safe integer.');
  }

  const queue: QueuedPreviewTask[] = [];
  let active = 0;

  const pump = (): void => {
    while (active < maxConcurrent && queue.length > 0) {
      const next = queue.shift();
      if (!next || next.cancelled) continue;
      active += 1;
      void next.run().finally(() => {
        active -= 1;
        pump();
      });
    }
  };

  return {
    schedule<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(previewAbortError());

      return new Promise<T>((resolve, reject) => {
        let started = false;
        let settled = false;

        const queued: QueuedPreviewTask = {
          cancelled: false,
          async run() {
            if (queued.cancelled || settled) return;
            started = true;
            signal?.removeEventListener('abort', cancelQueued);
            try {
              resolve(await task());
            } catch (error) {
              reject(error);
            } finally {
              settled = true;
            }
          },
        };

        const cancelQueued = (): void => {
          if (started || settled) return;
          queued.cancelled = true;
          settled = true;
          reject(previewAbortError());
          pump();
        };

        signal?.addEventListener('abort', cancelQueued, { once: true });
        queue.push(queued);
        pump();
      });
    },
  };
};

type PreviewStatus = 'waiting' | 'loading' | 'ready' | 'unavailable' | 'error';

interface MasterSourceCardProps {
  sourceName: string;
  sourceHash: string;
  sourceAvailable: boolean;
  preparedSource: PreparedImagePreviewSource | null;
  sourcePreparationError: boolean;
}

const shortSourceHash = (sourceHash: string): string =>
  sourceHash.startsWith('sha256:') ? sourceHash.slice(7, 19) : sourceHash.slice(0, 12);

const MasterSourceCard = ({
  sourceName,
  sourceHash,
  sourceAvailable,
  preparedSource,
  sourcePreparationError,
}: MasterSourceCardProps) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [status, setStatus] = useState<PreviewStatus>(sourceAvailable ? 'waiting' : 'unavailable');

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;

    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setNearViewport(entries.some((entry) => entry.isIntersecting));
      },
      { rootMargin: '160px' },
    );
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!nearViewport || !sourceAvailable) {
      if (canvas && !nearViewport) {
        canvas.width = 0;
        canvas.height = 0;
      }
      setStatus(sourceAvailable ? 'waiting' : 'unavailable');
      return;
    }
    if (sourcePreparationError) {
      setStatus('error');
      return;
    }
    if (!canvas || !preparedSource) {
      setStatus('loading');
      return;
    }

    commitRenderedPreviewRgbaToCanvas(canvas, {
      width: preparedSource.info.workingWidth,
      height: preparedSource.info.workingHeight,
      rgba: preparedSource.rgba,
    });
    setStatus('ready');
  }, [nearViewport, preparedSource, sourceAvailable, sourcePreparationError]);

  return (
    <div
      ref={cardRef}
      className="variation-card variation-card--master"
      role="group"
      aria-label="Master source"
    >
      <div className="variation-card__preview">
        <canvas
          ref={canvasRef}
          className="variation-card__canvas"
          role="img"
          aria-label={`Preview of master source ${sourceName || 'image'}`}
        />
        {status !== 'ready' && (
          <span className="variation-card__preview-status" role="status">
            {status === 'waiting'
              ? 'Master preview loads when visible'
              : status === 'loading'
                ? 'Preparing master preview…'
                : status === 'unavailable'
                  ? 'Master preview unavailable'
                  : 'Master preview failed'}
          </span>
        )}
      </div>
      <div className="variation-card__body">
        <div className="variation-card__heading">
          <strong>Master source</strong>
          <span className="variation-card__master-badge">IMMUTABLE</span>
        </div>
        <p>{sourceName || 'Imported source image'}</p>
        <small>
          {preparedSource
            ? `${preparedSource.info.originalWidth} × ${preparedSource.info.originalHeight} · `
            : ''}
          <span title={sourceHash}>{shortSourceHash(sourceHash)}</span>
        </small>
        <p className="variation-card__master-note">
          Original source bytes. Variations reference this master and never replace it.
        </p>
      </div>
    </div>
  );
};

interface VariationPreviewCardProps {
  card: VariationGalleryCard;
  sourceAvailable: boolean;
  preparedSource: PreparedImagePreviewSource | null;
  sourcePreparationError: boolean;
  previewCacheKey: string;
  cache: VariationGalleryPreviewCache;
  scheduler: VariationGalleryPreviewScheduler;
  operationActive: boolean;
  openBlockedReason: string | null;
  compareSide: VariationCompareSide | null;
  compareSelectionLocked: boolean;
  onToggleCompare(branch: string): void;
  onOpenVariation(branch: string): void;
}

const VariationPreviewCard = ({
  card,
  sourceAvailable,
  preparedSource,
  sourcePreparationError,
  previewCacheKey,
  cache,
  scheduler,
  operationActive,
  openBlockedReason,
  compareSide,
  compareSelectionLocked,
  onToggleCompare,
  onOpenVariation,
}: VariationPreviewCardProps) => {
  const articleRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [status, setStatus] = useState<PreviewStatus>(sourceAvailable ? 'waiting' : 'unavailable');

  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;

    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setNearViewport(entries.some((entry) => entry.isIntersecting));
      },
      { rootMargin: '160px' },
    );
    observer.observe(article);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!nearViewport || !sourceAvailable) {
      if (canvas && !nearViewport) {
        canvas.width = 0;
        canvas.height = 0;
      }
      setStatus(sourceAvailable ? 'waiting' : 'unavailable');
      return;
    }
    if (sourcePreparationError) {
      setStatus('error');
      return;
    }
    if (!canvas || !preparedSource) {
      setStatus('loading');
      return;
    }

    const controller = new AbortController();
    setStatus('loading');
    void scheduler
      .schedule(
        () =>
          resolveVariationGalleryPreview(
            cache,
            previewCacheKey,
            (signal) => renderPreparedImagePreviewRgba(preparedSource, card.edits, signal),
            controller.signal,
          ),
        controller.signal,
      )
      .then(({ preview }) => {
        if (controller.signal.aborted) return;
        commitRenderedPreviewRgbaToCanvas(canvas, preview);
        setStatus('ready');
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') return;
        setStatus('error');
      });

    return () => controller.abort();
  }, [
    cache,
    card.edits,
    nearViewport,
    preparedSource,
    previewCacheKey,
    scheduler,
    sourceAvailable,
    sourcePreparationError,
  ]);

  const openDisabled = card.isCurrent || operationActive || Boolean(openBlockedReason);
  const openTitle = card.isCurrent
    ? 'This variation is already open.'
    : operationActive
      ? 'Finish the current history operation before opening another variation.'
      : (openBlockedReason ?? undefined);

  return (
    <article
      ref={articleRef}
      className={[
        'variation-card',
        card.isCurrent ? 'variation-card--current' : '',
        compareSide ? 'variation-card--compare-selected' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={`Variation ${card.branch}`}
    >
      <div className="variation-card__preview">
        <canvas
          ref={canvasRef}
          className="variation-card__canvas"
          role="img"
          aria-label={`Preview of variation ${card.branch}`}
        />
        {status !== 'ready' && (
          <span className="variation-card__preview-status" role="status">
            {status === 'waiting'
              ? 'Preview loads when visible'
              : status === 'loading'
                ? 'Rendering preview…'
                : status === 'unavailable'
                  ? 'Preview unavailable'
                  : 'Preview failed'}
          </span>
        )}
      </div>
      <div className="variation-card__body">
        <div className="variation-card__heading">
          <strong>{card.branch}</strong>
          <div className="variation-card__badges">
            {card.isCurrent && <span className="variation-card__current">CURRENT</span>}
            {compareSide && (
              <span
                className="variation-card__compare-badge"
                aria-label={`Selected as comparison ${compareSide}, ${compareSide === 'A' ? 'left' : 'right'}`}
              >
                {compareSide}
              </span>
            )}
          </div>
        </div>
        <p>{card.latestMessage}</p>
        <small>
          {card.versionCount} {card.versionCount === 1 ? 'version' : 'versions'} ·{' '}
          <span title={card.headRevisionId}>{shortRevisionId(card.headRevisionId)}</span>
        </small>
        <div className="variation-card__actions">
          <button
            type="button"
            className="text-button variation-card__compare"
            aria-pressed={Boolean(compareSide)}
            disabled={!compareSide && compareSelectionLocked}
            title={
              !compareSide && compareSelectionLocked
                ? 'Clear a selected variation before choosing another.'
                : undefined
            }
            onClick={() => onToggleCompare(card.branch)}
          >
            {compareSide ? `Selected as ${compareSide}` : 'Select for compare'}
          </button>
          <button
            type="button"
            className="button variation-card__open"
            disabled={openDisabled}
            title={openTitle}
            onClick={() => onOpenVariation(card.branch)}
          >
            {card.isCurrent ? 'Current variation' : 'Open variation'}
          </button>
        </div>
      </div>
    </article>
  );
};

export interface VariationGalleryProps {
  repository: VerifiedImageRepositoryState;
  sourceName: string;
  sourceDataUrl: string | null;
  operationActive: boolean;
  openBlockedReason: string | null;
  onCompareVariations(
    leftRevisionId: RevisionId,
    rightRevisionId: RevisionId,
    leftBranch: string,
    rightBranch: string,
  ): void;
  onOpenVariation(branch: string): void;
}

export const VariationGallery = ({
  repository,
  sourceName,
  sourceDataUrl,
  operationActive,
  openBlockedReason,
  onCompareVariations,
  onOpenVariation,
}: VariationGalleryProps) => {
  const cards = useMemo(() => buildVariationGalleryCards(repository), [repository]);
  const scheduler = useMemo(() => createVariationGalleryPreviewScheduler(), []);
  const cache = useMemo(() => createVariationGalleryPreviewCache(), []);
  const [preparedSource, setPreparedSource] = useState<PreparedImagePreviewSource | null>(null);
  const [sourcePreparationError, setSourcePreparationError] = useState(false);
  const [compareBranches, setCompareBranches] = useState<string[]>([]);
  const comparePair = useMemo(
    () => resolveVariationCompareRevisionPair(repository, compareBranches),
    [compareBranches, repository],
  );
  const compareSlots = useMemo(
    () => buildVariationCompareSelectionSlots(repository, compareBranches),
    [compareBranches, repository],
  );

  useEffect(() => {
    cache.clear();
  }, [cache, repository.rendererSemanticsVersion, repository.sourceHash]);

  useEffect(() => {
    setCompareBranches((current) => {
      const next = current
        .filter((branch) => Boolean(repository.branches[branch]))
        .slice(0, VARIATION_GALLERY_COMPARE_SELECTION_LIMIT);
      return next.length === current.length &&
        next.every((branch, index) => branch === current[index])
        ? current
        : next;
    });
  }, [repository]);

  useEffect(() => {
    setPreparedSource(null);
    setSourcePreparationError(false);
    if (!sourceDataUrl) return;

    const controller = new AbortController();
    void prepareImagePreviewSource(sourceDataUrl, VARIATION_GALLERY_PREVIEW_EDGE, controller.signal)
      .then((source) => {
        if (!controller.signal.aborted) setPreparedSource(source);
      })
      .catch((error: unknown) => {
        if (
          !controller.signal.aborted &&
          !(error instanceof Error && error.name === 'AbortError')
        ) {
          setSourcePreparationError(true);
        }
      });
    return () => controller.abort();
  }, [sourceDataUrl]);

  return (
    <section className="variation-gallery" aria-labelledby="variation-gallery-heading">
      <div className="variation-gallery__header">
        <div>
          <span className="eyebrow">Gallery</span>
          <h3 id="variation-gallery-heading">Variations</h3>
        </div>
        <span className="variation-gallery__count">{cards.length}</span>
      </div>
      <p className="variation-gallery__hint">
        Previews render only when cards approach the viewport. Opening another variation never
        discards uncommitted edits.
      </p>
      <div className="variation-gallery__master">
        <MasterSourceCard
          sourceName={sourceName}
          sourceHash={repository.sourceHash}
          sourceAvailable={Boolean(sourceDataUrl)}
          preparedSource={preparedSource}
          sourcePreparationError={sourcePreparationError}
        />
      </div>
      <div className="variation-gallery__subheader">
        <strong>Versioned variations</strong>
        <span>{cards.length}</span>
      </div>
      <div
        className="variation-gallery__compare-toolbar"
        role="group"
        aria-label="Variation comparison selection"
      >
        <div className="variation-gallery__compare-summary">
          <span className="variation-gallery__compare-count">
            {compareBranches.length} of {VARIATION_GALLERY_COMPARE_SELECTION_LIMIT} selected
          </span>
          <div className="variation-gallery__compare-slots" aria-live="polite">
            {compareSlots.map((slot) => (
              <div
                key={slot.side}
                className="variation-gallery__compare-slot"
                role="group"
                aria-label={`Comparison ${slot.side}, ${slot.direction}`}
              >
                <strong>
                  {slot.side} · {slot.direction}
                </strong>
                {slot.branch && slot.headRevisionId ? (
                  <>
                    <span>{slot.branch}</span>
                    <code title={slot.headRevisionId}>{shortRevisionId(slot.headRevisionId)}</code>
                  </>
                ) : (
                  <span>Not selected</span>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="variation-gallery__compare-actions">
          <button
            type="button"
            className="text-button"
            disabled={compareBranches.length !== VARIATION_GALLERY_COMPARE_SELECTION_LIMIT}
            onClick={() => setCompareBranches((current) => swapVariationCompareBranches(current))}
          >
            Swap A/B
          </button>
          <button
            type="button"
            className="button"
            disabled={!comparePair || operationActive}
            title={
              operationActive
                ? 'Wait for the current history operation before comparing.'
                : undefined
            }
            onClick={() => {
              if (comparePair) {
                onCompareVariations(
                  comparePair.leftRevisionId,
                  comparePair.rightRevisionId,
                  compareBranches[0]!,
                  compareBranches[1]!,
                );
              }
            }}
          >
            Compare selected
          </button>
          <button
            type="button"
            className="text-button"
            disabled={compareBranches.length === 0}
            onClick={() => setCompareBranches([])}
          >
            Clear selection
          </button>
        </div>
      </div>
      <div className="variation-gallery__grid">
        {cards.map((card) => (
          <VariationPreviewCard
            key={card.branch}
            card={card}
            sourceAvailable={Boolean(sourceDataUrl)}
            preparedSource={preparedSource}
            sourcePreparationError={sourcePreparationError}
            previewCacheKey={variationGalleryPreviewCacheKey({
              sourceHash: repository.sourceHash,
              snapshotId: card.snapshotId,
              rendererSemanticsVersion: repository.rendererSemanticsVersion,
            })}
            cache={cache}
            scheduler={scheduler}
            operationActive={operationActive}
            openBlockedReason={openBlockedReason}
            compareSide={variationCompareSideForBranch(compareBranches, card.branch)}
            compareSelectionLocked={
              compareBranches.length >= VARIATION_GALLERY_COMPARE_SELECTION_LIMIT &&
              !compareBranches.includes(card.branch)
            }
            onToggleCompare={(branch) =>
              setCompareBranches((current) => toggleVariationCompareBranch(current, branch))
            }
            onOpenVariation={onOpenVariation}
          />
        ))}
      </div>
    </section>
  );
};
