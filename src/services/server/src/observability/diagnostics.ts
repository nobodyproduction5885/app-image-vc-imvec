import type { ExtensionHealthReport } from '../extensions/extensionHost.js';
import type { ExtensionRegistry } from '../extensions/registry.js';
import type { ServerMetrics } from '../metrics.js';
import type { PlanRegistry } from '../planRegistry.js';
import {
  sanitizePlanRegistryPersistenceStatus,
  type PlanRegistryPersistenceStatus,
  type SanitizedPlanRegistryPersistenceStatus,
} from '../planRegistryPersistence.js';
import type { TelemetryConfig } from './telemetry.js';
import { sanitizeTelemetryConfig } from './sanitizeTelemetry.js';

interface MetricsDump {
  counters: Array<{
    name: string;
    entries: Array<{ labels: Record<string, string>; value: number }>;
  }>;
  gauges: Array<{
    name: string;
    entries: Array<{ labels: Record<string, string>; value: number }>;
  }>;
  histograms: Array<{
    name: string;
    buckets: readonly number[];
    entries: Array<{
      labels: Record<string, string>;
      buckets: number[];
      sum: number;
      count: number;
    }>;
  }>;
}

export interface DiagnosticsSnapshot {
  readonly timestamp: string;
  readonly planCache: {
    readonly summary: ReturnType<PlanRegistry['snapshot']>;
    readonly sweepIntervalMs: number;
    readonly persistence: SanitizedPlanRegistryPersistenceStatus | undefined;
  };
  readonly extensions: {
    readonly enabled: readonly string[];
    readonly manifest: ReturnType<ExtensionRegistry['manifest']>;
    readonly health: readonly ExtensionHealthReport[];
  };
  readonly telemetry: {
    readonly enabled: boolean;
    readonly endpoint?: string;
    readonly sampleRatio: number;
    readonly flushIntervalMs: number;
    readonly timeoutMs: number;
    readonly debug: boolean;
  };
  readonly metrics: {
    readonly heartbeat: MetricsDump['gauges'][number] | undefined;
    readonly extensionHealth: MetricsDump['gauges'][number] | undefined;
    readonly extensionLatency: MetricsDump['histograms'][number] | undefined;
    readonly registry: MetricsDump;
  };
}

interface DiagnosticsContext {
  readonly metrics: ServerMetrics;
  readonly planRegistry: PlanRegistry;
  readonly extensionRegistry: ExtensionRegistry;
  readonly telemetry: TelemetryConfig;
  readonly sweepIntervalMs: number;
  readonly extensionHealth: ExtensionHealthReport[];
  readonly persistenceStatus: PlanRegistryPersistenceStatus | undefined;
}

export const createDiagnosticsSnapshot = (context: DiagnosticsContext): DiagnosticsSnapshot => {
  const metricsDump = context.metrics.registry.dump() as unknown as MetricsDump;
  const heartbeat = metricsDump.gauges.find(
    (gauge) => gauge.name === 'imagevc_extension_last_event_timestamp',
  );
  const extensionHealthGauge = metricsDump.gauges.find(
    (gauge) => gauge.name === 'imagevc_extension_health_status',
  );
  const extensionLatencyHistogram = metricsDump.histograms.find(
    (histogram) => histogram.name === 'imagevc_extension_latency_seconds',
  );

  return {
    timestamp: new Date().toISOString(),
    planCache: {
      summary: context.planRegistry.snapshot(),
      sweepIntervalMs: context.sweepIntervalMs,
      persistence:
        context.persistenceStatus === undefined
          ? undefined
          : sanitizePlanRegistryPersistenceStatus(context.persistenceStatus),
    },
    extensions: {
      enabled: context.extensionRegistry.enabledIds(),
      manifest: context.extensionRegistry.manifest(),
      health: context.extensionHealth,
    },
    telemetry: sanitizeTelemetryConfig(context.telemetry),
    metrics: {
      heartbeat,
      extensionHealth: extensionHealthGauge,
      extensionLatency: extensionLatencyHistogram,
      registry: metricsDump,
    },
  };
};
