import { describe, expect, it } from 'vitest';

import {
  annotateTrace,
  createTraceContext,
  enterTraceContext,
  getActiveTrace,
  runWithTrace,
  snapshotTrace,
} from '../src/observability/traceContext';

describe('trace context', () => {
  it('creates and stores trace metadata per async context', async () => {
    const context = createTraceContext({ traceId: 'trace-1', spanId: 'span-1' });
    await runWithTrace(context, async () => {
      const active = getActiveTrace();
      expect(active?.traceId).toBe('trace-1');
      annotateTrace({ route: '/render' });
      const snapshot = snapshotTrace();
      expect(snapshot?.attributes.route).toBe('/render');
    });
  });

  it('supports imperative context entry', () => {
    const context = createTraceContext();
    enterTraceContext(context);
    annotateTrace({ method: 'GET' });
    const active = getActiveTrace();
    expect(active?.attributes.method).toBe('GET');
  });
});
