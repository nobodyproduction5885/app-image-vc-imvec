import { describe, expect, it, vi } from 'vitest';

import { loadExtensionRegistry } from '../src/extensions';
import { createServerMetrics } from '../src/metrics';
import { PlanRegistry } from '../src/planRegistry';
import { createDiagnosticsSnapshot } from '../src/observability/diagnostics';

const createRendererStub = () => ({
  warm: vi.fn().mockResolvedValue(undefined),
  render: vi.fn().mockResolvedValue(new Uint8Array()),
  assemble: vi.fn().mockResolvedValue(new Uint8Array()),
});

describe('createDiagnosticsSnapshot', () => {
  it('returns observability state with sanitized telemetry details', () => {
    const metrics = createServerMetrics();
    metrics.extensions.heartbeat.set({ event: 'plan' }, Date.now() / 1000);
    metrics.extensions.health.set({ extension: 'reference-audit' }, 1);
    metrics.extensions.latency.observe({ extension: 'reference-audit', event: 'plan' }, 0.01);

    const planRegistry = new PlanRegistry(createRendererStub() as never);
    const extensionRegistry = loadExtensionRegistry({
      IMAGEVC_EXTENSIONS: 'reference-audit',
    } as NodeJS.ProcessEnv);

    const telemetryUrl = new URL('https://example.com/otel?token=abc');
    telemetryUrl.username = 'user';
    telemetryUrl.password = 'secret';

    const snapshot = createDiagnosticsSnapshot({
      metrics,
      planRegistry,
      extensionRegistry,
      sweepIntervalMs: 60000,
      extensionHealth: [{ name: 'reference-audit', status: 'ok' }],
      persistenceStatus: undefined,
      telemetry: {
        enabled: true,
        endpoint: telemetryUrl.toString(),
        serviceName: 'imagevc-server',
        sampleRatio: 0.5,
        flushIntervalMs: 5000,
        timeoutMs: 30000,
        debug: false,
      },
    });

    expect(snapshot.planCache.summary.size).toBe(0);
    expect(snapshot.extensions.enabled).toEqual(['reference-audit']);
    expect(snapshot.metrics.heartbeat?.name).toBe('imagevc_extension_last_event_timestamp');
    expect(snapshot.metrics.extensionLatency?.name).toBe('imagevc_extension_latency_seconds');
    expect(snapshot.telemetry.endpoint).toBe('https://example.com/otel?token=abc');
  });
});
