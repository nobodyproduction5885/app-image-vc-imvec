import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { CropWorkspace } from './crop-workspace';

describe('CropWorkspace static presentation', () => {
  it('renders all accessible handles, numeric fields, presets, and actions', () => {
    const markup = renderToStaticMarkup(
      <CropWorkspace
        projectGeneration={1}
        sourceHash={`sha256:${'a'.repeat(64)}`}
        sourceDataUrl="data:image/png;base64,AA=="
        sourceWidth={17}
        sourceHeight={11}
        crop={{ cropEnabled: 1, cropX: 2, cropY: 3, cropWidth: 7, cropHeight: 5 }}
        operationActive={false}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('Original-source pixels');
    expect(markup).toContain('Move crop rectangle');
    for (const label of [
      'north west',
      'north',
      'north east',
      'east',
      'south east',
      'south',
      'south west',
      'west',
    ]) {
      expect(markup).toContain(`Resize crop ${label} handle`);
    }
    for (const value of ['Free', 'Original', '1:1', '4:3', '16:9']) {
      expect(markup).toContain(value);
    }
    expect(markup).toContain('Apply crop');
    expect(markup).toContain('Cancel crop edit');
    expect(markup).toContain('Reset crop');
    expect(markup).toContain('Source 17 × 11; crop x=2, y=3, 7 × 5.');
  });

  it('disables protected actions while retaining the crop summary', () => {
    const markup = renderToStaticMarkup(
      <CropWorkspace
        projectGeneration={1}
        sourceHash={`sha256:${'b'.repeat(64)}`}
        sourceDataUrl="data:image/png;base64,AA=="
        sourceWidth={4}
        sourceHeight={3}
        crop={{ cropEnabled: 0, cropX: 0, cropY: 0, cropWidth: 0, cropHeight: 0 }}
        operationActive
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(markup).toContain('disabled=""');
    expect(markup).toContain('Source 4 × 3; crop x=0, y=0, 4 × 3.');
  });
});
