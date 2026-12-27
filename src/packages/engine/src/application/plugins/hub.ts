import type { RenderTarget, TileKey } from '../../domain/rendering.js';
import type { SanitizedPlan } from '../rendering/index.js';

export type PlanLifecycleState = 'hydrated' | 'refreshed' | 'hit';

export interface PlanWarmPayload {
  readonly plan: SanitizedPlan;
  readonly target: RenderTarget;
  readonly state: PlanLifecycleState;
}

export interface TileRenderPayload extends PlanWarmPayload {
  readonly tile: TileKey;
  readonly cacheHit: boolean;
  readonly bytes: Uint8Array;
}

export interface AssemblePayload extends PlanWarmPayload {
  readonly bytes: Uint8Array;
}

export interface PlanPurgePayload {
  readonly planHash?: string;
  readonly purged: number;
}

export type RendererPluginHook = keyof RendererPlugin;

export interface RendererPlugin {
  readonly name: string;

  onWarm?(payload: PlanWarmPayload): void | Promise<void>;

  onTileRendered?(payload: TileRenderPayload): void | Promise<void>;

  onAssemble?(payload: AssemblePayload): void | Promise<void>;

  onPlanPurge?(payload: PlanPurgePayload): void | Promise<void>;
}

export interface RendererPluginErrorContext {
  readonly plugin: string;
  readonly hook: RendererPluginHook;
  readonly error: unknown;
}

export type RendererPluginErrorHandler = (context: RendererPluginErrorContext) => void;

export const noopHandler: RendererPluginErrorHandler = ({ error }) => {
  throw error instanceof Error ? error : new Error(String(error));
};

export class RendererPluginHub {
  private readonly plugins: readonly RendererPlugin[];
  private readonly onError: RendererPluginErrorHandler;
  private readonly hasPlugins: boolean;

  constructor(plugins: readonly RendererPlugin[] = [], onError?: RendererPluginErrorHandler) {
    this.plugins = [...plugins];
    this.onError = onError ?? noopHandler;
    this.hasPlugins = this.plugins.length > 0;
  }

  async warm(payload: PlanWarmPayload): Promise<void> {
    await this.invoke('onWarm', payload);
  }

  async tileRendered(payload: TileRenderPayload): Promise<void> {
    await this.invoke('onTileRendered', payload);
  }

  async assembled(payload: AssemblePayload): Promise<void> {
    await this.invoke('onAssemble', payload);
  }

  async purged(payload: PlanPurgePayload): Promise<void> {
    await this.invoke('onPlanPurge', payload);
  }

  private async invoke<TPayload>(hook: RendererPluginHook, payload: TPayload): Promise<void> {
    if (!this.hasPlugins) return;

    // # agent-safe-task: adjust sequencing or error handling if new async semantics are required.
    for (const plugin of this.plugins) {
      const handler = plugin[hook];
      if (!handler || typeof handler !== 'function') continue;
      try {
        await handler.call(plugin, payload as never);
      } catch (error) {
        this.onError({ plugin: plugin.name, hook, error });
      }
    }
  }
}
