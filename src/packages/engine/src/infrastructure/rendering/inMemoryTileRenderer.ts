import type { Plan } from '../../domain/plan.js';
import type { RenderTarget, TileKey, Renderer } from '../../domain/rendering.js';
import { sanitizePlan, type SanitizedPlan } from '../../application/rendering/index.js';
import {
  RendererPluginHub,
  type PlanLifecycleState,
  type RendererPlugin,
  type RendererPluginErrorHandler,
} from '../../application/plugins/index.js';
import { LruCache } from './cache.js';
import { encodePng, type EncodePngOptions } from './png.js';

type PlanCacheKey = string; // plan.hash + target signature
type TileCacheKey = string; // mip/x/y

type TileCache = Pick<LruCache<TileCacheKey, Uint8Array>, 'get' | 'set' | 'delete'>;

type PngEncoder = (encodeOptions: EncodePngOptions) => Uint8Array;

const tileKey = (t: TileKey): TileCacheKey => `${t.mip}:${t.x}:${t.y}`;
const targetKey = (t: RenderTarget): string => `${t.width}x${t.height}/${t.format}`;
const DEFAULT_TILE_SIZE = 128;
const SUPPORTED_TARGET_FORMATS = new Set<RenderTarget['format']>(['png', 'jpeg', 'webp', 'avif']);

const exceedsSafeInteger = (value: number) => Math.abs(value) > Number.MAX_SAFE_INTEGER;

const defaultPluginErrorHandler: RendererPluginErrorHandler = ({ error }) => {
  throw error instanceof Error ? error : new Error(String(error));
};

const assertPositiveInteger = (value: number, label: string) => {
  if (!Number.isInteger(value) || value <= 0 || exceedsSafeInteger(value)) {
    throw new Error(`${label} must be a positive integer`);
  }
};

const assertNonNegativeInteger = (value: number, label: string) => {
  if (!Number.isInteger(value) || value < 0 || exceedsSafeInteger(value)) {
    throw new Error(`${label} must be a non-negative integer`);
  }
};

const paintTile = (
  plan: SanitizedPlan,
  target: RenderTarget,
  tile: TileKey,
  tileWidth: number,
  tileHeight: number,
  encoder: PngEncoder,
) => {
  const data = new Uint8Array(tileWidth * tileHeight * 4);
  const { r, g, b } = plan.color;
  const layerInfluence = plan.layerInfluence;
  const baseInfluence = (plan.baseDimensions[0] ^ plan.baseDimensions[1]) & 0xff;

  for (let y = 0; y < tileHeight; y++) {
    for (let x = 0; x < tileWidth; x++) {
      const idx = (tileWidth * y + x) << 2;
      const stride =
        (tile.x * tileWidth + x + (tile.y * tileHeight + y) + tile.mip * 17 + baseInfluence) & 0xff;
      data[idx] = (r + stride) & 0xff;
      data[idx + 1] = (g + layerInfluence + stride) & 0xff;
      data[idx + 2] = (b + layerInfluence * 2 + baseInfluence) & 0xff;
      data[idx + 3] = 0xff;
    }
  }

  const metadata = `plan:${plan.hash};target:${targetKey(target)};tile:${tileKey(tile)}`;
  return encoder({
    width: tileWidth,
    height: tileHeight,
    data,
    textMetadata: metadata,
  });
};

const paintAssembled = (plan: SanitizedPlan, target: RenderTarget, encoder: PngEncoder) => {
  const width = Math.max(target.width, 1);
  const height = Math.max(target.height, 1);
  const data = new Uint8Array(width * height * 4);
  const { r, g, b } = plan.color;
  const layers = plan.layerCount || 1;
  const baseInfluence = (plan.baseDimensions[0] ^ plan.baseDimensions[1]) & 0xff;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      const gradient = (x + y + baseInfluence) % 255;
      data[idx] = (r + gradient) & 0xff;
      data[idx + 1] = (g + gradient + layers) & 0xff;
      data[idx + 2] = (b + (gradient >> 1) + layers * 3 + baseInfluence) & 0xff;
      data[idx + 3] = 0xff;
    }
  }

  const description = `plan:${plan.hash};target:${targetKey(target)}`;
  return encoder({
    width,
    height,
    data,
    textMetadata: description,
  });
};

export interface TileRendererOptions {
  /** Maximum number of tiles retained per plan/target pair (default 256). */
  maxTilesPerPlan?: number;
  /** Tile width/height in pixels (default 128). */
  tileSize?: number;
  /** Renderer plug-ins executed during lifecycle events. */
  plugins?: readonly RendererPlugin[];
  /** Optional callback invoked when a plug-in throws. */
  pluginErrorHandler?: RendererPluginErrorHandler;
}

