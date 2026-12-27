'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import type {
  ChannelGainsEditSettings,
  CropEditSettings,
  LevelsEditSettings,
  ResizeEditSettings,
  ScalarEditSettingKey,
} from './verified-editor-model';
import type { ReviewingPatchReviewWorkflow } from './patch-review-workflow';

export interface PatchReviewPanelProps {
  state: ReviewingPatchReviewWorkflow;
  protectedOperationActive: boolean;
  mutationActive: boolean;
  onApply(): void;
  onCancel(): void;
  onExport(): void;
  onResolveScalar(
    key: ScalarEditSettingKey,
    choice: 'current' | 'target' | 'custom',
    value?: number,
  ): void;
  onResolveCrop(choice: 'current' | 'target' | 'custom', value?: CropEditSettings): void;
  onResolveResize(choice: 'current' | 'target' | 'custom', value?: ResizeEditSettings): void;
  onResolveLevels(choice: 'current' | 'target' | 'custom', value?: LevelsEditSettings): void;
  onResolveChannelGains(
    choice: 'current' | 'target' | 'custom',
    value?: ChannelGainsEditSettings,
  ): void;
}

const focusableSelector =
  'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const parseCompleteTuple = <T,>(form: HTMLFormElement, label: string): T => {
  const data = new FormData(form);
  const raw = data.get('value');
  if (typeof raw !== 'string') throw new Error(`${label} custom value is missing.`);
  return JSON.parse(raw) as T;
};

