import { readFile } from 'node:fs/promises';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ToneHistogramWorkspace } from './tone-histogram-workspace';
import { DEFAULT_EDITS } from './verified-editor-model';

const renderWorkspace = (
  operationActive = false,
  conflictTarget?: 'levels' | 'channelGains',
): string =>
  renderToStaticMarkup(
    <ToneHistogramWorkspace
      projectGeneration={3}
      sourceHash={`sha256:${'a'.repeat(64)}`}
      sourceDataUrl="data:image/png;base64,fixture"
      edits={{ ...DEFAULT_EDITS }}
      operationActive={operationActive}
      conflictTarget={conflictTarget}
      onApply={vi.fn()}
      onClose={vi.fn()}
    />,
  );

describe('ToneHistogramWorkspace static contract', () => {
  it('exposes every control, channel toggle, warning, and dialog relationship', () => {
    const html = renderWorkspace();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="tone-workspace-title"');
    for (const label of [
      'Enable levels',
      'Input black',
      'Input white',
      'Output black',
      'Output white',
      'Enable channel gains',
      'Red gain %',
      'Green gain %',
      'Blue gain %',
      'Reset levels',
      'Reset channel gains',
      'Reset all tone settings',
      'Apply',
      'Cancel',
      'RGB',
      'Luma',
      'Alpha',
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('not ICC-, HDR-, linear-light-, perceptual-, or color-managed');
    expect(html).toContain('aria-live="polite"');
  });

  it('keeps enabled Cancel controls in the normal tab order', () => {
    const html = renderWorkspace();
    const cancelButtons = html.match(/<button[^>]*>Cancel<\/button>/g) ?? [];
    expect(cancelButtons).toHaveLength(2);
    for (const button of cancelButtons) {
      expect(button).not.toContain('tabindex="-1"');
      expect(button).not.toContain('disabled=""');
    }
  });

  it('disables edits, Apply, Reset, and Cancel during protected work', () => {
    const html = renderWorkspace(true);
    expect(html).toMatch(/<fieldset disabled=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Cancel<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reset all tone settings<\/button>/);
  });

  it('scopes custom merge resolution to one complete tone group', () => {
    const levels = renderWorkspace(false, 'levels');
    expect(levels).toContain('Apply will resolve only the complete levels conflict tuple.');
    expect(levels).toMatch(/<fieldset><legend>Levels<\/legend>/);
    expect(levels).toMatch(/<fieldset disabled=""><legend>RGB channel gains<\/legend>/);
    expect(levels).toContain('Apply custom levels');
    expect(levels).not.toContain('Reset all tone settings');

    const gains = renderWorkspace(false, 'channelGains');
    expect(gains).toContain('Apply will resolve only the complete channel-gains conflict tuple.');
    expect(gains).toMatch(/<fieldset disabled=""><legend>Levels<\/legend>/);
    expect(gains).toMatch(/<fieldset><legend>RGB channel gains<\/legend>/);
    expect(gains).toContain('Apply custom channel gains');
    expect(gains).not.toContain('Reset all tone settings');
  });

  it('defines a contained single-column 390px layout', async () => {
    const css = await readFile(new URL('./globals.css', import.meta.url), 'utf8');
    expect(css).toMatch(/@media\s*\(max-width:\s*700px\)/);
    expect(css).toMatch(/\.tone-workspace\s*\{[^}]*width:\s*100%/);
    expect(css).toMatch(
      /\.tone-workspace__histograms,[\s\S]*\.tone-workspace__fields\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    );
  });
});
