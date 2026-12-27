import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ImageVcEditor, type EditorEnvironment } from '@imagevc/editor-ui';
import { documentSessionIsDirty } from '@imagevc/project-persistence';
import { getCurrentWindow } from '@tauri-apps/api/window';

import { DesktopDocumentController, type DocumentDecision } from './document-controller';
import { DocumentPrompts } from './document-prompts';
import { bindDesktopLifecycle } from './desktop-lifecycle';
import { createTauriProjectPersistenceAdapter } from './tauri-adapter';
import { C3_IPC_WITNESS_CONTRACT, createC3IpcWitness } from './c3-ipc-witness';

// Compiled only for the isolated C3 diagnostic Vite mode, never enabled at runtime.
const c3Witness = import.meta.env.MODE === 'c3-ipc-witness' ? createC3IpcWitness() : null;
if (c3Witness) {
  Object.defineProperty(window, '__imagevcC3AdapterWitnessV1', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({
      contract: C3_IPC_WITNESS_CONTRACT,
      snapshot: c3Witness.snapshot,
    }),
  });
}

const decisionLabels: Record<DocumentDecision, string> = {
  save: 'Save project',
  'save-as': 'Save As',
  discard: 'Discard',
  replace: 'Replace',
  cancel: 'Cancel',
};

const ProjectDecision = ({ prompts }: { prompts: DocumentPrompts }) => {
  const question = useSyncExternalStore(prompts.subscribe, prompts.getSnapshot);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!question || !dialog.current) return;
    const element = dialog.current;
    const previousFocus = document.activeElement;
    element.showModal();
    element.querySelector<HTMLButtonElement>('[data-cancel]')?.focus();
    return () => {
      element.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [question]);
  return question ? (
    <dialog
      ref={dialog}
      className="desktop-decision"
      aria-labelledby="project-decision-title"
      aria-describedby="project-decision-message"
      onCancel={(event) => {
        event.preventDefault();
        prompts.answer('cancel');
      }}
    >
      <h2 id="project-decision-title">{question.title}</h2>
      <p id="project-decision-message">{question.message}</p>
      <div className="desktop-actions">
        {question.decisions.map((decision) => (
          <button
            type="button"
            className="button"
            key={decision}
            data-cancel={decision === 'cancel' ? '' : undefined}
            onClick={() => prompts.answer(decision)}
          >
            {decisionLabels[decision]}
          </button>
        ))}
      </div>
    </dialog>
  ) : null;
};

