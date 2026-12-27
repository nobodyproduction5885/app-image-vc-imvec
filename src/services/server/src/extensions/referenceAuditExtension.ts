import type { CounterMetric, GaugeMetric } from '../metrics.js';
import type {
  AssembleServedEvent,
  PlanCachedEvent,
  ServerExtension,
  TileServedEvent,
} from './extensionHost.js';

const EXTENSION_NAME = 'reference-audit';

export const createReferenceAuditExtension = (): ServerExtension => {
  let planCounter: CounterMetric | undefined;
  let tileCounter: CounterMetric | undefined;
  let assembleCounter: CounterMetric | undefined;
  let activePlansGauge: GaugeMetric | undefined;
  let lastPlanAt = 0;
  let lastTileAt = 0;
  let lastAssembleAt = 0;

  return {
    name: EXTENSION_NAME,
    register: (context) => {
      planCounter = context.metrics.registry.createCounter(
        'imagevc_extension_plans_cached_total',
        'Plans cached while the reference audit extension is active',
        ['format'],
      );
      tileCounter = context.metrics.registry.createCounter(
        'imagevc_extension_tiles_served_total',
        'Tiles streamed while the reference audit extension is active',
        ['format'],
      );
      assembleCounter = context.metrics.registry.createCounter(
        'imagevc_extension_assemble_served_total',
        'Assembled renders served while the reference audit extension is active',
        ['format'],
      );
      activePlansGauge = context.metrics.registry.createGauge(
        'imagevc_extension_plan_cache_active',
        'Current number of warmed plans recorded by the reference audit extension',
      );
      context.logger.info({ extension: EXTENSION_NAME }, 'reference audit extension ready');
      activePlansGauge.set(undefined, context.planRegistry.size);
    },
    onPlanCached: (context, event: PlanCachedEvent) => {
      planCounter?.inc({ format: event.target.format });
      lastPlanAt = Date.now();
      activePlansGauge?.set(undefined, context.planRegistry.size);
    },
    onTileServed: (_context, event: TileServedEvent) => {
      tileCounter?.inc({ format: event.target.format });
      lastTileAt = Date.now();
    },
    onAssembleServed: (_context, event: AssembleServedEvent) => {
      assembleCounter?.inc({ format: event.target.format });
      lastAssembleAt = Date.now();
    },
    reportHealth: () => {
      const now = Date.now();
      let status: 'ok' | 'degraded' = 'ok';
      if (lastPlanAt && now - lastPlanAt > 30 * 60 * 1000) {
        status = 'degraded';
      }
      const detail = {
        lastPlanCachedAt: lastPlanAt ? new Date(lastPlanAt).toISOString() : undefined,
        lastTileServedAt: lastTileAt ? new Date(lastTileAt).toISOString() : undefined,
        lastAssembleServedAt: lastAssembleAt ? new Date(lastAssembleAt).toISOString() : undefined,
      };
      return {
        name: EXTENSION_NAME,
        status,
        detail: JSON.stringify(detail),
      };
    },
  };
};
