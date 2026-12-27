import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ServerRenderResultPanel, type ServerRenderResultPanelProps } from './server-render-result';
import type { ServerRenderWorkflowState } from './server-render-workflow';
import {
  IMAGE_EDIT_SEMANTICS_VERSION,
  type RevisionId,
  type SnapshotId,
} from './verified-editor-model';
import type { SourceHash } from './source-integrity';

const sourceHash = `sha256:${'a'.repeat(64)}` as SourceHash;
const revisionId = `imagevc-revision-v1-sha256:${'b'.repeat(64)}` as RevisionId;
const snapshotId = `imagevc-snapshot-v1-sha256:${'c'.repeat(64)}` as SnapshotId;

const props = (state: ServerRenderWorkflowState): ServerRenderResultPanelProps => ({
  state,
  onCancel: vi.fn(),
  onClear: vi.fn(),
  onDownload: vi.fn(),
});

describe('server render result panel', () => {
  it('renders busy and error states in a dedicated live region', () => {
    const busy = renderToStaticMarkup(
      <ServerRenderResultPanel
        {...props({
          status: 'uploading',
          generation: 1,
          request: {} as never,
          cache: null,
        })}
      />,
    );
    const error = renderToStaticMarkup(
      <ServerRenderResultPanel
        {...props({
          status: 'error',
          generation: 2,
          message: 'Server unavailable.',
          cache: null,
        })}
      />,
    );

    expect(busy).toContain('aria-busy="true"');
    expect(busy).toContain('Uploading committed PNG');
    expect(busy).toContain('Cancel server render');
    expect(error).toContain('role="alert"');
    expect(error).toContain('Server unavailable.');
  });

  it('renders abbreviated IDs with full accessible metadata and exact actions', () => {
    const ready: ServerRenderWorkflowState = {
      status: 'ready',
      generation: 3,
      result: {
        sourceName: 'fixture.png',
        currentBranch: 'main',
        sourceHash,
        revisionId,
        snapshotId,
        etag: `"${snapshotId}"`,
        rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
        bytes: Uint8Array.from([1, 2, 3]),
        width: 2,
        height: 1,
        byteSource: 'reused-from-304',
      },
      cache: {
        sourceHash,
        snapshotId,
        etag: `"${snapshotId}"`,
        bytes: Uint8Array.from([1, 2, 3]),
        width: 2,
        height: 1,
      },
    };

    const markup = renderToStaticMarkup(<ServerRenderResultPanel {...props(ready)} />);

    expect(markup).toContain('Server render ready');
    expect(markup).toContain('sha256:aaaaaaaa…aaaaaaaa');
    expect(markup).toContain('rev:bbbbbbbb…bbbbbbbb');
    expect(markup).toContain('snap:cccccccc…cccccccc');
    expect(markup).toContain(sourceHash);
    expect(markup).toContain(revisionId);
    expect(markup).toContain(snapshotId);
    expect(markup).toContain('Reused from validated 304 cache');
    expect(markup).toContain('Download server PNG');
    expect(markup).toContain('Clear server result');
  });

  it('renders nothing for idle state', () => {
    expect(
      renderToStaticMarkup(
        <ServerRenderResultPanel {...props({ status: 'idle', generation: 0, cache: null })} />,
      ),
    ).toBe('');
  });
});
