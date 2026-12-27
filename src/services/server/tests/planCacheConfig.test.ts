import { describe, expect, it } from 'vitest';

import { computeSweepInterval, resolvePlanCacheOptions } from '../src/planCacheConfig';

describe('resolvePlanCacheOptions', () => {
  it('parses positive numeric overrides', () => {
    const options = resolvePlanCacheOptions({
      PLAN_CACHE_TTL_MS: '5000',
      PLAN_CACHE_MAX_ENTRIES: '256',
    });
    expect(options).toEqual({ ttlMs: 5000, maxEntries: 256 });
  });

  it('ignores invalid values', () => {
    const options = resolvePlanCacheOptions({
      PLAN_CACHE_TTL_MS: '-1',
      PLAN_CACHE_MAX_ENTRIES: 'abc',
    });
    expect(options).toEqual({ ttlMs: undefined, maxEntries: undefined });
  });

  it('enables persistence when a snapshot path is provided', () => {
    const options = resolvePlanCacheOptions({ PLAN_CACHE_SNAPSHOT_PATH: '/tmp/cache.json' });
    expect(options.snapshot).toEqual({
      enabled: true,
      path: '/tmp/cache.json',
      flushIntervalMs: 5_000,
    });
  });

  it('uses custom flush intervals for persistence snapshots', () => {
    const options = resolvePlanCacheOptions({
      PLAN_CACHE_SNAPSHOT_PATH: '/tmp/cache.json',
      PLAN_CACHE_SNAPSHOT_FLUSH_INTERVAL_MS: '15000',
    });
    expect(options.snapshot?.flushIntervalMs).toBe(15_000);
  });

  it('throws when enabling snapshots without a path', () => {
    expect(() => resolvePlanCacheOptions({ PLAN_CACHE_SNAPSHOT_ENABLED: 'true' })).toThrow(
      'PLAN_CACHE_SNAPSHOT_PATH',
    );
  });

  it('round-trips integers only for maxEntries', () => {
    const options = resolvePlanCacheOptions({ PLAN_CACHE_MAX_ENTRIES: '12.2' });
    expect(options.maxEntries).toBeUndefined();
  });

  it('derives a bounded sweep interval from the ttl', () => {
    expect(computeSweepInterval(600_000)).toBe(60_000);
    expect(computeSweepInterval(10_000)).toBe(5_000);
    expect(computeSweepInterval(300)).toBe(250);
  });

  it('rejects invalid sweep interval inputs', () => {
    expect(() => computeSweepInterval(0)).toThrow('ttlMs');
    expect(() => computeSweepInterval(Number.NaN)).toThrow('ttlMs');
  });
});
