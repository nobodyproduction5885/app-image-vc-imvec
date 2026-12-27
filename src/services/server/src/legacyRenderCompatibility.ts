import type { Renderer } from '@imagevc/engine';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { LegacyPlanRenderingConfig } from './config.js';

export const LEGACY_RENDER_DISABLED_ERROR = 'legacy_render_disabled' as const;
export const LEGACY_RENDER_DISABLED_MESSAGE =
  'Legacy manifest/tile rendering is disabled. Use the verified PNG source and revision render API.' as const;

export class LegacyPlanRenderingDisabledError extends Error {
  readonly code = LEGACY_RENDER_DISABLED_ERROR;

  constructor() {
    super(LEGACY_RENDER_DISABLED_MESSAGE);
    this.name = 'LegacyPlanRenderingDisabledError';
  }
}

const rejectLegacyRendering = (): Promise<never> =>
  Promise.reject(new LegacyPlanRenderingDisabledError());

/**
 * Create the safe default renderer used while legacy placeholder compatibility
 * mode is disabled.
 */
export const createDisabledLegacyRenderer = (): Renderer => ({
  warm: rejectLegacyRendering,
  render: rejectLegacyRendering,
  assemble: rejectLegacyRendering,
  purge: () => undefined,
});

export interface ResolveLegacyRendererOptions {
  readonly enabled: boolean;
  readonly injectedRenderer: Renderer | undefined;
  readonly rendererFactory: () => Renderer;
}

/**
 * Resolve the legacy renderer without constructing placeholder machinery while
 * compatibility mode is disabled.
 */
export const resolveLegacyRenderer = ({
  enabled,
  injectedRenderer,
  rendererFactory,
}: ResolveLegacyRendererOptions): Renderer => {
  if (!enabled) return createDisabledLegacyRenderer();
  return injectedRenderer ?? rendererFactory();
};

/**
 * Stop a legacy compatibility route after authorization but before parsing or
 * mutating any rendering state.
 */
export const ensureLegacyPlanRenderingEnabled = (
  config: LegacyPlanRenderingConfig,
  _request: FastifyRequest,
  reply: FastifyReply,
): boolean => {
  if (config.enabled) return true;
  reply.status(410).send({
    error: LEGACY_RENDER_DISABLED_ERROR,
    message: LEGACY_RENDER_DISABLED_MESSAGE,
  });
  return false;
};