export const PatchReviewPanel = ({
  state,
  protectedOperationActive,
  mutationActive,
  onApply,
  onCancel,
  onExport,
  onResolveScalar,
  onResolveCrop,
  onResolveResize,
  onResolveLevels,
  onResolveChannelGains,
}: PatchReviewPanelProps) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [validationMessage, setValidationMessage] = useState('');
  const { preview, pendingPatch, unresolvedCount } = state.restored;
  const patch = pendingPatch.patch;
  const mutationBlocked = protectedOperationActive || mutationActive;

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocusRef.current?.focus();
    };
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && !protectedOperationActive) {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const focusable = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(focusableSelector),
    );
    if (focusable.length === 0) return;
    const first = focusable[0]!;
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="patch-review__backdrop">
      <div
        ref={dialogRef}
        className="patch-review"
        role="dialog"
        aria-modal="true"
        aria-labelledby="patch-review-title"
        onKeyDown={handleKeyDown}
      >
        <header className="patch-review__header">
          <div>
            <p className="eyebrow">Verified edit patch</p>
            <h2 id="patch-review-title">Review patch before applying</h2>
          </div>
          <button
            data-initial-focus
            type="button"
            disabled={protectedOperationActive}
            onClick={onCancel}
          >
            Cancel review
          </button>
        </header>

        <p role="status" aria-live="polite">
          {unresolvedCount} unresolved conflict{unresolvedCount === 1 ? '' : 's'}.
          {preview.alreadyApplied ? ' This patch is already applied.' : ''}
          {preview.noOp ? ' This patch has no edit changes.' : ''}
        </p>
        {validationMessage ? <p role="alert">{validationMessage}</p> : null}

        <dl className="patch-review__identity">
          <dt>Patch ID</dt>
          <dd>
            <code className="verified-id">{patch.patchId}</code>
          </dd>
          <dt>Source hash</dt>
          <dd>
            <code className="verified-id">{patch.sourceHash}</code>
          </dd>
          <dt>Origin</dt>
          <dd>{patch.origin.kind}</dd>
          <dt>Origin revision</dt>
          <dd>{patch.origin.revisionId ?? 'None'}</dd>
          <dt>Origin snapshot</dt>
          <dd>{patch.origin.snapshotId ?? 'None'}</dd>
          <dt>Message</dt>
          <dd>{patch.origin.message ?? 'None'}</dd>
          <dt>Timestamp</dt>
          <dd>{patch.origin.createdAt ?? 'None'}</dd>
          <dt>Current branch / HEAD</dt>
          <dd>
            {pendingPatch.expectedCurrentBranch} /{' '}
            <code className="verified-id">{pendingPatch.expectedCurrentRevisionId}</code>
          </dd>
        </dl>

        <section aria-labelledby="patch-scalar-title">
          <h3 id="patch-scalar-title">Scalar changes</h3>
          {preview.scalarDifferences.length === 0 ? (
            <p>None</p>
          ) : (
            <ul className="patch-review__changes">
              {preview.scalarDifferences.map((difference) => {
                const conflicted = preview.scalarConflicts.some(
                  (entry) => entry.key === difference.key,
                );
                return (
                  <li key={difference.key}>
                    <strong>{difference.key}</strong>: {difference.base} → {difference.target};
                    current {difference.current}
                    {conflicted ? (
                      <div
                        className="patch-review__resolutions"
                        aria-label={`${difference.key} conflict resolution`}
                      >
                        <button
                          type="button"
                          disabled={mutationBlocked}
                          onClick={() => onResolveScalar(difference.key, 'current')}
                        >
                          Keep current
                        </button>
                        <button
                          type="button"
                          disabled={mutationBlocked}
                          onClick={() => onResolveScalar(difference.key, 'target')}
                        >
                          Use target
                        </button>
                        <form
                          onSubmit={(event: FormEvent<HTMLFormElement>) => {
                            event.preventDefault();
                            const value = Number(new FormData(event.currentTarget).get('value'));
                            onResolveScalar(difference.key, 'custom', value);
                          }}
                        >
                          <label>
                            Custom {difference.key}{' '}
                            <input name="value" type="number" required disabled={mutationBlocked} />
                          </label>
                          <button type="submit" disabled={mutationBlocked}>
                            Use custom
                          </button>
                        </form>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {preview.cropDifference ? (
          <section aria-labelledby="patch-crop-title">
            <h3 id="patch-crop-title">Grouped crop change</h3>
            <pre>{JSON.stringify(preview.cropDifference, null, 2)}</pre>
            {preview.cropConflict ? (
              <div className="patch-review__resolutions">
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveCrop('current')}
                >
                  Keep complete current crop
                </button>
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveCrop('target')}
                >
                  Use complete target crop
                </button>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    try {
                      onResolveCrop(
                        'custom',
                        parseCompleteTuple<CropEditSettings>(event.currentTarget, 'Crop'),
                      );
                      setValidationMessage('');
                    } catch (error) {
                      setValidationMessage(
                        error instanceof Error ? error.message : 'Custom crop JSON is invalid.',
                      );
                    }
                  }}
                >
                  <label>
                    Complete custom crop tuple JSON
                    <textarea name="value" required disabled={mutationBlocked} />
                  </label>
                  <button type="submit" disabled={mutationBlocked}>
                    Use custom crop
                  </button>
                </form>
              </div>
            ) : null}
          </section>
        ) : null}

        {preview.resizeDifference ? (
          <section aria-labelledby="patch-resize-title">
            <h3 id="patch-resize-title">Grouped resize change</h3>
            <pre>{JSON.stringify(preview.resizeDifference, null, 2)}</pre>
            {preview.resizeConflict ? (
              <div className="patch-review__resolutions">
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveResize('current')}
                >
                  Keep complete current resize
                </button>
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveResize('target')}
                >
                  Use complete target resize
                </button>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    try {
                      onResolveResize(
                        'custom',
                        parseCompleteTuple<ResizeEditSettings>(event.currentTarget, 'Resize'),
                      );
                      setValidationMessage('');
                    } catch (error) {
                      setValidationMessage(
                        error instanceof Error ? error.message : 'Custom resize JSON is invalid.',
                      );
                    }
                  }}
                >
                  <label>
                    Complete custom resize tuple JSON
                    <textarea name="value" required disabled={mutationBlocked} />
                  </label>
                  <button type="submit" disabled={mutationBlocked}>
                    Use custom resize
                  </button>
                </form>
              </div>
            ) : null}
          </section>
        ) : null}

        {preview.levelsDifference ? (
          <section aria-labelledby="patch-levels-title">
            <h3 id="patch-levels-title">Grouped levels change</h3>
            <pre>{JSON.stringify(preview.levelsDifference, null, 2)}</pre>
            {preview.levelsConflict ? (
              <div className="patch-review__resolutions">
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveLevels('current')}
                >
                  Keep complete current levels
                </button>
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveLevels('target')}
                >
                  Use complete target levels
                </button>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    try {
                      onResolveLevels(
                        'custom',
                        parseCompleteTuple<LevelsEditSettings>(event.currentTarget, 'Levels'),
                      );
                      setValidationMessage('');
                    } catch (error) {
                      setValidationMessage(
                        error instanceof Error ? error.message : 'Custom levels JSON is invalid.',
                      );
                    }
                  }}
                >
                  <label>
                    Complete custom levels tuple JSON
                    <textarea name="value" required disabled={mutationBlocked} />
                  </label>
                  <button type="submit" disabled={mutationBlocked}>
                    Use custom levels
                  </button>
                </form>
              </div>
            ) : null}
          </section>
        ) : null}

        {preview.channelGainsDifference ? (
          <section aria-labelledby="patch-channel-gains-title">
            <h3 id="patch-channel-gains-title">Grouped channel-gain change</h3>
            <pre>{JSON.stringify(preview.channelGainsDifference, null, 2)}</pre>
            {preview.channelGainsConflict ? (
              <div className="patch-review__resolutions">
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveChannelGains('current')}
                >
                  Keep complete current channel gains
                </button>
                <button
                  type="button"
                  disabled={mutationBlocked}
                  onClick={() => onResolveChannelGains('target')}
                >
                  Use complete target channel gains
                </button>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    try {
                      onResolveChannelGains(
                        'custom',
                        parseCompleteTuple<ChannelGainsEditSettings>(
                          event.currentTarget,
                          'Channel gains',
                        ),
                      );
                      setValidationMessage('');
                    } catch (error) {
                      setValidationMessage(
                        error instanceof Error
                          ? error.message
                          : 'Custom channel-gains JSON is invalid.',
                      );
                    }
                  }}
                >
                  <label>
                    Complete custom channel-gains tuple JSON
                    <textarea name="value" required disabled={mutationBlocked} />
                  </label>
                  <button type="submit" disabled={mutationBlocked}>
                    Use custom channel gains
                  </button>
                </form>
              </div>
            ) : null}
          </section>
        ) : null}

        <footer className="patch-review__actions">
          <button type="button" disabled={protectedOperationActive} onClick={onExport}>
            Export patch
          </button>
          <button
            type="button"
            disabled={
              mutationBlocked || unresolvedCount > 0 || preview.noOp || preview.alreadyApplied
            }
            onClick={onApply}
          >
            Apply to working tree
          </button>
        </footer>
      </div>
    </div>
  );
};
