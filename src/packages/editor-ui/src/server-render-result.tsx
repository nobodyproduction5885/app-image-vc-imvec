import React from 'react';

import { revisionIdPresentation, snapshotIdPresentation } from './verified-editor-state';
import {
  serverRenderSourceHashPresentation,
  type ServerRenderIdentifierPresentation,
  type ServerRenderWorkflowState,
} from './server-render-workflow';

export interface ServerRenderResultPanelProps {
  state: ServerRenderWorkflowState;
  onCancel: () => void;
  onClear: () => void;
  onDownload: () => void;
}

const AccessibleIdentifier = ({
  presentation,
}: {
  presentation: ServerRenderIdentifierPresentation;
}) => (
  <code title={presentation.title} aria-label={presentation.ariaLabel}>
    <span aria-hidden="true">{presentation.visible}</span>
    <span className="visually-hidden">{presentation.full}</span>
  </code>
);

export const ServerRenderResultPanel = ({
  state,
  onCancel,
  onClear,
  onDownload,
}: ServerRenderResultPanelProps) => {
  if (state.status === 'idle') return null;

  if (state.status === 'uploading' || state.status === 'rendering') {
    return (
      <section
        className="server-render"
        aria-label="Committed revision server render"
        aria-live="polite"
        aria-busy="true"
      >
        <div className="server-render__panel">
          <p className="eyebrow">Opt-in server rendering</p>
          <h2>
            {state.status === 'uploading'
              ? 'Uploading committed PNG…'
              : 'Rendering committed revision…'}
          </h2>
          <p>
            Local editing remains available. A stale response will be discarded if the open editor
            changes.
          </p>
          <button type="button" className="button button--quiet" onClick={onCancel}>
            Cancel server render
          </button>
        </div>
      </section>
    );
  }

  if (state.status === 'error') {
    return (
      <section
        className="server-render"
        aria-label="Committed revision server render"
        aria-live="polite"
      >
        <div className="server-render__panel server-render__panel--error" role="alert">
          <p className="eyebrow">Opt-in server rendering</p>
          <h2>Server render unavailable</h2>
          <p>{state.message}</p>
          <button type="button" className="button button--quiet" onClick={onClear}>
            Clear server result
          </button>
        </div>
      </section>
    );
  }

  const source = serverRenderSourceHashPresentation(state.result.sourceHash);
  const revision = revisionIdPresentation(state.result.revisionId);
  const snapshot = snapshotIdPresentation(state.result.snapshotId);
  return (
    <section
      className="server-render"
      aria-label="Committed revision server render"
      aria-live="polite"
    >
      <div className="server-render__panel">
        <p className="eyebrow">Opt-in server rendering</p>
        <h2>Server render ready</h2>
        <dl>
          <div>
            <dt>Source</dt>
            <dd>
              <AccessibleIdentifier presentation={source} />
            </dd>
          </div>
          <div>
            <dt>Requested revision</dt>
            <dd>
              <AccessibleIdentifier
                presentation={{
                  visible: revision.visible,
                  full: state.result.revisionId,
                  title: revision.title,
                  ariaLabel: revision.ariaLabel,
                }}
              />
            </dd>
          </div>
          <div>
            <dt>Snapshot</dt>
            <dd>
              <AccessibleIdentifier
                presentation={{
                  visible: snapshot.visible,
                  full: state.result.snapshotId,
                  title: snapshot.title,
                  ariaLabel: snapshot.ariaLabel,
                }}
              />
            </dd>
          </div>
          <div>
            <dt>ETag</dt>
            <dd>
              <code
                title={state.result.etag}
                aria-label={`Server render ETag ${state.result.etag}`}
              >
                <span aria-hidden="true">{snapshot.visible}</span>
                <span className="visually-hidden">Full ETag {state.result.etag}</span>
              </code>
            </dd>
          </div>
          <div>
            <dt>Renderer semantics</dt>
            <dd>{state.result.rendererSemanticsVersion}</dd>
          </div>
          <div>
            <dt>Dimensions</dt>
            <dd>
              {state.result.width.toLocaleString('en-US')} ×{' '}
              {state.result.height.toLocaleString('en-US')}
            </dd>
          </div>
          <div>
            <dt>PNG bytes</dt>
            <dd>
              {state.result.byteSource === 'rendered'
                ? 'Rendered by server'
                : 'Reused from validated 304 cache'}
            </dd>
          </div>
        </dl>
        <div className="server-render__actions">
          <button type="button" className="button" onClick={onDownload}>
            Download server PNG
          </button>
          <button type="button" className="button button--quiet" onClick={onClear}>
            Clear server result
          </button>
        </div>
      </div>
    </section>
  );
};
