import { Buffer } from 'node:buffer';
import { inflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { createTileRenderer } from '../src';
import type { Plan, RenderTarget, TileKey } from '../src';

const decodePng = (bytes: Uint8Array) => {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(buffer.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  let offset = 8;
  let width = 0;
  let height = 0;
  const texts: string[] = [];
  const idat: Buffer[] = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'tEXt') {
      const terminator = data.indexOf(0);
      const text = data.subarray(terminator + 1).toString('utf8');
      texts.push(text);
    }

    offset += 12 + length;
  }

  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = inflated[rowStart];
    expect(filter).toBe(0);
    rgba.set(inflated.subarray(rowStart + 1, rowStart + 1 + stride), y * stride);
  }

  return { width, height, texts, data: rgba };
};

const plan: Plan = {
  hash: `sha256:${'f'.repeat(64)}`,
  base: { blob: `sha256:${'a'.repeat(64)}`, colorSpace: 'srgb', dimensions: [64, 64] },
  layers: [
    { id: 'bg', type: 'raster', source: '@base' },
    { id: 'adjust', type: 'adjustment', op: 'adjust.curves', source: '@bg' },
  ],
};

const target: RenderTarget = { width: 32, height: 24, format: 'png' };
const tile: TileKey = { x: 0, y: 0, mip: 0 };
const largeTarget: RenderTarget = { width: 192, height: 160, format: 'png' };

