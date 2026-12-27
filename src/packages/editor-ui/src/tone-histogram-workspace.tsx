'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';

import { renderEditedPreviewRgba } from './image-canvas';
import {
  captureToneHistogramRequest,
  effectiveToneEditsFromDraft,
  isToneHistogramRequestCurrent,
  renderCurrentToneHistogram,
  renderInitialToneHistograms,
  resetToneDraftForContext,
  toneDraftFromSettings,
  toneHistogramEditsIdentity,
  type ToneDraft,
  type ToneConflictTarget,
  type TonePreviewRenderer,
} from './tone-workflow';
import type {
  ChannelGainsEditSettings,
  EditSettings,
  HistogramChannel,
  LevelsEditSettings,
  RgbaHistogram,
} from './verified-editor-model';

export interface ToneHistogramWorkspaceProps {
  projectGeneration: number;
  sourceHash: string;
  sourceDataUrl: string;
  edits: EditSettings;
  operationActive: boolean;
  conflictTarget?: ToneConflictTarget | undefined;
  onApply(levels: LevelsEditSettings, gains: ChannelGainsEditSettings): void;
  onClose(): void;
  renderPreview?: TonePreviewRenderer;
}

type VisibleHistogramChannel = 'red' | 'green' | 'blue' | 'luma' | 'alpha';

const FOCUSABLE =
  'button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';
const CHANNELS: readonly VisibleHistogramChannel[] = ['red', 'green', 'blue', 'luma', 'alpha'];
const COLORS: Record<VisibleHistogramChannel, string> = {
  red: '#ef4444',
  green: '#22c55e',
  blue: '#3b82f6',
  luma: '#f8fafc',
  alpha: '#a78bfa',
};

const channelLabel = (channel: VisibleHistogramChannel): string =>
  channel === 'luma' ? 'Luma' : channel[0]!.toUpperCase() + channel.slice(1);

const channelFor = (histogram: RgbaHistogram, channel: VisibleHistogramChannel): HistogramChannel =>
  histogram[channel];