export interface TileRendererDependencies {
  createTileCache(capacity: number): TileCache;
  encodePng: PngEncoder;
}

interface DimensionMetrics {
  /** Total dimension of the render target (width or height). */
  span: number;
  /** Configured tile size (square). */
  tileSize: number;
  /** Number of tiles along the axis (at least one). */
  tileCount: number;
  /** Size of the final tile along the axis (may equal tileSize). */
  lastTileSize: number;
}

interface TileMetrics {
  horizontal: DimensionMetrics;
  vertical: DimensionMetrics;
}

interface PlanEntry {
  target: RenderTarget;
  targetSignature: string;
  tiles: TileCache;
  metrics: TileMetrics;
  plan: SanitizedPlan;
  planSignature: string;
}

const defaultDependencies: TileRendererDependencies = {
  createTileCache: (capacity: number) => new LruCache<TileCacheKey, Uint8Array>(capacity),
  encodePng,
};

const resolveDependencies = (
  overrides: Partial<TileRendererDependencies> = {},
): TileRendererDependencies => ({
  createTileCache: overrides.createTileCache ?? defaultDependencies.createTileCache,
  encodePng: overrides.encodePng ?? defaultDependencies.encodePng,
});

/**
 * In-memory tile renderer stub.
 *
 * Design notes:
 * - Intended to be backed by Sharp (decode/encode) + WASM ops (pixel math).
 * - This stub focuses on cache shape and API; it returns deterministic placeholder bytes.
 * - No I/O. Pure/deterministic relative to inputs.
 * - Sanitizes plan metadata and render targets, invalidating cached tiles if upstream inputs change.
 */
export class InMemoryTileRenderer implements Renderer {
  private readonly options: Required<TileRendererOptions>;
  private readonly dependencies: TileRendererDependencies;
  private readonly plans: Map<PlanCacheKey, PlanEntry> = new Map();
  private readonly plugins: RendererPluginHub;

  constructor(options: TileRendererOptions = {}, dependencies?: Partial<TileRendererDependencies>) {
    const tileSize = options.tileSize ?? DEFAULT_TILE_SIZE;
    const maxTilesPerPlan = options.maxTilesPerPlan ?? 256;

    assertPositiveInteger(tileSize, 'tileSize');
    assertPositiveInteger(maxTilesPerPlan, 'maxTilesPerPlan');

    this.options = {
      tileSize,
      maxTilesPerPlan,
      plugins: options.plugins ?? [],
      pluginErrorHandler: options.pluginErrorHandler ?? defaultPluginErrorHandler,
    };
    this.dependencies = resolveDependencies(dependencies);
    this.plugins = new RendererPluginHub(this.options.plugins, options.pluginErrorHandler);
  }

  async warm(plan: Plan, target: RenderTarget): Promise<void> {
    const ensured = this.ensurePlan(plan, target);
    await this.plugins.warm({
      plan: ensured.plan.plan,
      target: ensured.plan.target,
      state: ensured.state,
    });
  }

  async render(plan: Plan, target: RenderTarget, tile: TileKey): Promise<Uint8Array> {
    const ensured = this.ensurePlan(plan, target);
    const entry = ensured.plan;
    if (ensured.state !== 'hit') {
      await this.plugins.warm({ plan: entry.plan, target: entry.target, state: ensured.state });
    }
    const tkey = tileKey(tile);
    const existing = entry.tiles.get(tkey);
    if (existing) {
      const cached = new Uint8Array(existing);
      await this.plugins.tileRendered({
        plan: entry.plan,
        target: entry.target,
        state: ensured.state === 'hit' ? 'hit' : 'refreshed',
        tile,
        cacheHit: true,
        bytes: cached,
      });
      return cached;
    }

    const { width, height } = this.resolveTileDimensions(tile, entry.metrics);
    const bytes = paintTile(
      entry.plan,
      entry.target,
      tile,
      width,
      height,
      this.dependencies.encodePng,
    );
    entry.tiles.set(tkey, bytes);
    const result = new Uint8Array(bytes);
    await this.plugins.tileRendered({
      plan: entry.plan,
      target: entry.target,
      state: ensured.state,
      tile,
      cacheHit: false,
      bytes: result,
    });
    return result;
  }

  async assemble(plan: Plan, target: RenderTarget): Promise<Uint8Array> {
    const ensured = this.ensurePlan(plan, target);
    const entry = ensured.plan;
    if (ensured.state !== 'hit') {
      await this.plugins.warm({ plan: entry.plan, target: entry.target, state: ensured.state });
    }
    const image = paintAssembled(entry.plan, entry.target, this.dependencies.encodePng);
    const bytes = new Uint8Array(image);
    await this.plugins.assembled({
      plan: entry.plan,
      target: entry.target,
      state: ensured.state,
      bytes,
    });
    return bytes;
  }