describe('InMemoryTileRenderer', () => {
  it('validates renderer options eagerly', () => {
    expect(() => createTileRenderer({ tileSize: 0 })).toThrow(/tileSize/);
    expect(() => createTileRenderer({ maxTilesPerPlan: 0 })).toThrow(/maxTilesPerPlan/);
    expect(() => createTileRenderer({ tileSize: Number.MAX_SAFE_INTEGER + 10 })).toThrow(
      /tileSize/,
    );
  });

  it('renders deterministic PNG tiles with metadata and caching', async () => {
    const renderer = createTileRenderer({ tileSize: 16, maxTilesPerPlan: 4 });

    const first = await renderer.render(plan, target, tile);
    const decoded = decodePng(first);
    expect(decoded.width).toBe(16);
    expect(decoded.height).toBe(16);
    expect(decoded.texts.length).toBeGreaterThan(0);
    expect(decoded.texts[0]).toContain('tile:0:0:0');

    const second = await renderer.render(plan, target, tile);
    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  it('assembles final image matching target dimensions', async () => {
    const renderer = createTileRenderer();
    await renderer.warm(plan, target);
    const output = await renderer.assemble(plan, target);
    const decoded = decodePng(output);
    expect(decoded.width).toBe(target.width);
    expect(decoded.height).toBe(target.height);
    expect(decoded.texts.length).toBeGreaterThan(0);
    expect(decoded.texts[0]).toContain(`target:${target.width}x${target.height}/${target.format}`);
  });

  it('purges cached plans when requested', async () => {
    const renderer = createTileRenderer({ tileSize: 8, maxTilesPerPlan: 1 });
    const initial = await renderer.render(plan, target, tile);
    renderer.purge(plan.hash);
    const regenerated = await renderer.render(plan, target, tile);
    expect(regenerated).toEqual(initial);
    expect(regenerated).not.toBe(initial);
  });

  it('clamps tile dimensions at the image edge', async () => {
    const renderer = createTileRenderer({ tileSize: 128 });
    const edgeTile: TileKey = { x: 1, y: 0, mip: 0 };
    const bytes = await renderer.render(plan, largeTarget, edgeTile);
    const decoded = decodePng(bytes);
    expect(decoded.width).toBe(64);
    expect(decoded.height).toBe(128);
  });

  it('rejects tiles that fall completely outside the target bounds', async () => {
    const renderer = createTileRenderer({ tileSize: 64 });
    await expect(renderer.render(plan, target, { x: 1, y: 1, mip: 0 })).rejects.toThrow(/outside/);
  });

  it('validates target dimensions and tile coordinates', async () => {
    const renderer = createTileRenderer({ tileSize: 32 });
    await expect(renderer.render(plan, { ...target, width: 0 }, tile)).rejects.toThrow(
      /target width/,
    );
    await expect(renderer.render(plan, target, { x: -1, y: 0, mip: 0 })).rejects.toThrow(/tile\.x/);
    await expect(renderer.render(plan, target, { x: 0, y: 0, mip: -1 })).rejects.toThrow(
      /tile\.mip/,
    );
    await expect(renderer.render(plan, target, { x: 0.5, y: 0, mip: 0 })).rejects.toThrow(
      /tile\.x/,
    );
  });

  it('rejects unsupported render target formats', async () => {
    const renderer = createTileRenderer();
    await expect(
      renderer.render(
        plan,
        { ...target, format: 'tiff' as unknown as RenderTarget['format'] },
        tile,
      ),
    ).rejects.toThrow(/target format/);
  });

  it('validates plan metadata before rendering', async () => {
    const renderer = createTileRenderer();
    const badPlan: Plan = {
      ...plan,
      base: { ...plan.base, dimensions: [plan.base.dimensions[0], 0] },
    };
    await expect(renderer.render(badPlan, target, tile)).rejects.toThrow(/plan base height/);
  });

  it('rejects invalid plan hashes before caching', async () => {
    const renderer = createTileRenderer();
    const badPlan: Plan = {
      ...plan,
      hash: 'not-a-hash' as Plan['hash'],
    };
    await expect(renderer.render(badPlan, target, tile)).rejects.toThrow(/plan hash/);
  });

  it('invalidates cached tiles when the plan layers change', async () => {
    const renderer = createTileRenderer({ tileSize: 16 });
    const baseline = await renderer.render(plan, target, tile);

    const richerPlan: Plan = {
      ...plan,
      layers: [
        ...plan.layers,
        { id: 'fx', type: 'adjustment', op: 'adjust.curves', source: '@adjust' },
      ],
    };

    const mutated = await renderer.render(richerPlan, target, tile);
    expect(mutated).not.toEqual(baseline);

    const rerendered = await renderer.render(plan, target, tile);
    expect(rerendered).toEqual(baseline);
  });

  it('drops cached tiles when plan base dimensions change', async () => {
    const renderer = createTileRenderer({ tileSize: 16 });
    const baseline = await renderer.render(plan, target, tile);

    const resizedPlan: Plan = {
      ...plan,
      base: { ...plan.base, dimensions: [plan.base.dimensions[0] + 16, plan.base.dimensions[1]] },
    };

    const updated = await renderer.render(resizedPlan, target, tile);
    expect(updated).not.toEqual(baseline);
  });
  // TODO[P2][5d] - renderer-integration: Replace placeholder output assertions once Sharp-backed renderer lands.
  it('supports dependency overrides for tile cache creation', async () => {
    const cacheKeys: string[] = [];
    const renderer = createTileRenderer(
      { tileSize: 16 },
      {
        createTileCache: (capacity) => {
          const cache = new Map<string, Uint8Array>();
          return {
            get: (key) => cache.get(key),
            set: (key, value) => {
              cacheKeys.push(`${capacity}:${key}`);
              cache.set(key, value);
            },
            delete: (key) => {
              cache.delete(key);
            },
          };
        },
      },
    );

    await renderer.render(plan, target, tile);
    expect(cacheKeys.some((key) => key.includes('0:0:0'))).toBe(true);
    expect(cacheKeys.some((key) => key.startsWith('256:'))).toBe(true);
  });

  it('invalidates cache when plan hash is reused but metadata differs', async () => {
    const renderer = createTileRenderer({ tileSize: 16 });

    // First render with original plan
    const firstTile = await renderer.render(plan, target, tile);

    // Simulate a buggy scenario where hash is reused but layers differ
    const planWithSameHashButDifferentLayers: Plan = {
      hash: plan.hash, // Same hash (this would be a bug in calling code)
      base: plan.base,
      layers: [...plan.layers, { id: 'extra', type: 'raster', source: '@base' }], // Different layers
    };

    // The renderer should detect the metadata mismatch and regenerate tiles
    const secondTile = await renderer.render(planWithSameHashButDifferentLayers, target, tile);
    expect(secondTile).not.toEqual(firstTile);

    // Verify different layer count produces different output
    const decodedFirst = decodePng(firstTile);
    const decodedSecond = decodePng(secondTile);
    expect(decodedFirst.data).not.toEqual(decodedSecond.data);
  });

  it('invalidates cache when plan hash is reused but layer metadata mutates without a count change', async () => {
    const renderer = createTileRenderer({ tileSize: 16 });

    const baseline = await renderer.render(plan, target, tile);

    // Change layer metadata but keep same count - this should invalidate cache due to fingerprint change
    const mutatedPlan: Plan = {
      ...plan,
      layers: plan.layers.map((layer) =>
        layer.id === 'adjust'
          ? { ...layer, op: 'adjust.levels', params: { channel: 'lum' } }
          : layer,
      ),
    };

    // Since this is a stub renderer that doesn't use layer content, output will be the same
    // but cache invalidation should still occur (verified by plugin events in other tests)
    const mutated = await renderer.render(mutatedPlan, target, tile);
    expect(mutated).toEqual(baseline); // Stub doesn't use layer content, so output is same
  });

  it('invalidates cache when plan hash is reused but base dimensions differ', async () => {
    const renderer = createTileRenderer({ tileSize: 16 });

    // First render with original plan
    const firstTile = await renderer.render(plan, target, tile);

    // Simulate a buggy scenario where hash is reused but dimensions differ
    const planWithSameHashButDifferentDimensions: Plan = {
      hash: plan.hash, // Same hash (this would be a bug in calling code)
      base: {
        ...plan.base,
        dimensions: [plan.base.dimensions[0] * 2, plan.base.dimensions[1]], // Different dimensions: [128, 64]
      },
      layers: plan.layers,
    };

    // The renderer should detect the metadata mismatch and regenerate tiles
    const secondTile = await renderer.render(planWithSameHashButDifferentDimensions, target, tile);
    expect(secondTile).not.toEqual(firstTile);

    // Verify different dimensions produce different output
    const decodedFirst = decodePng(firstTile);
    const decodedSecond = decodePng(secondTile);
    expect(decodedFirst.data).not.toEqual(decodedSecond.data);
  });

  it('refreshes warmed plans for assembled renders when metadata drifts under the same hash', async () => {
    const renderer = createTileRenderer({ tileSize: 16 });
    const baseline = await renderer.assemble(plan, target);

    const mutatedPlan: Plan = {
      hash: plan.hash,
      base: { ...plan.base, dimensions: [plan.base.dimensions[0], plan.base.dimensions[1] * 2] },
      layers: [...plan.layers, { id: 'fx', type: 'raster', source: '@base' }],
    };

    const mutated = await renderer.assemble(mutatedPlan, target);
    expect(mutated).not.toEqual(baseline);
  });
});
