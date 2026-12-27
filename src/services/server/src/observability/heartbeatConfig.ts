export interface HeartbeatConfig {
  /** Milliseconds after which a lack of inbound requests is considered degraded. */
  readonly requestStaleAfterMs: number;
  /** Milliseconds after which missing cache sweeps imply stale plan data. */
  readonly sweepStaleAfterMs: number;
  /** Milliseconds after which missing extension events are considered stale. */
  readonly extensionStaleAfterMs: number;
  /** Milliseconds an error remains part of the active heartbeat window. */
  readonly errorDecayMs: number;
  /** Milliseconds after which missing persistence flushes are considered stale. */
  readonly persistenceStaleAfterMs: number;
}

const parsePositiveNumber = (value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return parsed;
};

interface ResolveHeartbeatConfigOptions {
  readonly env: Record<string, string | undefined>;
  readonly planCacheTtlMs: number;
}

/**
 * Compute heartbeat thresholds from environment variables with sensible defaults.
 */
export const resolveHeartbeatConfig = (options: ResolveHeartbeatConfigOptions): HeartbeatConfig => {
  const { env, planCacheTtlMs } = options;
  const defaultRequestStale = 5 * 60 * 1000; // 5 minutes
  const defaultExtensionStale = 10 * 60 * 1000; // 10 minutes
  const defaultSweepStale = Math.max(planCacheTtlMs * 1.5, 60_000);
  const defaultErrorDecay = 2 * 60 * 1000; // 2 minutes
  const defaultPersistenceStale = Math.max(planCacheTtlMs * 2, 120_000);

  return {
    requestStaleAfterMs:
      parsePositiveNumber(env.IMAGEVC_HEARTBEAT_REQUEST_STALE_MS) ?? defaultRequestStale,
    extensionStaleAfterMs:
      parsePositiveNumber(env.IMAGEVC_HEARTBEAT_EXTENSION_STALE_MS) ?? defaultExtensionStale,
    sweepStaleAfterMs:
      parsePositiveNumber(env.IMAGEVC_HEARTBEAT_SWEEP_STALE_MS) ?? defaultSweepStale,
    errorDecayMs: parsePositiveNumber(env.IMAGEVC_HEARTBEAT_ERROR_DECAY_MS) ?? defaultErrorDecay,
    persistenceStaleAfterMs:
      parsePositiveNumber(env.IMAGEVC_HEARTBEAT_PERSISTENCE_STALE_MS) ?? defaultPersistenceStale,
  } satisfies HeartbeatConfig;
};
