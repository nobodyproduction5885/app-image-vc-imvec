/** Runtime configuration for the server-side plan cache. */
export interface PlanCacheSnapshotOptions {
  /** Enable persistence to a JSON snapshot file for warm plan cache recovery. */
  readonly enabled: boolean;
  /** Absolute or relative path to the snapshot file written during flushes. */
  readonly path: string;
  /** Minimum milliseconds between persistence flushes after cache mutations. */
  readonly flushIntervalMs: number;
}

export interface PlanCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  snapshot?: PlanCacheSnapshotOptions;
}

/** Convert a string environment value into a positive floating point number. */
const parsePositiveNumber = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
};

/** Convert a string environment value into a positive integer. */
const parsePositiveInteger = (value: string | undefined): number | undefined => {
  const parsed = parsePositiveNumber(value);
  if (parsed === undefined) return undefined;
  if (!Number.isInteger(parsed)) return undefined;
  return parsed;
};

const parseBoolean = (value: string | undefined): boolean | undefined => {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Invalid boolean value: ${value}`);
};

const DEFAULT_FLUSH_INTERVAL_MS = 5_000;

/** Resolve plan cache tuning overrides from an environment record. */
export const resolvePlanCacheOptions = (
  env: Record<string, string | undefined>,
): PlanCacheOptions => {
  const ttlMs = parsePositiveNumber(env.PLAN_CACHE_TTL_MS);
  const maxEntries = parsePositiveInteger(env.PLAN_CACHE_MAX_ENTRIES);
  const snapshotEnabled = parseBoolean(env.PLAN_CACHE_SNAPSHOT_ENABLED);
  const snapshotPath = env.PLAN_CACHE_SNAPSHOT_PATH?.trim();
  const flushIntervalMs =
    parsePositiveNumber(env.PLAN_CACHE_SNAPSHOT_FLUSH_INTERVAL_MS) ?? DEFAULT_FLUSH_INTERVAL_MS;

  let snapshot: PlanCacheSnapshotOptions | undefined;

  const shouldEnableSnapshot = snapshotEnabled ?? Boolean(snapshotPath);
  if (shouldEnableSnapshot) {
    if (!snapshotPath) {
      throw new Error(
        'PLAN_CACHE_SNAPSHOT_PATH must be provided when enabling plan cache snapshots',
      );
    }
    snapshot = {
      enabled: true,
      path: snapshotPath,
      flushIntervalMs,
    } satisfies PlanCacheSnapshotOptions;
  }

  return {
    ...(ttlMs === undefined ? {} : { ttlMs }),
    ...(maxEntries === undefined ? {} : { maxEntries }),
    ...(snapshot === undefined ? {} : { snapshot }),
  } satisfies PlanCacheOptions;
};

/**
 * Compute the background sweep interval used to purge expired plan entries.
 *
 * The interval is intentionally bounded to balance eviction responsiveness
 * with CPU churn when caches are idle.
 */
export const computeSweepInterval = (ttlMs: number): number => {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error('ttlMs must be a positive number');
  }
  const halfTtl = Math.floor(ttlMs / 2);
  return Math.max(250, Math.min(halfTtl, 60_000));
};

// TODO[P3][3d] - (config-hot-reload): Allow re-reading environment overrides without restarts.
