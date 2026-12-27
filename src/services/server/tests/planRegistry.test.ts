import { describe, expect, it, vi } from 'vitest';
import type { Plan, RenderTarget, Renderer } from '@imagevc/engine';

import { PlanRegistry, type PlanRegistryObserver, type PlanRefreshMode } from '../src/planRegistry';

const baseTarget: RenderTarget = { width: 64, height: 64, format: 'png' };

const createPlan = (hash: Plan['hash']): Plan => ({
  hash,
  base: { blob: `sha256:${'a'.repeat(64)}`, colorSpace: 'srgb', dimensions: [64, 64] },
  layers: [],
});

const createRenderer = () =>
  ({
    warm: async () => {},
    render: async () => new Uint8Array(),
    assemble: async () => new Uint8Array(),
    purge: vi.fn(),
  }) satisfies Renderer;

describe('PlanRegistry', () => {
  it('expires entries after ttl elapses and purges the renderer', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 50, maxEntries: 4, clock: () => now });

    const plan = createPlan(`sha256:${'1'.repeat(64)}`);
    registry.set(plan, baseTarget);

    expect(registry.get(plan.hash)).toBeDefined();
    expect(renderer.purge).not.toHaveBeenCalled();

    now = 60;
    expect(registry.get(plan.hash)).toBeUndefined();
    expect(renderer.purge).toHaveBeenCalledWith(plan.hash);
  });

  it('evicts the least recently used plan when capacity is exceeded', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 1_000, maxEntries: 2, clock: () => now });

    const planA = createPlan(`sha256:${'a'.repeat(64)}`);
    const planB = createPlan(`sha256:${'b'.repeat(64)}`);
    const planC = createPlan(`sha256:${'c'.repeat(64)}`);

    registry.set(planA, baseTarget);
    now += 1;
    registry.set(planB, baseTarget);

    // Touch planA so planB becomes the LRU entry.
    now += 1;
    expect(registry.get(planA.hash)).toBeDefined();

    now += 1;
    registry.set(planC, baseTarget);

    expect(registry.get(planB.hash)).toBeUndefined();
    expect(renderer.purge).toHaveBeenCalledWith(planB.hash);
    expect(registry.get(planA.hash)).toBeDefined();
    expect(registry.get(planC.hash)).toBeDefined();
  });

  it('extends the ttl whenever a plan is accessed', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 10, maxEntries: 3, clock: () => now });

    const plan = createPlan(`sha256:${'f'.repeat(64)}`);
    registry.set(plan, baseTarget);

    now = 9;
    expect(registry.get(plan.hash)).toBeDefined();

    // Access refreshes expiry -> now + ttl = 19.
    now = 18;
    expect(registry.get(plan.hash)).toBeDefined();

    now = 29;
    expect(registry.get(plan.hash)).toBeUndefined();
  });

  it('supports manual refresh operations returning inspection details', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 50, maxEntries: 3, clock: () => now });

    const plan = createPlan(`sha256:${'m'.repeat(64)}`);
    registry.set(plan, baseTarget);

    now = 40;
    const inspection = registry.refresh(plan.hash);
    expect(inspection).toBeDefined();
    expect(inspection?.expiresInMs).toBe(50);
    expect(inspection?.lastAccessedAt).toBe(40);

    now = 85;
    expect(registry.get(plan.hash)).toBeDefined();
  });

  it('does not duplicate entries when setting the same plan hash again', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 100, maxEntries: 4, clock: () => now });

    const plan = createPlan(`sha256:${'9'.repeat(64)}`);
    registry.set(plan, baseTarget);
    registry.set({ ...plan }, baseTarget);

    expect(registry.size).toBe(1);
    expect(renderer.purge).not.toHaveBeenCalled();
  });

  it('supports manual deletion', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 100, maxEntries: 4, clock: () => now });

    const plan = createPlan(`sha256:${'d'.repeat(64)}`);
    registry.set(plan, baseTarget);

    expect(registry.delete(plan.hash)).toBe(true);
    expect(registry.size).toBe(0);
    expect(renderer.purge).toHaveBeenCalledWith(plan.hash);
  });

  it('clears all entries and resets statistics', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 75, maxEntries: 4, clock: () => now });

    const planA = createPlan(`sha256:${'a'.repeat(64)}`);
    const planB = createPlan(`sha256:${'b'.repeat(64)}`);
    registry.set(planA, baseTarget);
    registry.set(planB, baseTarget);

    const snapshotBefore = registry.snapshot();
    expect(snapshotBefore.size).toBe(2);
    expect(snapshotBefore.capacity).toBe(4);
    expect(snapshotBefore.ttlMs).toBe(75);
    expect(snapshotBefore.nextExpiryInMs).toBeGreaterThan(0);

    registry.clear();

    expect(registry.size).toBe(0);
    expect(registry.snapshot()).toEqual({
      size: 0,
      capacity: 4,
      ttlMs: 75,
      nextExpiryInMs: undefined,
    });
    expect(renderer.purge).toHaveBeenCalledWith(planA.hash);
    expect(renderer.purge).toHaveBeenCalledWith(planB.hash);
  });

  it('reports the next expiry time relative to the clock', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 100, maxEntries: 4, clock: () => now });

    const plan = createPlan(`sha256:${'e'.repeat(64)}`);
    registry.set(plan, baseTarget);

    const initial = registry.snapshot();
    expect(initial.nextExpiryInMs).toBe(100);

    now = 60;
    expect(registry.get(plan.hash)).toBeDefined();
    const refreshed = registry.snapshot();
    expect(refreshed.nextExpiryInMs).toBe(100);
  });

  it('validates configuration eagerly', () => {
    const renderer = createRenderer();

    expect(() => new PlanRegistry(renderer, { ttlMs: 0 })).toThrow('ttlMs');
    expect(() => new PlanRegistry(renderer, { maxEntries: 0 })).toThrow('maxEntries');
  });

  it('supports sweeping without additional traffic', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 40, maxEntries: 4, clock: () => now });

    const plan = createPlan(`sha256:${'7'.repeat(64)}`);
    registry.set(plan, baseTarget);

    now = 100;
    registry.sweep();

    expect(registry.size).toBe(0);
    expect(renderer.purge).toHaveBeenCalledWith(plan.hash);
  });

  it('returns false when deleting a missing plan', () => {
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 40, maxEntries: 4 });

    expect(registry.delete('sha256:'.concat('z'.repeat(64)))).toBe(false);
  });

  it('notifies observers about cache lifecycle events', () => {
    let now = 0;
    const renderer = createRenderer();
    const events: Array<{
      type: string;
      hash?: string;
      reason?: string;
      count?: number;
      mode?: PlanRefreshMode;
    }> = [];
    const observer: PlanRegistryObserver = {
      onInsert: (hash) => events.push({ type: 'insert', hash }),
      onRefresh: (hash, mode) => events.push({ type: 'refresh', hash, mode }),
      onHit: (hash) => events.push({ type: 'hit', hash }),
      onMiss: (hash) => events.push({ type: 'miss', hash }),
      onEvict: (hash, reason) => events.push({ type: 'evict', hash, reason }),
      onSweep: (count) => events.push({ type: 'sweep', count }),
    };

    const registry = new PlanRegistry(renderer, {
      ttlMs: 10,
      maxEntries: 1,
      clock: () => now,
      observer,
    });

    const plan = createPlan(`sha256:${'1'.repeat(64)}`);
    registry.set(plan, baseTarget);
    expect(events.at(-1)).toEqual({ type: 'insert', hash: plan.hash });

    expect(registry.get(plan.hash)).toBeDefined();
    expect(events.at(-2)).toEqual({ type: 'refresh', hash: plan.hash, mode: 'hit' });
    expect(events.at(-1)).toEqual({ type: 'hit', hash: plan.hash });

    registry.set({ ...plan }, baseTarget);
    expect(events.at(-1)).toEqual({ type: 'refresh', hash: plan.hash, mode: 'set' });

    now = 20;
    registry.sweep();
    expect(events.at(-2)).toEqual({ type: 'evict', hash: plan.hash, reason: 'expired' });
    expect(events.at(-1)).toEqual({ type: 'sweep', count: 1 });

    expect(registry.get(plan.hash)).toBeUndefined();
    expect(events.at(-1)).toEqual({ type: 'miss', hash: plan.hash });

    const planB = createPlan(`sha256:${'2'.repeat(64)}`);
    registry.set(planB, baseTarget);
    const planC = createPlan(`sha256:${'3'.repeat(64)}`);
    registry.set(planC, baseTarget);
    expect(events).toContainEqual({ type: 'evict', hash: planB.hash, reason: 'capacity' });

    registry.clear();
    expect(events).toContainEqual({ type: 'evict', hash: planC.hash, reason: 'manual' });
  });

  it('exposes inspection metadata for cached plans', () => {
    let now = 1_000;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 75, maxEntries: 4, clock: () => now });

    const plan = createPlan(`sha256:${'4'.repeat(64)}`);
    registry.set(plan, baseTarget);

    const initialInspection = registry.inspect(plan.hash);
    expect(initialInspection).toMatchObject({
      planHash: plan.hash,
      ttlMs: 75,
      createdAt: 1_000,
      lastAccessedAt: 1_000,
      expiresInMs: 75,
    });
    expect(initialInspection?.expiresAt).toBe(1_075);

    now = 1_020;
    expect(registry.get(plan.hash)).toBeDefined();

    const afterHit = registry.inspect(plan.hash);
    expect(afterHit?.lastAccessedAt).toBe(1_020);
    expect(afterHit?.expiresInMs).toBe(75);
  });

  it('lists plans ordered by most recent access', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 100, maxEntries: 4, clock: () => now });

    const planA = createPlan(`sha256:${'a'.repeat(64)}`);
    const planB = createPlan(`sha256:${'b'.repeat(64)}`);
    const planC = createPlan(`sha256:${'c'.repeat(64)}`);

    registry.set(planA, baseTarget);
    now += 5;
    registry.set(planB, baseTarget);
    now += 5;
    registry.set(planC, baseTarget);

    expect(registry.list().map((entry) => entry.planHash)).toEqual([
      planC.hash,
      planB.hash,
      planA.hash,
    ]);

    now += 5;
    expect(registry.get(planA.hash)).toBeDefined();

    expect(registry.list().map((entry) => entry.planHash)).toEqual([
      planA.hash,
      planC.hash,
      planB.hash,
    ]);
  });

  it('dumps entries for persistence without mutating ttl metadata', () => {
    let now = 0;
    const renderer = createRenderer();
    const registry = new PlanRegistry(renderer, { ttlMs: 120, maxEntries: 4, clock: () => now });

    const plan = createPlan(`sha256:${'p'.repeat(64)}`);
    registry.set(plan, baseTarget);

    now = 40;
    const dumped = registry.dump();
    expect(dumped).toHaveLength(1);
    expect(dumped[0]?.plan.hash).toBe(plan.hash);
    expect(dumped[0]?.createdAt).toBe(0);
    expect(dumped[0]?.lastAccessedAt).toBe(0);
    expect(dumped[0]?.expiresAt).toBe(120);

    // Dumping must not mutate stored ttl or count.
    expect(registry.size).toBe(1);
    expect(registry.get(plan.hash)).toBeDefined();
  });

  it('restores persisted entries and skips expired or duplicate plans', () => {
    let now = 0;
    const renderer = createRenderer();
    const sourceRegistry = new PlanRegistry(renderer, {
      ttlMs: 200,
      maxEntries: 4,
      clock: () => now,
    });

    const planA = createPlan(`sha256:${'1'.repeat(64)}`);
    const planB = createPlan(`sha256:${'2'.repeat(64)}`);
    sourceRegistry.set(planA, baseTarget);
    now = 20;
    sourceRegistry.set(planB, baseTarget);

    const dumped = sourceRegistry.dump();
    now = 80;
    const destination = new PlanRegistry(renderer, {
      ttlMs: 200,
      maxEntries: 4,
      clock: () => now,
    });

    const restored = destination.restore([
      { ...dumped[0]!, expiresAt: now + 50 },
      { ...dumped[1]!, expiresAt: now - 10 },
      { ...dumped[0]! },
    ]);

    expect(restored).toBe(1);
    expect(destination.size).toBe(1);
    expect(destination.get(planA.hash)).toBeDefined();
    expect(destination.get(planB.hash)).toBeUndefined();
  });
});