const HistogramPlot = ({
  histogram,
  visible,
}: {
  histogram: RgbaHistogram;
  visible: ReadonlySet<VisibleHistogramChannel>;
}) => {
  const maximum = useMemo(() => {
    let value = 1;
    for (const channel of CHANNELS) {
      if (!visible.has(channel)) continue;
      for (const count of channelFor(histogram, channel).bins) value = Math.max(value, count);
    }
    return value;
  }, [histogram, visible]);

  return (
    <svg
      className="tone-histogram__plot"
      viewBox="0 0 255 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {CHANNELS.filter((channel) => visible.has(channel)).map((channel) => {
        const bins = channelFor(histogram, channel).bins;
        const points = Array.from(
          bins,
          (count, value) => `${value},${100 - (count / maximum) * 100}`,
        ).join(' ');
        return (
          <polyline
            key={channel}
            points={points}
            fill="none"
            stroke={COLORS[channel]}
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
    </svg>
  );
};

const HistogramCard = ({
  title,
  histogram,
  visible,
}: {
  title: string;
  histogram: RgbaHistogram;
  visible: ReadonlySet<VisibleHistogramChannel>;
}) => (
  <section className="tone-histogram__card" aria-label={title}>
    <h3>{title}</h3>
    <p>
      {histogram.width} × {histogram.height} · {histogram.pixelCount.toLocaleString('en-US')} pixels
    </p>
    <HistogramPlot histogram={histogram} visible={visible} />
    <div className="tone-histogram__summary-wrap">
      <table className="tone-histogram__summary">
        <caption>{title} channel statistics</caption>
        <thead>
          <tr>
            <th scope="col">Channel</th>
            <th scope="col">Min</th>
            <th scope="col">Max</th>
            <th scope="col">Mean</th>
            <th scope="col">Clipped 0</th>
            <th scope="col">Clipped 255</th>
          </tr>
        </thead>
        <tbody>
          {CHANNELS.filter((channel) => visible.has(channel)).map((channel) => {
            const data = channelFor(histogram, channel);
            return (
              <tr key={channel}>
                <th scope="row">{channelLabel(channel)}</th>
                <td>{data.minOccupied ?? 'None'}</td>
                <td>{data.maxOccupied ?? 'None'}</td>
                <td>{data.mean.toFixed(3)}</td>
                <td>{data.clippedLow.toLocaleString('en-US')}</td>
                <td>{data.clippedHigh.toLocaleString('en-US')}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    <details>
      <summary>Show exact 256-bin data</summary>
      <div className="tone-histogram__bins-wrap">
        <table className="tone-histogram__bins">
          <caption>{title} exact byte-bin counts</caption>
          <thead>
            <tr>
              <th scope="col">Byte</th>
              {CHANNELS.filter((channel) => visible.has(channel)).map((channel) => (
                <th key={channel} scope="col">
                  {channelLabel(channel)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 256 }, (_, byte) => (
              <tr key={byte}>
                <th scope="row">{byte}</th>
                {CHANNELS.filter((channel) => visible.has(channel)).map((channel) => (
                  <td key={channel}>{channelFor(histogram, channel).bins[byte]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  </section>
);

const defaultRenderer: TonePreviewRenderer = (sourceDataUrl, edits, options) =>
  renderEditedPreviewRgba(sourceDataUrl, edits, options);

export const ToneHistogramWorkspace = ({
  projectGeneration,
  sourceHash,
  sourceDataUrl,
  edits,
  operationActive,
  conflictTarget,
  onApply,
  onClose,
  renderPreview = defaultRenderer,
}: ToneHistogramWorkspaceProps) => {
  const [draft, setDraft] = useState<ToneDraft>(() => toneDraftFromSettings(edits, edits));
  const [sourceHistogram, setSourceHistogram] = useState<RgbaHistogram | null>(null);
  const [currentHistogram, setCurrentHistogram] = useState<RgbaHistogram | null>(null);
  const [histogramMessage, setHistogramMessage] = useState('Loading bounded histograms…');
  const [showRgb, setShowRgb] = useState(true);
  const [showLuma, setShowLuma] = useState(true);
  const [showAlpha, setShowAlpha] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const renderGenerationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const sourceHistogramRef = useRef<RgbaHistogram | null>(null);
  const sourceIdentityRef = useRef('');
  const operationActiveRef = useRef(operationActive);
  const onCloseRef = useRef(onClose);
  operationActiveRef.current = operationActive;
  onCloseRef.current = onClose;

  const effectiveTone = useMemo(
    () => effectiveToneEditsFromDraft(edits, draft, conflictTarget),
    [conflictTarget, draft, edits],
  );
  const previewEdits = effectiveTone.valid ? effectiveTone.value.edits : null;
  const previewIdentity = previewEdits ? toneHistogramEditsIdentity(previewEdits) : 'invalid';
  const visibleChannels = useMemo(() => {
    const channels = new Set<VisibleHistogramChannel>();
    if (showRgb) {
      channels.add('red');
      channels.add('green');
      channels.add('blue');
    }
    if (showLuma) channels.add('luma');
    if (showAlpha) channels.add('alpha');
    return channels;
  }, [showAlpha, showLuma, showRgb]);

  const close = useCallback((): void => {
    if (operationActiveRef.current) return;
    renderGenerationRef.current += 1;
    abortRef.current?.abort();
    onCloseRef.current();
  }, []);

  useEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const dialog = dialogRef.current;
    const preferredInitial = dialog?.querySelector<HTMLElement>('[data-initial-focus]');
    const initialFocus =
      preferredInitial && !preferredInitial.matches(':disabled')
        ? preferredInitial
        : dialog?.querySelector<HTMLElement>(FOCUSABLE);
    initialFocus?.focus();
    const handleKeyDown = (event: KeyboardEvent): void => {
      const currentDialog = dialogRef.current;
      if (!currentDialog) return;
      if (event.key === 'Escape' && !operationActiveRef.current) {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(currentDialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable.at(-1)!;
      const preferredStart = currentDialog.querySelector<HTMLElement>('[data-initial-focus]');
      const cycleStart =
        preferredStart && !preferredStart.matches(':disabled') ? preferredStart : first;
      if (!currentDialog.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : cycleStart).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        cycleStart.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      renderGenerationRef.current += 1;
      abortRef.current?.abort();
      document.body.style.overflow = previousOverflow;
      returnFocusRef.current?.focus();
    };
  }, [close]);

  useEffect(() => {
    renderGenerationRef.current += 1;
    const generation = renderGenerationRef.current;
    abortRef.current?.abort();
    if (operationActive) {
      setHistogramMessage('A protected operation is active; histogram rendering is paused.');
      return;
    }
    if (!previewEdits) {
      setHistogramMessage(
        `${effectiveTone.message} Preview rendering is paused; the last valid histogram remains visible.`,
      );
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const sourceIdentity = `${projectGeneration}:${sourceHash}`;
    if (sourceIdentityRef.current !== sourceIdentity) {
      sourceIdentityRef.current = sourceIdentity;
      sourceHistogramRef.current = null;
      setSourceHistogram(null);
      setCurrentHistogram(null);
    }
    const request = captureToneHistogramRequest(
      generation,
      projectGeneration,
      sourceHash,
      previewEdits,
    );
    setHistogramMessage('Rendering bounded byte-domain histogram…');

    const render = sourceHistogramRef.current
      ? renderCurrentToneHistogram(
          sourceDataUrl,
          previewEdits,
          renderPreview,
          controller.signal,
        ).then((current) => ({ source: sourceHistogramRef.current!, current }))
      : renderInitialToneHistograms(sourceDataUrl, previewEdits, renderPreview, controller.signal);

    void render
      .then((result) => {
        if (
          controller.signal.aborted ||
          !isToneHistogramRequestCurrent(
            request,
            renderGenerationRef.current,
            projectGeneration,
            sourceHash,
            previewEdits,
          )
        ) {
          return;
        }
        sourceHistogramRef.current = result.source;
        setSourceHistogram(result.source);
        setCurrentHistogram(result.current);
        setHistogramMessage('Bounded source and rendered-preview histograms are current.');
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || renderGenerationRef.current !== generation) return;
        setHistogramMessage(
          error instanceof Error ? error.message : 'The bounded histogram render failed.',
        );
      });
    return () => controller.abort();
  }, [
    previewEdits,
    previewIdentity,
    operationActive,
    projectGeneration,
    renderPreview,
    sourceDataUrl,
    sourceHash,
    effectiveTone.message,
  ]);

  const updateText =
    (key: keyof ToneDraft) =>
    (event: ChangeEvent<HTMLInputElement>): void =>
      setDraft((current) => ({ ...current, [key]: event.target.value }));

  return (
    <div className="tone-workspace__backdrop">
      <div
        ref={dialogRef}
        className="tone-workspace"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tone-workspace-title"
      >
        <header className="tone-workspace__header">
          <div>
            <p className="eyebrow">Deterministic byte-domain processing</p>
            <h2 id="tone-workspace-title">Tone and histogram</h2>
          </div>
          <button type="button" disabled={operationActive} onClick={close}>
            Cancel
          </button>
        </header>

        <p className="tone-workspace__warning">
          Histograms describe bounded 8-bit preview bytes. They are not ICC-, HDR-, linear-light-,
          perceptual-, or color-managed measurements.
        </p>

        {conflictTarget ? (
          <p role="status">
            Apply will resolve only the complete{' '}
            {conflictTarget === 'levels' ? 'levels' : 'channel-gains'} conflict tuple. The other
            tone group remains unchanged.
          </p>
        ) : null}

        <div className="tone-workspace__controls">
          <fieldset disabled={operationActive || conflictTarget === 'channelGains'}>
            <legend>Levels</legend>
            <label className="tone-workspace__toggle">
              <input
                data-initial-focus
                type="checkbox"
                checked={draft.levelsEnabled}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, levelsEnabled: event.target.checked }))
                }
              />
              Enable levels
            </label>
            <div className="tone-workspace__fields">
              <label>
                Input black
                <input
                  inputMode="numeric"
                  value={draft.inputBlack}
                  onChange={updateText('inputBlack')}
                />
              </label>
              <label>
                Input white
                <input
                  inputMode="numeric"
                  value={draft.inputWhite}
                  onChange={updateText('inputWhite')}
                />
              </label>
              <label>
                Output black
                <input
                  inputMode="numeric"
                  value={draft.outputBlack}
                  onChange={updateText('outputBlack')}
                />
              </label>
              <label>
                Output white
                <input
                  inputMode="numeric"
                  value={draft.outputWhite}
                  onChange={updateText('outputWhite')}
                />
              </label>
            </div>
            <button
              type="button"
              onClick={() => setDraft((current) => resetToneDraftForContext(current, 'levels'))}
            >
              Reset levels
            </button>
          </fieldset>

          <fieldset disabled={operationActive || conflictTarget === 'levels'}>
            <legend>RGB channel gains</legend>
            <label className="tone-workspace__toggle">
              <input
                type="checkbox"
                checked={draft.channelGainsEnabled}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    channelGainsEnabled: event.target.checked,
                  }))
                }
              />
              Enable channel gains
            </label>
            <div className="tone-workspace__fields">
              <label>
                Red gain %
                <input inputMode="numeric" value={draft.redGain} onChange={updateText('redGain')} />
              </label>
              <label>
                Green gain %
                <input
                  inputMode="numeric"
                  value={draft.greenGain}
                  onChange={updateText('greenGain')}
                />
              </label>
              <label>
                Blue gain %
                <input
                  inputMode="numeric"
                  value={draft.blueGain}
                  onChange={updateText('blueGain')}
                />
              </label>
            </div>
            <button
              type="button"
              onClick={() =>
                setDraft((current) => resetToneDraftForContext(current, 'channelGains'))
              }
            >
              Reset channel gains
            </button>
          </fieldset>
        </div>

        <div className="tone-workspace__histogram-controls" aria-label="Histogram channels">
          <label>
            <input
              type="checkbox"
              checked={showRgb}
              onChange={(event) => setShowRgb(event.target.checked)}
            />{' '}
            RGB
          </label>
          <label>
            <input
              type="checkbox"
              checked={showLuma}
              onChange={(event) => setShowLuma(event.target.checked)}
            />{' '}
            Luma
          </label>
          <label>
            <input
              type="checkbox"
              checked={showAlpha}
              onChange={(event) => setShowAlpha(event.target.checked)}
            />{' '}
            Alpha
          </label>
        </div>

        <p role={effectiveTone.valid ? 'status' : 'alert'} aria-live="polite">
          {effectiveTone.valid ? histogramMessage : effectiveTone.message}
        </p>

        {visibleChannels.size === 0 ? (
          <p role="status">Choose at least one histogram channel.</p>
        ) : null}
        {visibleChannels.size > 0 && sourceHistogram && currentHistogram ? (
          <div className="tone-workspace__histograms">
            <HistogramCard
              title="Bounded source"
              histogram={sourceHistogram}
              visible={visibleChannels}
            />
            <HistogramCard
              title="Current rendered preview"
              histogram={currentHistogram}
              visible={visibleChannels}
            />
          </div>
        ) : null}

        <footer className="tone-workspace__actions">
          {conflictTarget ? null : (
            <button
              type="button"
              disabled={operationActive}
              onClick={() => setDraft((current) => resetToneDraftForContext(current))}
            >
              Reset all tone settings
            </button>
          )}
          <button
            type="button"
            disabled={operationActive || !effectiveTone.valid}
            onClick={() => {
              if (!effectiveTone.valid) return;
              onApply(effectiveTone.value.levels, effectiveTone.value.gains);
            }}
          >
            {conflictTarget === 'levels'
              ? 'Apply custom levels'
              : conflictTarget === 'channelGains'
                ? 'Apply custom channel gains'
                : 'Apply'}
          </button>
          <button type="button" disabled={operationActive} onClick={close}>
            Cancel
          </button>
        </footer>
      </div>
    </div>
  );
};