export const App = () => {
  const prompts = useMemo(() => new DocumentPrompts(), []);
  const controller = useMemo(
    () =>
      new DesktopDocumentController(
        createTauriProjectPersistenceAdapter(undefined, c3Witness?.observe),
        prompts.ask,
      ),
    [prompts],
  );
  const environment: EditorEnvironment = controller;
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [ready, setReady] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => {
    const dispose = bindDesktopLifecycle(
      controller,
      getCurrentWindow(),
      {
        events: window,
        setTitle: (title) => {
          document.title = title;
        },
      },
      () => setReady(true),
    );
    return () => {
      dispose();
      prompts.answer('cancel');
    };
  }, [controller, prompts]);
  useEffect(() => {
    if (ready) void controller.refreshRecovery(false);
  }, [controller, ready]);
  const disabled = !ready || view.busy || view.editorBusy;
  const dirty = documentSessionIsDirty(view.session);
  return (
    <div className={`desktop-shell${advanced ? ' desktop-shell--advanced' : ''}`}>
      <header className="desktop-header">
        <div className="desktop-heading">
          <strong>ImageVC</strong>
          <span aria-label="Project save state">
            {dirty ? 'Unsaved project' : view.available ? 'Project saved' : 'No project'}
          </span>
          <span className="desktop-project-name">{view.name}</span>
        </div>
        <nav className="desktop-actions" aria-label="Project actions">
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={controller.selectImage}
          >
            Open image
          </button>
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => void controller.open()}
          >
            Open project
          </button>
          <button
            type="button"
            className="button button--primary"
            disabled={
              disabled || !view.available || view.uncertain || !!view.session.externalModification
            }
            onClick={() => void controller.save()}
          >
            Save project
          </button>
          <button
            type="button"
            className="button"
            disabled={disabled || !view.available}
            onClick={() => void controller.save(true)}
          >
            Save As
          </button>
          <button
            type="button"
            className="button"
            disabled={disabled || !view.available}
            onClick={() => void controller.exportPng()}
          >
            Export PNG
          </button>
          <button
            type="button"
            className="button"
            disabled={disabled || !view.session.location}
            onClick={() => void controller.showLocation()}
          >
            Show location
          </button>
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => void controller.refreshRecovery()}
          >
            Recovery
          </button>
          <button
            type="button"
            className="button"
            aria-pressed={advanced}
            onClick={() => setAdvanced(!advanced)}
          >
            Advanced project tools
          </button>
        </nav>
        <p className="desktop-hint">
          Commit changes saves a history version. Save project writes the complete project to disk.
          Ctrl+O opens; Ctrl+S saves; Ctrl+Shift+S saves as.
        </p>
        <p role="status" className={view.errorCode ? 'desktop-error' : ''}>
          {view.message}
        </p>
        {!ready && (
          <p role="alert">
            Waiting for protected window controls. Keep this window open if setup fails.
          </p>
        )}
        {(view.session.externalModification || view.uncertain) && (
          <section className="desktop-warning" aria-label="Project conflict">
            <h2>{view.uncertain ? 'Write verification required' : 'Project changed on disk'}</h2>
            <p>
              Your editor is kept open. Check the file, reopen it after deciding about your work, or
              save to another location.
            </p>
            <div className="desktop-actions">
              <button
                type="button"
                className="button"
                disabled={disabled || !view.session.location}
                onClick={() => void controller.inspect()}
              >
                Check file on disk
              </button>
              <button
                type="button"
                className="button"
                disabled={disabled || !view.session.location}
                onClick={() => void controller.reopen()}
              >
                Reopen from disk
              </button>
              <button
                type="button"
                className="button"
                disabled={disabled || !view.available}
                onClick={() => void controller.save(true)}
              >
                Save conflict as
              </button>
              <button
                type="button"
                className="button"
                disabled={disabled || view.uncertain || !view.session.externalModification}
                onClick={() => void controller.replaceExternal()}
              >
                Replace changed project
              </button>
            </div>
          </section>
        )}
      </header>
      {view.recoveryOpen && (
        <section className="desktop-recovery" aria-label="Project recovery">
          <h2>Project recovery</h2>
          <p>
            Review a complete project before restoring. Recovery copies have no owned save location.
          </p>
          <div className="desktop-actions">
            <button
              type="button"
              className="button"
              disabled={disabled || view.recoveryPage === 0}
              onClick={() => void controller.previousRecoveryPage()}
            >
              Previous recovery page
            </button>
            <span>Page {view.recoveryPage + 1}</span>
            <button
              type="button"
              className="button"
              disabled={disabled || view.recovery.nextCursor === null}
              onClick={() => void controller.nextRecoveryPage()}
            >
              Next recovery page
            </button>
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={() => void controller.refreshRecovery()}
            >
              Refresh recovery list
            </button>
            <button type="button" className="button" onClick={controller.hideRecovery}>
              Hide recovery
            </button>
          </div>
          <ul aria-label="Recovery candidates">
            {view.recovery.candidates.map((candidate) => (
              <li key={candidate.id}>
                <strong>{candidate.displayName}</strong> — {candidate.byteLength.toLocaleString()}{' '}
                bytes
                <button
                  type="button"
                  className="button"
                  disabled={disabled}
                  onClick={() => void controller.reviewRecovery(candidate.id)}
                >
                  Review {candidate.displayName}
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={disabled}
                  onClick={() => void controller.discardRecovery(candidate.id)}
                >
                  Discard {candidate.displayName}
                </button>
              </li>
            ))}
          </ul>
          {!view.recovery.candidates.length && <p>No healthy recovery copies on this page.</p>}
          {view.recovery.rejected.length > 0 && (
            <section aria-label="Recovery records requiring attention">
              <h3>Retained records requiring attention</h3>
              <ul>
                {view.recovery.rejected.map((entry) => (
                  <li key={entry.entryName}>
                    {entry.entryName}: {entry.code}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {view.review && (
            <section aria-label="Validated recovery review">
              <h3>{view.review.candidate.displayName}</h3>
              <p>
                Source: {view.review.sourceName}. {view.review.revisionCount} revisions. Branches:{' '}
                {view.review.branches.join(', ')}.
              </p>
              <p>
                {view.review.hasPendingWork
                  ? 'Includes pending workflow state.'
                  : 'No pending merge or patch review.'}
              </p>
              <button
                type="button"
                className="button"
                disabled={disabled}
                onClick={() => void controller.restoreRecovery()}
              >
                Restore reviewed recovery
              </button>
            </section>
          )}
        </section>
      )}
      {ready && <ImageVcEditor environment={environment} />}
      <ProjectDecision prompts={prompts} />
    </div>
  );
};
