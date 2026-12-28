import type { FastifyServerOptions } from 'fastify';

import type { ApiKeyConfig } from './auth.js';
import { resolveApiKeyConfig } from './auth.js';
import type { PlanCacheOptions } from './planCacheConfig.js';
import { resolvePlanCacheOptions } from './planCacheConfig.js';
import type { TelemetryConfig } from './observability/telemetry.js';
import { resolveTelemetryConfig } from './observability/telemetry.js';
import type { HeartbeatConfig } from './observability/heartbeatConfig.js';
import { resolveHeartbeatConfig } from './observability/heartbeatConfig.js';

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly fastify: FastifyServerOptions;
  readonly blobStorage: BlobStorageConfig;
  readonly legacyPlanRendering: LegacyPlanRenderingConfig;
  readonly apiKey: ApiKeyConfig;
  readonly planCache: PlanCacheOptions;
  readonly telemetry: TelemetryConfig;
  readonly httpLogging: HttpLoggingConfig;
  readonly heartbeat: HeartbeatConfig;
  readonly rateLimit: RateLimitConfig;
}

export interface BlobStorageConfig {
  readonly mode: 'memory' | 'file';
  readonly root?: string;
}

export interface LegacyPlanRenderingConfig {
  readonly enabled: boolean;
  readonly mode: 'disabled' | 'placeholder-compatibility';
}

export type HttpLoggingDisabledReason = 'env_override' | 'fastify_override';

export interface HttpLoggingConfig {
  readonly enabled: boolean;
  readonly reason?: HttpLoggingDisabledReason;
}

const parsePort = (value: string | undefined): number => {
  const fallback = 8787;
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) {
    throw new Error(`Invalid IMAGEVC_PORT value: ${value}`);
  }
  return parsed;
};

const parseBoolean = (value: string | undefined, defaultValue: boolean): boolean => {
  if (value === undefined) return defaultValue;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`Invalid boolean value: ${value}`);
};

const parseHost = (value: string | undefined): string => {
  if (!value) return '127.0.0.1';
  const trimmed = value.trim();
  if (!trimmed) return '127.0.0.1';
  return trimmed;
};

export const resolveBlobStorageConfig = (env: NodeJS.ProcessEnv): BlobStorageConfig => {
  const root = env.IMAGEVC_BLOB_ROOT?.trim();
  return root ? { mode: 'file', root } : { mode: 'memory' };
};

/**
 * Resolve the explicit opt-in for the legacy placeholder renderer.
 *
 * Unlike general-purpose boolean settings, this compatibility boundary accepts
 * only the exact strings `true` and `false`.
 */
export const resolveLegacyPlanRenderingConfig = (
  env: NodeJS.ProcessEnv,
): LegacyPlanRenderingConfig => {
  const value = env.IMAGEVC_LEGACY_PLAN_RENDER_ENABLED;
  if (value === undefined || value === 'false') {
    return { enabled: false, mode: 'disabled' };
  }
  if (value === 'true') {
    return { enabled: true, mode: 'placeholder-compatibility' };
  }
  throw new Error(
    `Invalid IMAGEVC_LEGACY_PLAN_RENDER_ENABLED value: ${value}. Expected exact "true" or "false".`,
  );
};

export interface ResolveServerConfigOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly fastify?: FastifyServerOptions;
}

export interface RateLimitConfig {
  readonly enabled: boolean;
  readonly windowMs: number; // fixed window in milliseconds
  readonly max: number; // max requests per window per client id
  readonly scope: 'render_only' | 'all';
  readonly trustProxy: boolean; // use x-forwarded-for for client id resolution
}

/**
 * Resolve runtime configuration for the Fastify server from environment variables.
 *
 * @param options - Optional overrides for environment variables or Fastify defaults.
 * @returns Normalized server configuration with auth, cache, telemetry, and logging settings.
 */
