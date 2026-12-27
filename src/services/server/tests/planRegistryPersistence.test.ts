import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import type { Plan, RenderTarget, Renderer } from '@imagevc/engine';
import type { Logger } from 'pino';

import { createServerMetrics } from '../src/metrics';
import { PlanRegistry } from '../src/planRegistry';
import {
  createPlanRegistryPersistence,
  sanitizePersistenceError,
  sanitizePlanRegistryPersistenceStatus,
  type PlanRegistryPersistenceEvent,
} from '../src/planRegistryPersistence';

const baseTarget: RenderTarget = { width: 32, height: 32, format: 'png' };

const createPlan = (hash: Plan['hash']): Plan => ({
  hash,
  base: { blob: `sha256:${'a'.repeat(64)}`, colorSpace: 'srgb', dimensions: [32, 32] },
  layers: [],
});

const createRenderer = () =>
  ({
    warm: vi.fn().mockResolvedValue(undefined),
    render: vi.fn(),
    assemble: vi.fn(),
    purge: vi.fn(),
  }) satisfies Renderer;

const createLogger = () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn().mockReturnThis(),
});

describe('planRegistryPersistence', () => {
  it('sanitizes filesystem errors and public status without paths or messages', () => {
    const error = Object.assign(new Error('Cannot write C:\\private\\snapshot.json'), {
      code: 'EACCES',
    });
    expect(sanitizePersistenceError(error)).toEqual({
      name: 'Error',
      code: 'EACCES',
    });

    const status = sanitizePlanRegistryPersistenceStatus({
      enabled: true,
      path: 'C:\\private\\snapshot.json',
      pendingFlush: true,
      lastSuccessAtMs: null,
      lastFailureAtMs: 1,
      lastErrorMessage: error.message,
      lastSnapshotEntryCount: null,
      lastRestoredAtMs: null,
      lastRestoredEntries: null,
    });
    expect(status).not.toHaveProperty('path');
    expect(status).not.toHaveProperty('lastErrorMessage');
    expect(JSON.stringify(status)).not.toContain('private');
  });

  it('persists and restores plan cache snapshots with metrics and events', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'imagevc-plan-cache-'));
    const snapshotPath = join(tempDir, 'snapshot.json');
    const metrics = createServerMetrics();
    const renderer = createRenderer();
    const logger = createLogger() as Logger;

    let now = 0;
    const clock = () => now;
    const registry = new PlanRegistry(renderer, { ttlMs: 300, maxEntries: 4, clock });
    const events: PlanRegistryPersistenceEvent[] = [];
    const persistence = createPlanRegistryPersistence({
      path: snapshotPath,
      flushIntervalMs: 25,
      registry,
      renderer,
      metrics: metrics.cache.persistence,
      logger,
      clock,
      onEvent: (event) => events.push(event),
    });

    const plan = createPlan(`sha256:${'1'.repeat(64)}`);
    registry.set(plan, baseTarget);
    persistence.notifyMutation();
    now = 50;
    await persistence.flushNow();

    const status = persistence.status();
    expect(status.lastSuccessAtMs).toBe(50);
    expect(status.pendingFlush).toBe(false);
    expect(metrics.cache.persistence.writes.entries()).toHaveLength(1);
    expect(metrics.cache.persistence.entryCount.entries()[0]?.value).toBe(1);
    expect(events.some((event) => event.type === 'flush_success')).toBe(true);

    const restoredEvents: PlanRegistryPersistenceEvent[] = [];
    const restoredRegistry = new PlanRegistry(renderer, { ttlMs: 300, maxEntries: 4, clock });
    const restoration = createPlanRegistryPersistence({
      path: snapshotPath,
      flushIntervalMs: 25,
      registry: restoredRegistry,
      renderer,
      metrics: metrics.cache.persistence,
      logger,
      clock,
      onEvent: (event) => restoredEvents.push(event),
    });

    now = 75;
    await restoration.restore();

    expect(restoredRegistry.size).toBe(1);
    expect(restoredEvents.find((event) => event.type === 'restored')?.restored).toBe(1);
    expect(renderer.warm).toHaveBeenCalled();
    expect(metrics.cache.persistence.restored.entries()[0]?.value).toBe(1);

    await persistence.shutdown();
    await restoration.shutdown();
    await rm(tempDir, { recursive: true, force: true });
  });
});
