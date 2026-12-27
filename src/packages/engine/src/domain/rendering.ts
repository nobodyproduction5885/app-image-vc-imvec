import type { Plan } from './plan.js';

/** Coordinates identifying a tile within a render target. */
export interface TileKey {
  x: number;
  y: number;
  mip: number;
}

/** Desired output dimensions and encoding for a render request. */
export interface RenderTarget {
  width: number;
  height: number;
  format: 'png' | 'jpeg' | 'webp' | 'avif';
}

/**
 * A renderer is responsible for producing encoded tiles and final outputs for a plan/target pair.
 * Implementations should be deterministic and side-effect free beyond caching.
 */
export interface Renderer {
  /** Prepare caches or warm any pipelines for a plan/target pair. */
  warm(plan: Plan, target: RenderTarget): Promise<void>;
  /** Render a specific tile for the provided plan/target. */
  render(plan: Plan, target: RenderTarget, tile: TileKey): Promise<Uint8Array>;
  /** Assemble the final image for the provided plan/target. */
  assemble(plan: Plan, target: RenderTarget): Promise<Uint8Array>;
  /** Optional hook to drop cached data for a plan hash (or everything when undefined). */
  purge?(planHash?: string): void;
}
