import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve as resolvePath } from 'node:path';

import type { Logger } from 'pino';
import type { Renderer } from '@imagevc/engine';

import type { CounterMetric, GaugeMetric } from './metrics.js';
import type { PlanRegistry, PlanRegistryDumpEntry } from './planRegistry.js';

const SNAPSHOT_VERSION = 1;

interface PlanCacheSnapshotFile {
  readonly version: number;
  readonly savedAt: number;
  readonly ttlMs: number;
  readonly entries: readonly PlanRegistryDumpEntry[];
}

export interface PlanRegistryPersistenceStatus {
  readonly enabled: boolean;
  readonly path: string;
  readonly pendingFlush: boolean;
  readonly lastSuccessAtMs: number | null;
  readonly lastFailureAtMs: number | null;
  readonly lastErrorMessage: string | null;
  readonly lastSnapshotEntryCount: number | null;
  readonly lastRestoredAtMs: number | null;
  readonly lastRestoredEntries: number | null;
}

export type SanitizedPlanRegistryPersistenceStatus = Omit<
  PlanRegistryPersistenceStatus,
  'lastErrorMessage' | 'path'
>;

export const sanitizePlanRegistryPersistenceStatus = ({
  lastErrorMessage: _lastErrorMessage,
  path: _path,
  ...status
}: PlanRegistryPersistenceStatus): SanitizedPlanRegistryPersistenceStatus => status;

export const PLAN_CACHE_PERSISTENCE_FAILURE_MESSAGE =
  'Plan-cache snapshot persistence failed.' as const;

export interface SanitizedPersistenceError {
  readonly name: string;
  readonly code?: string;
}

export const sanitizePersistenceError = (error: unknown): SanitizedPersistenceError => {
  const name = error instanceof Error && error.name ? error.name : 'Error';
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  return code === undefined ? { name } : { name, code };
};

export type PlanRegistryPersistenceEvent =
  | {
      readonly type: 'pending';
      readonly timestampMs: number;
      readonly pending: boolean;
    }
  | {
      readonly type: 'flush_success';
      readonly timestampMs: number;
      readonly entries: number;
    }
  | {
      readonly type: 'flush_failure';
      readonly timestampMs: number;
      readonly error: Error;
    }
  | {
      readonly type: 'restored';
      readonly timestampMs: number;
      readonly restored: number;
      readonly skippedExpired: number;
      readonly skippedWarmFailures: number;
    };

export interface PlanRegistryPersistenceMetrics {
  readonly writes: CounterMetric;
  readonly failures: CounterMetric;
  readonly restored: CounterMetric;
  readonly lastSuccess: GaugeMetric;
  readonly lastFailure: GaugeMetric;
  readonly pending: GaugeMetric;
  readonly entryCount: GaugeMetric;
}

export interface CreatePlanRegistryPersistenceOptions {
  readonly path: string;
  readonly flushIntervalMs: number;
  readonly registry: PlanRegistry;
  readonly renderer: Renderer;
  readonly metrics: PlanRegistryPersistenceMetrics;
  readonly logger: Logger;
  readonly clock?: () => number;
  readonly onEvent?: (event: PlanRegistryPersistenceEvent) => void;
}

export interface PlanRegistryPersistence {
  restore(): Promise<void>;
  notifyMutation(): void;
  status(): PlanRegistryPersistenceStatus;
  flushNow(): Promise<void>;
  shutdown(): Promise<void>;
}

const ensureDirectory = async (filePath: string) => {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });
};

