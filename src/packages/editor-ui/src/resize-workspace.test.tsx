import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { applyResizePercentagePreset, openResizeWorkflow } from './resize-workflow';
import { ResizeWorkspace, ResizeWorkspaceView } from './resize-workspace';

describe('ResizeWorkspace static presentation', () => {
  it('renders exact fields, accessible presets, estimates, and actions', () => {
    const markup = renderToStaticMarkup(
      <ResizeWorkspace
        projectGeneration={1}
        sourceHash={`sha256:${'a'.repeat(64)}`}
        sourceWidth={17}
        sourceHeight={11}
        crop={{ x: 2, y: 3, width: 7, height: 5 }}
        preResizeWidth={5}
        preResizeHeight={7}
        resize={{ resizeEnabled: 1, resizeWidth: 10, resizeHeight: 14 }}
        operationActive={false}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('Source dimensions');
    expect(markup).toContain('Crop rectangle');
    expect(markup).toContain('Oriented pre-resize dimensions');
    expect(markup).toContain('Exact width');
    expect(markup).toContain('Exact height');
    for (const value of ['25%', '50%', '100%', '200%']) expect(markup).toContain(value);
    expect(markup).toContain('Reset to no resize');
    expect(markup).toContain('Apply resize');
    expect(markup).toContain('Cancel resize edit');
    expect(markup).toContain('560 RGBA bytes');
  });

  it('disables every action during a protected history operation', () => {
    const markup = renderToStaticMarkup(
      <ResizeWorkspace
        projectGeneration={1}
        sourceHash={`sha256:${'b'.repeat(64)}`}
        sourceWidth={4}
        sourceHeight={3}
        crop={{ x: 0, y: 0, width: 4, height: 3 }}
        preResizeWidth={4}
        preResizeHeight={3}
        resize={{ resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 }}
        operationActive
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(markup).toContain('disabled=""');
    expect(markup).toContain('No resize');
  });

  it('presents an oversized preset as recoverable validation without disabling reset or cancel', () => {
    const initial = openResizeWorkflow(
      { status: 'closed', generation: 0 },
      {
        projectGeneration: 1,
        sourceHash: `sha256:${'c'.repeat(64)}`,
        sourceWidth: 8192,
        sourceHeight: 8192,
        crop: { x: 0, y: 0, width: 8192, height: 8192 },
        preResizeWidth: 8192,
        preResizeHeight: 8192,
        resize: { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 },
      },
    );
    const state = applyResizePercentagePreset(initial, 200);
    const markup = renderToStaticMarkup(
      <ResizeWorkspaceView
        state={state}
        operationActive={false}
        setState={vi.fn()}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(markup).toContain('role="status"');
    expect(markup).toContain('Resize output pixel count exceeds');
    expect(markup).toContain('Invalid pixels');
    expect(markup).toMatch(/<button type="button" disabled="">Apply resize<\/button>/);
    expect(markup).toMatch(/<button type="button">Reset to no resize<\/button>/);
    expect(markup).toMatch(/<button type="button">Cancel resize edit<\/button>/);
  });
});
