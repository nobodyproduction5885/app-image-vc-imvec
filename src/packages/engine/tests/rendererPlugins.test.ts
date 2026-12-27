import { describe, expect, it, vi } from 'vitest';

import {
  createTileRenderer,
  type Plan,
  type RenderTarget,
  type TileKey,
  type RendererPlugin,
} from '../src';

const plan: Plan = {
  hash: `sha256:${'1'.repeat(64)}`,
  base: { blob: `sha256:${'2'.repeat(64)}`, colorSpace: 'srgb', dimensions: [32, 32] },
  layers: [
    { id: 'bg', type: 'raster', source: '@base' },
    { id: 'fx', type: 'adjustment', op: 'adjust.curves', source: '@bg' },
  ],
};

const target: RenderTarget = { width: 16, height: 16, format: 'png' };
const tile: TileKey = { x: 0, y: 0, mip: 0 };

describe('renderer plug-ins', () => {
  it('dispatches lifecycle events to registered plug-ins', async () => {
    const events: string[] = [];
    const plugin: RendererPlugin = {
      name: 'collector',
      async onWarm(payload) {
        events.push(`warm:${payload.state}`);
      },
      async onTileRendered(payload) {
        events.push(`tile:${payload.cacheHit ? 'hit' : 'miss'}:${payload.state}`);
      },
      async onAssemble(payload) {
        events.push(`assemble:${payload.bytes.byteLength}`);
      },
      async onPlanPurge(payload) {
        events.push(`purge:${payload.planHash ?? '*'}:${payload.purged}`);
      },
    };

    const renderer = createTileRenderer({ plugins: [plugin] });
    await renderer.warm(plan, target);
    await renderer.render(plan, target, tile);
    await renderer.render(plan, target, tile);
    await renderer.assemble(plan, target);
    renderer.purge(plan.hash);

    expect(events).toEqual([
      'warm:hydrated',
      'tile:miss:hit',
      'tile:hit:hit',
      expect.stringContaining('assemble:'),
      `purge:${plan.hash}:1`,
    ]);
  });

  it('delegates plug-in errors to the configured handler', async () => {
    const onError = vi.fn();
    const plugin: RendererPlugin = {
      name: 'broken',
      async onWarm() {
        throw new Error('boom');
      },
    };

    const renderer = createTileRenderer({ plugins: [plugin], pluginErrorHandler: onError });
    await renderer.warm(plan, target);

    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        plugin: 'broken',
        hook: 'onWarm',
      }),
    );
  });

  it('continues invoking subsequent plug-ins after a failure', async () => {
    const onError = vi.fn();
    const calls: string[] = [];
    const failing: RendererPlugin = {
      name: 'boom',
      async onWarm() {
        calls.push('boom');
        throw new Error('kaput');
      },
    };
    const succeeding: RendererPlugin = {
      name: 'ok',
      async onWarm() {
        calls.push('ok');
      },
    };

    const renderer = createTileRenderer({
      plugins: [failing, succeeding],
      pluginErrorHandler: onError,
    });
    await renderer.warm(plan, target);

    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        plugin: 'boom',
        hook: 'onWarm',
      }),
    );
    expect(calls).toEqual(['boom', 'ok']);
  });
});