const readSnapshot = async (filePath: string): Promise<PlanCacheSnapshotFile | null> => {
  try {
    const contents = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(contents) as PlanCacheSnapshotFile;
    if (typeof parsed !== 'object' || parsed === null) return null;
    if (parsed.version !== SNAPSHOT_VERSION) return null;
    if (!Array.isArray(parsed.entries)) return null;
    return parsed;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
};

const writeSnapshot = async (filePath: string, snapshot: PlanCacheSnapshotFile) => {
  await ensureDirectory(filePath);
  const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;
  await writeFile(filePath, serialized, 'utf8');
};

/**
 * Persist plan registry entries to disk and restore them during bootstrap.
 */
export const createPlanRegistryPersistence = (
  options: CreatePlanRegistryPersistenceOptions,
): PlanRegistryPersistence => {
  const clock = options.clock ?? Date.now;
  const path = resolvePath(options.path);
  const registry = options.registry;
  const renderer = options.renderer;
  const metrics = options.metrics;
  const logger = options.logger;
  const emit = options.onEvent ?? (() => {});

  let dirty = false;
  let timer: NodeJS.Timeout | null = null;
  let flushing: Promise<void> | null = null;
  let stopped = false;
  let lastSuccessAt: number | null = null;
  let lastFailureAt: number | null = null;
  let lastErrorMessage: string | null = null;
  let lastSnapshotEntryCount: number | null = null;
  let lastRestoredAt: number | null = null;
  let lastRestoredEntries: number | null = null;

  metrics.pending.set(undefined, 0);

  const status = (): PlanRegistryPersistenceStatus => ({
    enabled: true,
    path,
    pendingFlush: dirty || Boolean(timer) || Boolean(flushing),
    lastSuccessAtMs: lastSuccessAt,
    lastFailureAtMs: lastFailureAt,
    lastErrorMessage,
    lastSnapshotEntryCount,
    lastRestoredAtMs: lastRestoredAt,
    lastRestoredEntries,
  });

  const scheduleFlush = () => {
    if (stopped) return;
    dirty = true;
    metrics.pending.set(undefined, 1);
    emit({ type: 'pending', timestampMs: clock(), pending: true });
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, options.flushIntervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  };

  const flush = async () => {
    if (flushing) {
      await flushing;
      return;
    }
    flushing = (async () => {
      if (!dirty) {
        metrics.pending.set(undefined, 0);
        emit({ type: 'pending', timestampMs: clock(), pending: false });
        return;
      }
      const now = clock();
      const entries = registry.dump().sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
      const snapshot: PlanCacheSnapshotFile = {
        version: SNAPSHOT_VERSION,
        savedAt: now,
        ttlMs: registry.ttl,
        entries,
      };
      try {
        await writeSnapshot(path, snapshot);
        dirty = false;
        lastSuccessAt = now;
        lastFailureAt = null;
        lastErrorMessage = null;
        lastSnapshotEntryCount = entries.length;
        metrics.writes.inc();
        metrics.entryCount.set(undefined, entries.length);
        metrics.lastSuccess.set(undefined, now / 1000);
        metrics.lastFailure.set(undefined, 0);
        metrics.pending.set(undefined, 0);
        emit({ type: 'pending', timestampMs: now, pending: false });
        emit({ type: 'flush_success', timestampMs: now, entries: entries.length });
      } catch (err) {
        dirty = true;
        lastFailureAt = now;
        lastErrorMessage = PLAN_CACHE_PERSISTENCE_FAILURE_MESSAGE;
        metrics.failures.inc();
        metrics.lastFailure.set(undefined, now / 1000);
        metrics.pending.set(undefined, 1);
        emit({
          type: 'flush_failure',
          timestampMs: now,
          error: new Error(PLAN_CACHE_PERSISTENCE_FAILURE_MESSAGE),
        });
        logger.error(
          { error: sanitizePersistenceError(err) },
          'failed to persist plan cache snapshot',
        );
        scheduleFlush();
      }
    })().finally(() => {
      flushing = null;
    });
    await flushing;
  };

  return {
    async restore() {
      const snapshot = await readSnapshot(path);
      if (!snapshot) return;
      const now = clock();
      const validEntries: PlanRegistryDumpEntry[] = [];
      let skippedExpired = 0;
      let skippedWarmFailures = 0;
      for (const entry of snapshot.entries) {
        if (entry.expiresAt <= now) {
          skippedExpired += 1;
          continue;
        }
        try {
          await renderer.warm(entry.plan, entry.target);
          validEntries.push(entry);
        } catch (err) {
          skippedWarmFailures += 1;
          logger.warn({ err, planHash: entry.plan.hash }, 'failed to warm restored plan');
        }
      }
      const restored = registry.restore(validEntries);
      if (restored > 0) {
        lastRestoredAt = now;
        lastRestoredEntries = restored;
        metrics.restored.inc(undefined, restored);
      }
      emit({
        type: 'restored',
        timestampMs: now,
        restored,
        skippedExpired,
        skippedWarmFailures,
      });
    },
    notifyMutation() {
      scheduleFlush();
    },
    status,
    async flushNow() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await flush();
    },
    async shutdown() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await flush();
    },
  } satisfies PlanRegistryPersistence;
};
