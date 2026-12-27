import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_EDITS, type VerifiedImageStash } from './verified-editor-model';
import { StashWorkspace } from './stash-workspace';

const stash = {
  stashId: `imagevc-stash-v1-sha256:${'4'.repeat(64)}`,
  name: 'Cross-branch crop',
  createdAt: '2026-08-11T18:00:00.000Z',
  sourceHash: `sha256:${'5'.repeat(64)}`,
  baseBranch: 'topic',
  baseRevisionId: `imagevc-revision-v1-sha256:${'6'.repeat(64)}`,
  baseSnapshotId: `imagevc-snapshot-v1-sha256:${'7'.repeat(64)}`,
  baseEdits: { ...DEFAULT_EDITS },
  targetEdits: {
    ...DEFAULT_EDITS,
    cropEnabled: 1,
    cropX: 1,
    cropY: 2,
    cropWidth: 8,
    cropHeight: 6,
  },
} as VerifiedImageStash;

describe('StashWorkspace', () => {
  it('renders stash-and-reset disclosure, complete IDs, and explicit lifecycle controls', () => {
    const html = renderToStaticMarkup(
      <StashWorkspace
        stashes={[stash]}
        dirty
        operationActive={false}
        onClose={vi.fn()}
        onCreate={vi.fn(async () => true)}
        onApply={vi.fn()}
        onRename={vi.fn()}
        onDrop={vi.fn()}
        onExport={vi.fn()}
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('restores the working tree to HEAD');
    expect(html).toContain(stash.stashId);
    expect(html).toContain(stash.baseRevisionId);
    expect(html).toContain('Apply</button>');
    expect(html).toContain('Rename');
    expect(html).toContain('Drop');
    expect(html).toContain('Export patch');
  });
});
