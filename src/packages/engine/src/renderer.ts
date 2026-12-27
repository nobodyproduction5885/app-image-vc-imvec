import type { Plan } from './plan.js';

export interface TileKey {
  x: number;
  y: number;
  mip: number;
}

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
  warm(plan: Plan, target: RenderTarget): Promise<void>;
  render(plan: Plan, target: RenderTarget, tile: TileKey): Promise<Uint8Array>;
  assemble(plan: Plan, target: RenderTarget): Promise<Uint8Array>;
  purge?(planHash?: string): void;
}