  purge(planHash?: string): void {
    let purged = 0;
    if (!planHash) {
      purged = this.plans.size;
      this.plans.clear();
      void this.plugins.purged({ purged });
      return;
    }
    for (const key of this.plans.keys()) {
      if (key.startsWith(`${planHash}|`)) {
        this.plans.delete(key);
        purged += 1;
      }
    }
    if (purged > 0) {
      void this.plugins.purged({ planHash, purged });
    }
  }

  private ensurePlan(
    plan: Plan,
    target: RenderTarget,
  ): { plan: PlanEntry; state: PlanLifecycleState } {
    const sanitizedPlan = sanitizePlan(plan);
    const normalizedTarget = this.normalizeTarget(target);
    const key = this.planKey(sanitizedPlan, normalizedTarget);
    const planSignature = this.planSignature(sanitizedPlan);
    const targetSignature = this.targetSignature(normalizedTarget);

    let entry = this.plans.get(key);
    let state: PlanLifecycleState = 'hit';
    if (!entry) {
      entry = this.createPlanEntry(sanitizedPlan, normalizedTarget, planSignature, targetSignature);
      this.plans.set(key, entry);
      state = 'hydrated';
    } else if (entry.planSignature !== planSignature || entry.targetSignature !== targetSignature) {
      entry = this.createPlanEntry(sanitizedPlan, normalizedTarget, planSignature, targetSignature);
      this.plans.set(key, entry);
      state = 'refreshed';
    }

    return { plan: entry, state };
  }

  private planKey(plan: SanitizedPlan, target: RenderTarget): PlanCacheKey {
    return `${plan.hash}|${targetKey(target)}`;
  }

  private planSignature(plan: SanitizedPlan): string {
    return `${plan.hash}|${plan.layerCount}|${plan.baseDimensions.join('x')}|${plan.layerFingerprint}`;
  }

  private targetSignature(target: RenderTarget): string {
    return targetKey(target);
  }

  private createPlanEntry(
    plan: SanitizedPlan,
    target: RenderTarget,
    planSignature: string,
    targetSignature: string,
  ): PlanEntry {
    return {
      target,
      targetSignature,
      tiles: this.dependencies.createTileCache(this.options.maxTilesPerPlan),
      metrics: this.computeTileMetrics(target),
      plan,
      planSignature,
    };
  }

  private normalizeTarget(target: RenderTarget): RenderTarget {
    const width = Number(target.width);
    const height = Number(target.height);
    assertPositiveInteger(width, 'target width');
    assertPositiveInteger(height, 'target height');

    if (!SUPPORTED_TARGET_FORMATS.has(target.format)) {
      throw new Error('target format must be one of png, jpeg, webp, or avif');
    }

    return {
      width,
      height,
      format: target.format,
    };
  }

  private computeTileMetrics(target: RenderTarget): TileMetrics {
    const tileSize = this.options.tileSize;
    const horizontal = this.computeDimension(target.width, tileSize);
    const vertical = this.computeDimension(target.height, tileSize);
    return { horizontal, vertical };
  }

  private computeDimension(span: number, tileSize: number): DimensionMetrics {
    const tiles = Math.max(Math.ceil(span / tileSize), 1);
    const lastTileSize = tiles === 1 ? span : span - tileSize * (tiles - 1);
    return {
      span,
      tileSize,
      tileCount: tiles,
      lastTileSize,
    };
  }

  private resolveTileDimensions(tile: TileKey, metrics: TileMetrics) {
    assertNonNegativeInteger(tile.x, 'tile.x');
    assertNonNegativeInteger(tile.y, 'tile.y');
    assertNonNegativeInteger(tile.mip, 'tile.mip');

    const horizontal = metrics.horizontal;
    const vertical = metrics.vertical;

    if (tile.x >= horizontal.tileCount || tile.y >= vertical.tileCount) {
      throw new Error('tile coordinates are outside target bounds');
    }

    const width =
      tile.x === horizontal.tileCount - 1 ? horizontal.lastTileSize : horizontal.tileSize;
    const height = tile.y === vertical.tileCount - 1 ? vertical.lastTileSize : vertical.tileSize;

    return { width, height };
  }
}

export const createTileRenderer = (
  options?: TileRendererOptions,
  dependencies?: Partial<TileRendererDependencies>,
) => new InMemoryTileRenderer(options, dependencies);
