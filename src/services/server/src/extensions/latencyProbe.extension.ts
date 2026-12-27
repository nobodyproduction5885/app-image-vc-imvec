import type { HistogramMetric } from '../metrics.js';
import type {
  AssembleServedEvent,
  ExtensionHealthReport,
  PlanCachedEvent,
  ServerExtension,
  TileServedEvent,
} from './extensionHost.js';

const EXTENSION_NAME = 'latency-probe';

/**
 * LatencyProbeExtension records latency histograms for tiles and assemblies and
 * emits health reports if no events arrive within a configurable window.
 */
export interface LatencyProbeOptions {
  /**
   * How long (in milliseconds) to tolerate silence before reporting degraded health.
   * Defaults to 15 minutes.
   */
  readonly staleThresholdMs?: number;
}

export const createLatencyProbeExtension = (options: LatencyProbeOptions = {}): ServerExtension => {
  const staleThresholdMs = options.staleThresholdMs ?? 15 * 60 * 1000;

  let tileLatency: HistogramMetric | undefined;
  let assembleLatency: HistogramMetric | undefined;
  let lastPlanAt = 0;
  let lastTileAt = 0;
  let lastAssembleAt = 0;

  const latencyBuckets = [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5];

  const report = (): ExtensionHealthReport => {
    const now = Date.now();
    const lastEvent = Math.max(lastPlanAt, lastTileAt, lastAssembleAt);
    const stale = lastEvent > 0 && now - lastEvent > staleThresholdMs;
    return {
      name: EXTENSION_NAME,
      status: stale ? 'degraded' : 'ok',
      detail: JSON.stringify({
        lastPlanAt: lastPlanAt ? new Date(lastPlanAt).toISOString() : undefined,
        lastTileAt: lastTileAt ? new Date(lastTileAt).toISOString() : undefined,
        lastAssembleAt: lastAssembleAt ? new Date(lastAssembleAt).toISOString() : undefined,
        staleThresholdMs,
      }),
    };
  };

  return {
    name: EXTENSION_NAME,
    register: (context) => {
      tileLatency = context.metrics.registry.createHistogram(
        'imagevc_extension_tile_latency_seconds',
        'Tile render latency recorded by the latency probe extension',
        latencyBuckets,
        ['format'],
      );
      assembleLatency = context.metrics.registry.createHistogram(
        'imagevc_extension_assemble_latency_seconds',
        'Assemble latency recorded by the latency probe extension',
        latencyBuckets,
        ['format'],
      );
      context.logger.info(
        { extension: EXTENSION_NAME, staleThresholdMs },
        'latency probe extension ready',
      );
    },
    onPlanCached: (_context, event: PlanCachedEvent) => {
      lastPlanAt = Date.now();
    },
    onTileServed: (_context, event: TileServedEvent) => {
      tileLatency?.observe({ format: event.target.format }, event.durationMs / 1000);
      lastTileAt = Date.now();
    },
    onAssembleServed: (_context, event: AssembleServedEvent) => {
      assembleLatency?.observe({ format: event.target.format }, event.durationMs / 1000);
      lastAssembleAt = Date.now();
    },
    reportHealth: () => report(),
  };
};
