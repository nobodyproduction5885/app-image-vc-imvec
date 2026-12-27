'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

import {
  SCALAR_EDIT_SETTING_KEYS,
  type VerifiedImageStash,
  type VerifiedImageStashId,
} from './verified-editor-model';

export interface StashWorkspaceProps {
  stashes: readonly VerifiedImageStash[];
  dirty: boolean;
  operationActive: boolean;
  onClose(): void;
  onCreate(name: string): Promise<boolean>;
  onApply(stashId: VerifiedImageStashId): void;
  onRename(stashId: VerifiedImageStashId, name: string): void;
  onDrop(stashId: VerifiedImageStashId): void;
  onExport(stashId: VerifiedImageStashId): void;
}

const focusableSelector =
  'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const StashWorkspace = ({
  stashes,
  dirty,
  operationActive,
  onClose,
  onCreate,
  onApply,
  onRename,
  onDrop,
  onExport,
}: StashWorkspaceProps) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => {
      mountedRef.current = false;
      document.body.style.overflow = previousOverflow;
      previousFocusRef.current?.focus();
    };
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && !operationActive) {
      event.preventDefault();
      onClose();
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
    <div className="stash-workspace__backdrop">
      <div
        ref={dialogRef}
        className="stash-workspace"
        role="dialog"
        aria-modal="true"
        aria-labelledby="stash-workspace-title"
        onKeyDown={handleKeyDown}
      >
        <header className="stash-workspace__header">
          <div>
            <p className="eyebrow">Persistent working changes</p>
            <h2 id="stash-workspace-title">Stashes</h2>
          </div>
          <button data-initial-focus type="button" disabled={operationActive} onClick={onClose}>
            Close
          </button>
        </header>

        <form
          onSubmit={async (event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            setCreating(true);
            const created = await onCreate(String(data.get('name') ?? ''));
            if (!mountedRef.current) return;
            setCreating(false);
            if (created) form.reset();
          }}
        >
          <label>
            Stash name <input name="name" maxLength={120} required />
          </label>
          <button type="submit" disabled={!dirty || operationActive || creating}>
            Stash working changes
          </button>
          <p>This explicit action saves dirty edits, then restores the working tree to HEAD.</p>
        </form>

        <p role="status" aria-live="polite">
          {stashes.length} persistent stash{stashes.length === 1 ? '' : 'es'}.
        </p>
        {stashes.length === 0 ? (
          <p>No stashes yet.</p>
        ) : (
          <ol className="stash-workspace__list">
            {stashes.map((stash) => (
              <li key={stash.stashId}>
                <h3>{stash.name}</h3>
                <dl>
                  <dt>Stash ID</dt>
                  <dd>
                    <code className="verified-id">{stash.stashId}</code>
                  </dd>
                  <dt>Source branch / HEAD</dt>
                  <dd>
                    {stash.baseBranch} / <code className="verified-id">{stash.baseRevisionId}</code>
                  </dd>
                  <dt>Created</dt>
                  <dd>{stash.createdAt}</dd>
                  <dt>Scalar changes</dt>
                  <dd>
                    {
                      SCALAR_EDIT_SETTING_KEYS.filter(
                        (key) => stash.baseEdits[key] !== stash.targetEdits[key],
                      ).length
                    }
                  </dd>
                  <dt>Crop</dt>
                  <dd>
                    {stash.targetEdits.cropEnabled
                      ? 'Enabled grouped crop'
                      : 'Target crop disabled'}
                  </dd>
                  <dt>Resize</dt>
                  <dd>
                    {stash.targetEdits.resizeEnabled
                      ? `${stash.targetEdits.resizeWidth} × ${stash.targetEdits.resizeHeight}`
                      : 'Target resize disabled'}
                  </dd>
                </dl>
                <div className="stash-workspace__actions">
                  <button
                    type="button"
                    disabled={operationActive}
                    onClick={() => onApply(stash.stashId)}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    disabled={operationActive}
                    onClick={() => onExport(stash.stashId)}
                  >
                    Export patch
                  </button>
                </div>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const name = String(new FormData(event.currentTarget).get('name') ?? '');
                    onRename(stash.stashId, name);
                  }}
                >
                  <label>
                    Rename {stash.name}
                    <input name="name" defaultValue={stash.name} maxLength={120} required />
                  </label>
                  <button type="submit" disabled={operationActive}>
                    Rename
                  </button>
                </form>
                <button
                  type="button"
                  disabled={operationActive}
                  onClick={() => {
                    if (
                      window.confirm(`Drop stash “${stash.name}”? Working edits will not change.`)
                    ) {
                      onDrop(stash.stashId);
                    }
                  }}
                >
                  Drop
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
};