export const resolveServerConfig = (options: ResolveServerConfigOptions = {}): ServerConfig => {
  const env = options.env ?? process.env;
  const fastify = options.fastify ?? {};

  const host = parseHost(env.IMAGEVC_HOST ?? env.HOST);
  const port = parsePort(env.IMAGEVC_PORT ?? env.PORT);
  const blobStorage = resolveBlobStorageConfig(env);
  const legacyPlanRendering = resolveLegacyPlanRenderingConfig(env);
  const apiKey = resolveApiKeyConfig(env);
  if (apiKey.mode === 'multi-tenant' && legacyPlanRendering.enabled) {
    throw new Error(
      'Multi-tenant verified rendering is incompatible with legacy placeholder rendering. Disable IMAGEVC_LEGACY_PLAN_RENDER_ENABLED.',
    );
  }
  const planCache = resolvePlanCacheOptions(env);
  const configuredSnapshotPath = env.PLAN_CACHE_SNAPSHOT_PATH?.trim();
  if (
    !legacyPlanRendering.enabled &&
    (planCache.snapshot !== undefined || Boolean(configuredSnapshotPath))
  ) {
    throw new Error(
      'Plan-cache snapshot persistence requires IMAGEVC_LEGACY_PLAN_RENDER_ENABLED=true.',
    );
  }
  const telemetry = resolveTelemetryConfig(env);
  const planCacheTtlMs = planCache.ttlMs ?? 10 * 60 * 1000;
  const heartbeat = resolveHeartbeatConfig({ env, planCacheTtlMs });
  const disableRequestLogging = parseBoolean(env.IMAGEVC_DISABLE_HTTP_LOGS, false);
  const configuredLogger = fastify.logger;
  const logger = disableRequestLogging ? false : (configuredLogger ?? true);
  const httpLogging: HttpLoggingConfig = disableRequestLogging
    ? { enabled: false, reason: 'env_override' }
    : configuredLogger === false
      ? { enabled: false, reason: 'fastify_override' }
      : { enabled: true };

  // Body limit (bytes) — protects against oversized manifest payloads
  const bodyLimit = (() => {
    const raw = env.IMAGEVC_BODY_LIMIT;
    if (!raw) return undefined;
    const parsed = Number.parseInt(String(raw), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`Invalid IMAGEVC_BODY_LIMIT value: ${raw}`);
    }
    return parsed;
  })();

  const rateLimit: RateLimitConfig = (() => {
    const enabled = parseBoolean(env.IMAGEVC_RATE_LIMIT_ENABLED, false);
    const windowMs = (() => {
      const raw = env.IMAGEVC_RATE_LIMIT_WINDOW_MS ?? '60000';
      const parsed = Number.parseInt(String(raw), 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid IMAGEVC_RATE_LIMIT_WINDOW_MS value: ${raw}`);
      }
      return parsed;
    })();
    const max = (() => {
      const raw = env.IMAGEVC_RATE_LIMIT_MAX ?? '60';
      const parsed = Number.parseInt(String(raw), 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid IMAGEVC_RATE_LIMIT_MAX value: ${raw}`);
      }
      return parsed;
    })();
    const scope = (env.IMAGEVC_RATE_LIMIT_SCOPE === 'all' ? 'all' : 'render_only') as
      | 'render_only'
      | 'all';
    const trustProxy = parseBoolean(env.IMAGEVC_TRUST_PROXY, false);
    return { enabled, windowMs, max, scope, trustProxy };
  })();

  return {
    host,
    port,
    blobStorage,
    legacyPlanRendering,
    apiKey,
    planCache,
    telemetry,
    httpLogging,
    heartbeat,
    fastify: {
      ...fastify,
      logger,
      ...(bodyLimit ? { bodyLimit } : {}),
    },
    rateLimit,
  } satisfies ServerConfig;
};

// TODO[P3][5d] - (config-validation): Surface structured config diagnostics endpoint.
