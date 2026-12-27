import type { RenderTarget } from '../../domain/rendering.js';
import type { SanitizedPlan } from '../rendering/index.js';
import {
  type RendererPlugin,
  type PlanLifecycleState,
  type PlanWarmPayload,
  type TileRenderPayload,
  type AssemblePayload,
  type PlanPurgePayload,
} from './hub.js';

export interface LoggerLike {
  debug(message: string, context?: Record<string, unknown>): void;
  warn?(message: string, context?: Record<string, unknown>): void;
}

export interface RendererLoggingPluginOptions {
  readonly logger: LoggerLike;
  readonly redactPlan?: (plan: SanitizedPlan) => Record<string, unknown>;
  readonly redactTarget?: (target: RenderTarget) => Record<string, unknown>;
}

const defaultPlanRedactor = (plan: SanitizedPlan) => ({
  hash: plan.hash,
  layerCount: plan.layerCount,
  baseDimensions: plan.baseDimensions,
});

const defaultTargetRedactor = (target: RenderTarget) => ({
  width: target.width,
  height: target.height,
  format: target.format,
});

export const createRendererLoggingPlugin = ({
  logger,
  redactPlan = defaultPlanRedactor,
  redactTarget = defaultTargetRedactor,
}: RendererLoggingPluginOptions): RendererPlugin => ({
  name: 'renderer-logging',
  async onWarm(payload: PlanWarmPayload) {
    logger.debug('renderer plan lifecycle', {
      event: 'warm',
      state: payload.state satisfies PlanLifecycleState,
      plan: redactPlan(payload.plan),
      target: redactTarget(payload.target),
    });
  },
  async onTileRendered(payload: TileRenderPayload) {
    logger.debug('renderer tile resolved', {
      event: 'tile',
      cacheHit: payload.cacheHit,
      tile: payload.tile,
      state: payload.state satisfies PlanLifecycleState,
      plan: redactPlan(payload.plan),
      target: redactTarget(payload.target),
      size: payload.bytes.byteLength,
    });
  },
  async onAssemble(payload: AssemblePayload) {
    logger.debug('renderer assemble completed', {
      event: 'assemble',
      bytes: payload.bytes.byteLength,
      state: payload.state satisfies PlanLifecycleState,
      plan: redactPlan(payload.plan),
      target: redactTarget(payload.target),
    });
  },
  async onPlanPurge(payload: PlanPurgePayload) {
    logger.debug('renderer plans purged', {
      event: 'purge',
      planHash: payload.planHash ?? '*',
      purged: payload.purged,
    });
  },
});
