import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import {
  createReferenceAuditExtension,
  ExtensionHost,
  type ServerExtension,
} from '../src/extensions';
import { createServerMetrics } from '../src/metrics';
import { createServerHeartbeat } from '../src/observability/heartbeat';
import { PlanRegistry } from '../src/planRegistry';

const createRendererStub = () => ({
  warm: vi.fn().mockResolvedValue(undefined),
  render: vi.fn().mockResolvedValue(new Uint8Array([1])),
  assemble: vi.fn().mockResolvedValue(new Uint8Array([1])),
});

const createHeartbeat = (metrics: ReturnType<typeof createServerMetrics>) =>
  createServerHeartbeat({
    config: {
      requestStaleAfterMs: 300_000,
      sweepStaleAfterMs: 300_000,
      extensionStaleAfterMs: 300_000,
      errorDecayMs: 120_000,
      persistenceStaleAfterMs: 300_000,
    },
    metrics: metrics.server,
  });

describe('ExtensionHost', () => {
  it('registers extensions and routes events to hooks', async () => {
    const app = Fastify({ logger: false });
    const metrics = createServerMetrics();
    const planRegistry = new PlanRegistry(createRendererStub() as never);
    const extension: ServerExtension = {
      name: 'test-extension',
      register: vi.fn(),
      onPlanCached: vi.fn(),
      onTileServed: vi.fn(),
      onAssembleServed: vi.fn(),
      reportHealth: vi.fn().mockResolvedValue({ name: 'test-extension', status: 'ok' }),
      shutdown: vi.fn(),
    };

    const host = new ExtensionHost(
      { app, logger: app.log, metrics, planRegistry, heartbeat: createHeartbeat(metrics) },
      [extension, createReferenceAuditExtension()],
    );
    await host.registerAll();

    host.emitPlanCached({
      manifest: {} as never,
      planHash: 'hash-1',
      target: { width: 1, height: 1, format: 'png' },
    });
    host.emitTileServed({
      planHash: 'hash-1',
      tile: { x: 0, y: 0, mip: 0 },
      target: { width: 1, height: 1, format: 'png' },
      durationMs: 12,
    });
    host.emitAssembleServed({
      planHash: 'hash-1',
      target: { width: 1, height: 1, format: 'png' },
      durationMs: 42,
    });

    expect(extension.register).toHaveBeenCalled();
    expect(extension.onPlanCached).toHaveBeenCalled();
    expect(extension.onTileServed).toHaveBeenCalled();
    expect(extension.onAssembleServed).toHaveBeenCalled();

    const health = await host.gatherHealth();
    expect(health.find((report) => report.name === 'test-extension')?.status).toBe('ok');

    const dump = metrics.registry.dump();
    const healthGauge = dump.gauges.find(
      (gauge) => gauge.name === 'imagevc_extension_health_status',
    );
    expect(
      healthGauge?.entries.find((entry) => entry.labels.extension === 'test-extension')?.value,
    ).toBe(1);
    const heartbeatGauge = dump.gauges.find(
      (gauge) => gauge.name === 'imagevc_extension_last_event_timestamp',
    );
    expect(heartbeatGauge?.entries.length).toBeGreaterThan(0);
    const invocationsCounter = dump.counters.find(
      (counter) => counter.name === 'imagevc_extension_invocations_total',
    );
    expect(
      invocationsCounter?.entries.some((entry) => entry.labels.extension === 'test-extension'),
    ).toBe(true);
    const latencyHistogram = dump.histograms.find(
      (hist) => hist.name === 'imagevc_extension_latency_seconds',
    );
    expect(
      latencyHistogram?.entries.some((entry) => entry.labels.extension === 'test-extension'),
    ).toBe(true);

    await host.shutdown();
    expect(extension.shutdown).toHaveBeenCalled();

    await app.close();
  });

  it('records failures and event counts in metrics registry', async () => {
    const app = Fastify({ logger: false });
    const metrics = createServerMetrics();
    const planRegistry = new PlanRegistry(createRendererStub() as never);
    const failingExtension: ServerExtension = {
      name: 'failing',
      onTileServed: vi.fn().mockRejectedValue(new Error('boom')),
    };
    const host = new ExtensionHost(
      { app, logger: app.log, metrics, planRegistry, heartbeat: createHeartbeat(metrics) },
      [failingExtension],
    );
    await host.registerAll();

    host.emitTileServed({
      planHash: 'hash-2',
      tile: { x: 0, y: 0, mip: 0 },
      target: { width: 1, height: 1, format: 'png' },
      durationMs: 5,
    });

    await new Promise((resolve) => setImmediate(resolve));

    const dump = metrics.registry.dump();
    const events = dump.counters.find(
      (counter) => counter.name === 'imagevc_extension_events_total',
    );
    expect(events?.entries.find((entry) => entry.labels.event === 'tile')?.value).toBe(1);
    const failures = dump.counters.find(
      (counter) => counter.name === 'imagevc_extension_failures_total',
    );
    expect(failures?.entries.find((entry) => entry.labels.extension === 'failing')?.value).toBe(1);
    const invocations = dump.counters.find(
      (counter) => counter.name === 'imagevc_extension_invocations_total',
    );
    expect(invocations?.entries.find((entry) => entry.labels.extension === 'failing')?.value).toBe(
      1,
    );
    const latency = dump.histograms.find(
      (hist) => hist.name === 'imagevc_extension_latency_seconds',
    );
    expect(latency?.entries.find((entry) => entry.labels.extension === 'failing')).toBeTruthy();

    await app.close();
  });
});
