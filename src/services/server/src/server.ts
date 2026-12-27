import type { Logger } from 'pino';
import cors from '@fastify/cors';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import {
  IMAGE_EDIT_SEMANTICS_VERSION,
  compile,
  createTileRenderer,
  formatValidationErrors,
  mergeManifests,
  normalizeTileKey,
  PngBitmapRenderer,
  resolveRenderTarget,
  safeParseManifest,
  type Manifest,
  type ManifestParseSuccess,
  type RenderTarget,
  type Renderer,
  type TileKey,
  type ValidationError,
} from '@imagevc/engine';
import { FileBlobStore, MemoryBlobStore, type BlobStore } from '@imagevc/storage';

import { DEFAULT_TENANT_ID, LOCAL_TENANT_ID, verifyApiKey, type ImageVcPrincipal } from './auth.js';
import { resolveServerConfig, type ServerConfig } from './config.js';
import { ExtensionHost, loadExtensionRegistry } from './extensions/index.js';
import { createServerMetrics, formatMetricsForLogging, type ServerMetrics } from './metrics.js';
import { createConfigDiagnosticsSnapshot } from './observability/configSnapshot.js';
import { createDiagnosticsSnapshot } from './observability/diagnostics.js';
import { createServerHeartbeat, type ServerHeartbeat } from './observability/heartbeat.js';
import {
  annotateTrace,
  createTraceContext,
  enterTraceContext,
  snapshotTrace,
  type TraceContext,
} from './observability/traceContext.js';
import {
  bootstrapTelemetry,
  endSpan,
  shutdownTelemetry,
  startRequestSpan,
} from './observability/telemetry.js';
import { computeSweepInterval } from './planCacheConfig.js';
import { PlanRegistry, type StoredPlan } from './planRegistry.js';
import {
  createPlanRegistryPersistence,
  PLAN_CACHE_PERSISTENCE_FAILURE_MESSAGE,
  sanitizePersistenceError,
  sanitizePlanRegistryPersistenceStatus,
  type PlanRegistryPersistence,
  type SanitizedPlanRegistryPersistenceStatus,
} from './planRegistryPersistence.js';
import {
  ensureLegacyPlanRenderingEnabled,
  resolveLegacyRenderer,
} from './legacyRenderCompatibility.js';
import {
  registerVerifiedRenderRoutes,
  SERVER_MAX_PNG_PIXELS,
  SERVER_MAX_SOURCE_BYTES,
} from './verifiedRenderRoutes.js';
import {
  createTenantRenderContextResolver,
  type TenantRenderContext,
  type TenantRenderContextResolver,
} from './tenantRenderContext.js';

declare module 'fastify' {
  interface FastifyRequest {
    metricsStart?: bigint;
    traceContext?: TraceContext;
  }
}

export interface CreateServerOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly renderer?: Renderer;
  readonly fastify?: FastifyServerOptions;
  readonly blobStore?: BlobStore;
  readonly pngBitmapRenderer?: PngBitmapRenderer;
  readonly tenantRenderContextResolver?: TenantRenderContextResolver;
  readonly legacyRendererFactory?: () => Renderer;
}

export interface ServerRuntimeConfig extends ServerConfig {
  readonly sweepIntervalMs: number;
}

export interface ServerRuntime {
  readonly app: FastifyInstance;
  readonly config: ServerRuntimeConfig;
  readonly metrics: ServerMetrics;
  readonly heartbeat: ServerHeartbeat;
  readonly planRegistry: PlanRegistry;
  readonly persistence: PlanRegistryPersistence | undefined;
  readonly extensionHost: ExtensionHost;
  /**
   * The fixed render context retained for local and legacy-single-tenant
   * composition. Multi-tenant runtimes expose only the resolver.
   */
  readonly blobStore: BlobStore | undefined;
  readonly pngBitmapRenderer: PngBitmapRenderer | undefined;
  readonly tenantRenderContextResolver: TenantRenderContextResolver;
  initialize(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Create a Fastify server runtime with plan caching, observability, and extension support.
 *
 * @param options - Overrides for environment variables, renderers, blob storage, or Fastify settings.
 * @returns Structured runtime with lifecycle helpers for tests and production entrypoints.
 */
export const createServer = (options: CreateServerOptions = {}): ServerRuntime => {
  const env = options.env ?? process.env;
  const config = resolveServerConfig({
    env,
    ...(options.fastify === undefined ? {} : { fastify: options.fastify }),
  });
  const renderer = resolveLegacyRenderer({
    enabled: config.legacyPlanRendering.enabled,
    injectedRenderer: options.renderer,
    rendererFactory: options.legacyRendererFactory ?? createTileRenderer,
  });
  const hasGlobalVerifiedRenderInjection =
    options.blobStore !== undefined || options.pngBitmapRenderer !== undefined;
  if (
    config.apiKey.mode === 'multi-tenant' &&
    hasGlobalVerifiedRenderInjection &&
    options.tenantRenderContextResolver === undefined
  ) {
    throw new Error(
      'Multi-tenant verified rendering cannot use a global blob store or PNG renderer. Provide a tenantRenderContextResolver or remove the global injection.',
    );
  }

  let blobStore: BlobStore | undefined;
  let pngBitmapRenderer: PngBitmapRenderer | undefined;
  let tenantRenderContextResolver: TenantRenderContextResolver;

  if (options.tenantRenderContextResolver) {
    tenantRenderContextResolver = options.tenantRenderContextResolver;
    blobStore = config.apiKey.mode === 'multi-tenant' ? undefined : options.blobStore;
    pngBitmapRenderer =
      config.apiKey.mode === 'multi-tenant' ? undefined : options.pngBitmapRenderer;
  } else if (hasGlobalVerifiedRenderInjection) {
    blobStore =
      options.blobStore ??
      (config.blobStorage.mode === 'file'
        ? new FileBlobStore(config.blobStorage.root!)
        : new MemoryBlobStore());
    pngBitmapRenderer =
      options.pngBitmapRenderer ??
      new PngBitmapRenderer(blobStore, {
        maxPixels: SERVER_MAX_PNG_PIXELS,
      });
    const fixedContext: TenantRenderContext = { blobStore, pngBitmapRenderer };
    tenantRenderContextResolver = {
      resolve: () => fixedContext,
    };
  } else {
    tenantRenderContextResolver = createTenantRenderContextResolver({
      blobStorage: config.blobStorage,
      pngBitmapRendererOptions: { maxPixels: SERVER_MAX_PNG_PIXELS },
    });
    if (config.apiKey.mode !== 'multi-tenant') {
      const fixedPrincipal: ImageVcPrincipal =
        config.apiKey.mode === 'local-disabled-auth'
          ? {
              tenantId: LOCAL_TENANT_ID,
              authMode: 'local-disabled-auth',
            }
          : {
              tenantId: DEFAULT_TENANT_ID,
              authMode: 'legacy-single-tenant',
            };
      const fixedContext = tenantRenderContextResolver.resolve(fixedPrincipal);
      blobStore = fixedContext.blobStore;
      pngBitmapRenderer = fixedContext.pngBitmapRenderer;
    }
  }
  const app = Fastify(config.fastify);
  const metrics = createServerMetrics();
  const heartbeat = createServerHeartbeat({ config: config.heartbeat, metrics: metrics.server });
  const planRegistry = new PlanRegistry(renderer, {
    ...config.planCache,
    observer: {
      // # agent-entrypoint: extend or reroute plan cache telemetry without touching request handlers.
      onInsert: () => {
        metrics.cache.insertions.inc();
        syncCacheEntriesGauge();
        persistence?.notifyMutation();
      },
      onRefresh: (_hash, mode) => {
        metrics.cache.refreshes.inc({ mode });
        syncCacheEntriesGauge();
        persistence?.notifyMutation();
      },
      onHit: () => {
        metrics.cache.hits.inc();
      },
      onMiss: () => {
        metrics.cache.misses.inc();
      },
      onEvict: (_hash, reason) => {
        metrics.cache.evictions.inc({ reason });
        syncCacheEntriesGauge();
        persistence?.notifyMutation();
      },
      onSweep: (expired) => {
        metrics.cache.sweeps.inc(undefined, expired);
        syncCacheEntriesGauge();
        heartbeat.markCacheSweep({ expiredEntries: expired });
        persistence?.notifyMutation();
      },
    },
  });
  // # agent-safe-task: keep the gauge synced if the registry abstraction changes.
  const syncCacheEntriesGauge = () => {
    metrics.cache.entries.set(undefined, planRegistry.size);
  };
  const snapshotConfig = config.planCache.snapshot;
  const persistence = snapshotConfig
    ? createPlanRegistryPersistence({
        path: snapshotConfig.path,
        flushIntervalMs: snapshotConfig.flushIntervalMs,
        registry: planRegistry,
        renderer,
        metrics: metrics.cache.persistence,
        logger: app.log as Logger,
        onEvent: (event) => {
          switch (event.type) {
            case 'pending':
              heartbeat.markPersistence({
                event: 'pending',
                timestampMs: event.timestampMs,
                pending: event.pending,
              });
              break;
            case 'flush_success':
              heartbeat.markPersistence({
                event: 'flush_success',
                timestampMs: event.timestampMs,
                entries: event.entries,
              });
              app.log.info(
                { persistence: { entries: event.entries } },
                'plan cache snapshot persisted',
              );
              break;
            case 'flush_failure':
              heartbeat.markPersistence({
                event: 'flush_failure',
                timestampMs: event.timestampMs,
                error: PLAN_CACHE_PERSISTENCE_FAILURE_MESSAGE,
              });
              break;
            case 'restored':
              heartbeat.markPersistence({
                event: 'restored',
                timestampMs: event.timestampMs,
                entries: event.restored,
                skippedExpired: event.skippedExpired,
                skippedWarmFailures: event.skippedWarmFailures,
              });
              app.log.info(
                {
                  persistence: {
                    restored: event.restored,
                    skippedExpired: event.skippedExpired,
                    skippedWarmFailures: event.skippedWarmFailures,
                  },
                },
                'plan cache snapshot restored',
              );
              break;
          }
        },
      })
    : undefined;
  type PersistenceHealth = SanitizedPlanRegistryPersistenceStatus | { enabled: false };
  const getPersistenceStatus = (): PersistenceHealth =>
    persistence ? sanitizePlanRegistryPersistenceStatus(persistence.status()) : { enabled: false };

  const extensionRegistry = loadExtensionRegistry(env);
  const serverExtensions = extensionRegistry.instantiate();
  const extensionHost = new ExtensionHost(
    { app, logger: app.log as any, metrics, planRegistry, heartbeat },
    serverExtensions,
    {
      observer: {
        onExtensionEvent: (event, extension, outcome) => {
          heartbeat.markExtensionEvent({ event, extension, outcome });
        },
      },
    },
  );
  syncCacheEntriesGauge();
  const sweepIntervalMs = computeSweepInterval(planRegistry.ttl);
  const runtimeConfig: ServerRuntimeConfig = { ...config, sweepIntervalMs };
  const sweepTimer = setInterval(() => planRegistry.sweep(), sweepIntervalMs);
  if (typeof sweepTimer.unref === 'function') {
    sweepTimer.unref();
  }

  app.log.info(
    {
      host: config.host,
      port: config.port,
      cache: planRegistry.snapshot(),
      metrics: formatMetricsForLogging(metrics.registry),
      sweepIntervalMs,
      overrides: {
        ...(config.planCache.ttlMs === undefined ? {} : { ttlMs: config.planCache.ttlMs }),
        ...(config.planCache.maxEntries === undefined
          ? {}
          : { maxEntries: config.planCache.maxEntries }),
      },
      httpLogging: runtimeConfig.httpLogging,
      blobStorage: { mode: config.blobStorage.mode },
      tenantStorage: { isolated: true, mode: config.blobStorage.mode },
      legacyPlanRendering: config.legacyPlanRendering,
      heartbeat: config.heartbeat,
      auth: {
        enabled: config.apiKey.enabled,
        mode: config.apiKey.mode,
        header: config.apiKey.header,
      },
      telemetry: config.telemetry.enabled
        ? {
            enabled: true,
            endpoint: config.telemetry.endpoint,
            sampleRatio: config.telemetry.sampleRatio,
          }
        : { enabled: false },
      extensions: {
        registered: extensionRegistry.enabledIds(),
        manifest: extensionRegistry.manifest(),
      },
      persistence: snapshotConfig
        ? {
            enabled: true,
            flushIntervalMs: snapshotConfig.flushIntervalMs,
          }
        : { enabled: false },
    },
    'plan cache configured',
  );

  let cleanedUp = false;
  const performCleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(sweepTimer);
    if (persistence) {
      try {
        await persistence.shutdown();
      } catch (persistenceError) {
        app.log.warn(
          { error: sanitizePersistenceError(persistenceError) },
          'plan cache persistence shutdown failed',
        );
      }
    }
    planRegistry.clear();
    await extensionHost.shutdown();
    metrics.extensions.active.set(undefined, 0);
    await shutdownTelemetry(app.log as any);
    app.log.info({ metrics: formatMetricsForLogging(metrics.registry) }, 'server shutting down');
  };

  app.addHook('onClose', async () => {
    await performCleanup();
  });

  app.register(cors, { origin: true });

  let inflight = 0;

  app.addHook('onRequest', async (req, reply) => {
    const method = req.method ?? 'GET';
    const url = req.url ?? 'unknown';
    const traceIdHeader =
      typeof (req as any).headers['x-trace-id'] === 'string'
        ? (req as any).headers['x-trace-id']
        : undefined;
    const route = resolveRoute(req);
    const span = startRequestSpan({
      name: 'http.request',
      attributes: {
        'http.method': method,
        'http.target': url,
      },
    });
    if (traceIdHeader && span) {
      span.setAttribute('http.request_id', traceIdHeader);
    }
    heartbeat.markRequest({ method, route });
    const trace = createTraceContext({
      traceId: traceIdHeader ?? span?.spanContext().traceId,
      attributes: {
        method,
        url,
      },
      span,
    });
    enterTraceContext(trace);
    req.traceContext = trace;
    req.metricsStart = trace.startTime;
    reply.header('x-trace-id', trace.traceId);
    inflight += 1;
    metrics.requests.inflight.set(undefined, inflight);

    // Basic, in-memory fixed-window rate limiting
    if (config.rateLimit.enabled) {
      const routeTemplate = req.routeOptions.url ?? url;
      const applies =
        config.rateLimit.scope === 'all' ||
        routeTemplate.startsWith('/render') ||
        routeTemplate === '/merge';
      if (applies) {
        const clientId = (() => {
          // Authentication happens after this global hook. Bucket by network
          // identity so no raw API credential or fingerprint is retained.
          const xff = (req.headers?.['x-forwarded-for'] as string | undefined)
            ?.split(',')[0]
            ?.trim();
          const ip = (config.rateLimit.trustProxy && xff) || (req as any).ip || 'unknown';
          return `i:${String(ip)}`;
        })();
        if (!('rateLimiter' in app)) {
          (app as any).rateLimiter = {
            windowMs: config.rateLimit.windowMs,
            max: config.rateLimit.max,
            buckets: new Map<string, { count: number; resetAt: number }>(),
          } as const;
        }
        const limiter = (app as any).rateLimiter as {
          windowMs: number;
          max: number;
          buckets: Map<string, { count: number; resetAt: number }>;
        };
        const now = Date.now();
        const bucket = limiter.buckets.get(clientId);
        if (!bucket || now >= bucket.resetAt) {
          limiter.buckets.set(clientId, { count: 1, resetAt: now + limiter.windowMs });
        } else if (bucket.count < limiter.max) {
          bucket.count += 1;
        } else {
          const retrySec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
          reply.header('Retry-After', String(retrySec));
          annotateTrace({ error: 'rate_limited', clientType: 'ip' });
          reply.status(429).send({ error: 'rate_limited', retryAfterSeconds: retrySec });
        }
      }
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    const started = req.metricsStart;
    if (!started) return;
    const finished = process.hrtime.bigint();
    const durationSeconds = Number(finished - started) / 1_000_000_000;
    const route = resolveRoute(req);
    const method = req.method ?? 'GET';
    metrics.requests.duration.observe({ method, route }, durationSeconds);
    metrics.requests.counter.inc({ method, route, status: String(reply.statusCode ?? 200) });
    const statusCode = reply.statusCode ?? 200;
    if (statusCode >= 500) {
      metrics.requests.errors.inc({ method, route, status: String(statusCode) });
    }
    inflight = Math.max(inflight - 1, 0);
    metrics.requests.inflight.set(undefined, inflight);
    annotateTrace({ status: String(statusCode), route });
    const trace = snapshotTrace();
    endSpan(req.traceContext?.span);
    if (trace) {
      req.log.info({ trace }, 'request completed');
    }
  });

  const ensureAuthorized = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const result = verifyApiKey(config.apiKey, (req as any).headers);
    if (result.authorized) {
      req.imageVcPrincipal = result.principal;
      return true;
    }

    const route = req.routeOptions.url ?? req.url ?? 'unknown';
    const method = req.method ?? 'GET';
    metrics.requests.unauthorized.inc({ method, route, reason: result.reason });
    annotateTrace({ error: result.reason === 'missing' ? 'api_key_missing' : 'api_key_invalid' });
    reply.header('WWW-Authenticate', 'Bearer realm="ImageVC"');
    reply.status(401).send({ error: 'unauthorized', message: result.message });
    return false;
  };

  const ensureLegacyRouteAvailable = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> => {
    if (!ensureAuthorized(req, reply)) return;
    ensureLegacyPlanRenderingEnabled(config.legacyPlanRendering, req, reply);
  };

  app.get('/healthz', async () => {
    const extensions = await extensionHost.gatherHealth();
    return {
      ok: extensions.every((report) => report.status !== 'error'),
      extensions,
      telemetry: { enabled: config.telemetry.enabled },
      persistence: getPersistenceStatus(),
    };
  });

  app.get('/livez', async () => {
    const extensions = await extensionHost.gatherHealth();
    return {
      ok: planRegistry.size <= planRegistry.capacity,
      cacheEntries: planRegistry.size,
      extensions,
      persistence: getPersistenceStatus(),
    };
  });

  app.get('/readyz', async () => {
    const extensions = await extensionHost.gatherHealth();
    return {
      ok:
        extensions.every((report) => report.status !== 'error') &&
        planRegistry.size <= planRegistry.capacity,
      ttlMs: planRegistry.ttl,
      cacheCapacity: planRegistry.capacity,
      telemetry: config.telemetry.enabled
        ? {
            enabled: true,
            endpoint: config.telemetry.endpoint,
            sampleRatio: config.telemetry.sampleRatio,
          }
        : { enabled: false },
      extensions,
      persistence: getPersistenceStatus(),
    };
  });

  app.get('/metrics', async (_req, reply) => {
    reply.header('Content-Type', 'text/plain; version=0.0.4');
    return metrics.registry.render();
  });

  app.get('/observability/diagnostics', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!ensureAuthorized(req, reply)) return;
    const extensionHealth = await extensionHost.gatherHealth();
    const diagnostics = createDiagnosticsSnapshot({
      metrics,
      planRegistry,
      extensionRegistry,
      telemetry: config.telemetry,
      sweepIntervalMs,
      extensionHealth,
      persistenceStatus: persistence?.status(),
    });
    annotateTrace({ diagnostics: 'emitted', extensionHealth: String(extensionHealth.length) });
    reply.send(diagnostics);
  });

  app.get('/observability/config', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!ensureAuthorized(req, reply)) return;
    const snapshot = createConfigDiagnosticsSnapshot({
      config: runtimeConfig,
      planRegistry,
      extensionRegistry,
      persistenceStatus: persistence?.status(),
    });
    annotateTrace({ diagnostics: 'config_emitted' });
    reply.send(snapshot);
  });

  app.get('/observability/heartbeat', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!ensureAuthorized(req, reply)) return;
    const snapshot = heartbeat.snapshot();
    annotateTrace({ diagnostics: 'heartbeat_emitted', heartbeat: snapshot.status });
    reply.send(snapshot);
  });

  app.get('/render/capabilities', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!ensureAuthorized(req, reply)) return;
    reply.send({
      verifiedPng: {
        enabled: true,
        sourceUpload: true,
        revisionRender: true,
        rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
        orientation: {
          quarterTurns: true,
          horizontalFlip: true,
          verticalFlip: true,
          interpolation: false,
        },
        crop: {
          supported: true,
          coordinateSpace: 'source-pixels',
          interpolation: false,
          minimumWidth: 1,
          minimumHeight: 1,
        },
        resize: {
          supported: true,
          algorithm: 'nearest-center-v1',
          maxEdge: 16_384,
          maxPixels: 67_108_864,
        },
        levels: {
          supported: true,
          inputRange: [0, 255],
          outputRange: [0, 255],
          rounding: 'integer-half-up-v1',
        },
        channelGains: {
          supported: true,
          minimumPercent: 0,
          maximumPercent: 400,
          rounding: 'integer-half-up-v1',
        },
        maxSourceBytes: SERVER_MAX_SOURCE_BYTES,
        maxPixels: SERVER_MAX_PNG_PIXELS,
      },
      legacyPlanRendering: config.legacyPlanRendering,
      authorization: {
        mode: config.apiKey.mode,
        tenantScopedStorage: true,
      },
      formats: {
        verifiedSource: ['image/png'],
        legacyManifestTargets: config.legacyPlanRendering.enabled
          ? ['png', 'jpeg', 'webp', 'avif']
          : [],
      },
    });
  });

  app.get(
    '/render/plans',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const query = req.query as { planHash?: string };
      const planHash = query.planHash?.trim();

      if (planHash) {
        const inspection = planRegistry.inspect(planHash);
        if (!inspection) {
          metrics.cache.inspections.inc({ mode: 'single', result: 'miss' });
          annotateTrace({ error: 'plan_not_found', planHash });
          reply.status(404).send({ error: 'plan_not_found', planHash });
          return;
        }
        metrics.cache.inspections.inc({ mode: 'single', result: 'hit' });
        annotateTrace({ planHash, cache: 'inspect_single' });
        reply.send({ entry: inspection, snapshot: planRegistry.snapshot() });
        return;
      }

      const entries = planRegistry.list();
      metrics.cache.inspections.inc({ mode: 'list', result: 'ok' });
      annotateTrace({ cacheEntries: String(entries.length), cache: 'inspect_all' });
      reply.send({ entries, snapshot: planRegistry.snapshot() });
    },
  );

  app.get(
    '/render/plans/:planHash',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { planHash } = (req as any).params as { planHash: string };
      const inspection = planRegistry.inspect(planHash);
      if (!inspection) {
        metrics.cache.inspections.inc({ mode: 'single', result: 'miss' });
        annotateTrace({ error: 'plan_not_found', planHash });
        reply.status(404).send({ error: 'plan_not_found', planHash });
        return;
      }
      metrics.cache.inspections.inc({ mode: 'single', result: 'hit' });
      annotateTrace({ planHash, cache: 'inspect_single' });
      reply.send({ entry: inspection, snapshot: planRegistry.snapshot() });
    },
  );

  app.post(
    '/render/plans/:planHash/refresh',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { planHash } = (req as any).params as { planHash: string };
      const inspection = planRegistry.refresh(planHash);
      if (!inspection) {
        annotateTrace({ error: 'plan_not_found', planHash });
        reply.status(404).send({ error: 'plan_not_found', planHash });
        return;
      }
      annotateTrace({ planHash, cache: 'refresh_manual' });
      reply.send({ entry: inspection, snapshot: planRegistry.snapshot() });
    },
  );

  app.delete(
    '/render/plans/:planHash',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { planHash } = (req as any).params as { planHash?: string };
      const normalized = planHash?.trim();
      if (!normalized) {
        reply.status(400).send({ error: 'planHash_required' });
        annotateTrace({ error: 'planHash_required' });
        return;
      }

      const inspection = planRegistry.inspect(normalized);
      if (!inspection) {
        annotateTrace({ error: 'plan_not_found', planHash: normalized, cache: 'evict_manual' });
        reply.status(404).send({ error: 'plan_not_found', planHash: normalized });
        return;
      }

      if (!planRegistry.delete(normalized)) {
        annotateTrace({ error: 'plan_not_found', planHash: normalized, cache: 'evict_manual' });
        reply.status(404).send({ error: 'plan_not_found', planHash: normalized });
        return;
      }

      annotateTrace({ planHash: normalized, cache: 'evict_manual' });
      reply.send({ ok: true, planHash: normalized, snapshot: planRegistry.snapshot() });
    },
  );

  app.post(
    '/render/plans/persistence/flush',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!persistence) {
        annotateTrace({ error: 'persistence_disabled' });
        reply.status(404).send({ error: 'persistence_disabled' });
        return;
      }

      const before = sanitizePlanRegistryPersistenceStatus(persistence.status());
      try {
        await persistence.flushNow();
      } catch (err) {
        req.log.error({ error: sanitizePersistenceError(err) }, 'manual persistence flush failed');
        annotateTrace({ error: 'persistence_flush_failed' });
        reply.status(500).send({
          error: 'persistence_flush_failed',
          message: PLAN_CACHE_PERSISTENCE_FAILURE_MESSAGE,
        });
        return;
      }

      const after = sanitizePlanRegistryPersistenceStatus(persistence.status());
      annotateTrace({
        persistence: 'flush_manual',
        entries: String(after.lastSnapshotEntryCount ?? 0),
      });
      reply.send({
        ok: true,
        before,
        after,
        snapshot: planRegistry.snapshot(),
      });
    },
  );

  app.post(
    '/render',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const body = req.body as { manifest?: unknown; target?: unknown };
        if (!body?.manifest) {
          reply.status(400).send({ error: 'manifest_required' });
          annotateTrace({ error: 'manifest_required' });
          return;
        }
        const manifestResult = safeParseManifest(body.manifest);
        if (!manifestResult.success) {
          annotateTrace({ error: 'invalid_manifest' });
          return sendValidationFailure(reply, 'invalid_manifest', manifestResult.error);
        }

        let target: RenderTarget;
        try {
          target = resolveRenderTarget(manifestResult.data, body.target);
        } catch (err) {
          if (isValidationError(err)) {
            annotateTrace({ error: 'invalid_target' });
            return sendValidationFailure(reply, 'invalid_target', err);
          }
          throw err;
        }

        const plan = compile(manifestResult.data);
        await renderer.warm(plan, target);
        planRegistry.set(plan, target);
        const event: any = {
          manifest: manifestResult.data,
          planHash: plan.hash,
          target,
        };
        if (req.traceContext?.span) {
          event.span = req.traceContext.span;
        }
        extensionHost.emitPlanCached(event);
        reply.send({
          planHash: plan.hash,
          target,
          tiles: {
            template: '/render/tile?planHash={planHash}&x={x}&y={y}&mip={mip}',
          },
          assemble: `/render/assemble?planHash=${plan.hash}`,
        });
      } catch (err) {
        req.log.error({ err }, 'render request failed');
        annotateTrace({ error: 'render_failure' });
        extensionHost.emitRequestError({
          route: resolveRoute(req),
          method: req.method ?? 'POST',
          statusCode: 500,
          error: err instanceof Error ? err : new Error(String(err)),
          ...(req.traceContext?.span && { span: req.traceContext.span }),
        });
        reply.status(500).send({ error: 'render_failure', message: (err as Error).message });
      }
    },
  );

  app.get(
    '/render/tile',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const query = req.query as Record<string, string>;
        const planContext = resolveCachedPlanEntry(planRegistry, query.planHash, reply);
        if (!planContext) return;
        const { planHash, entry } = planContext;
        let tile: TileKey;
        try {
          tile = normalizeTileKey({ x: query.x, y: query.y, mip: query.mip });
        } catch (err) {
          if (isValidationError(err)) {
            annotateTrace({ error: 'invalid_tile' });
            return sendValidationFailure(reply, 'invalid_tile', err);
          }
          throw err;
        }
        const renderStarted = process.hrtime.bigint();
        const bytes = await renderer.render(entry.plan, entry.target, tile);
        const durationMs = Number(process.hrtime.bigint() - renderStarted) / 1_000_000;
        reply.header('Content-Type', 'application/octet-stream');
        annotateTrace({ tile: `${tile.mip}:${tile.x}:${tile.y}`, planHash });
        extensionHost.emitTileServed({
          planHash,
          tile,
          target: entry.target,
          durationMs,
          ...(req.traceContext?.span && { span: req.traceContext.span }),
        });
        reply.send(Buffer.from(bytes));
      } catch (err) {
        req.log.error({ err }, 'tile render request failed');
        annotateTrace({ error: 'render_failure' });
        extensionHost.emitRequestError({
          route: resolveRoute(req),
          method: req.method ?? 'GET',
          statusCode: 500,
          error: err instanceof Error ? err : new Error(String(err)),
          ...(req.traceContext?.span && { span: req.traceContext.span }),
        });
        reply.status(500).send({ error: 'render_failure', message: (err as Error).message });
      }
    },
  );

  app.get(
    '/render/assemble',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const query = req.query as Record<string, string>;
        const planContext = resolveCachedPlanEntry(planRegistry, query.planHash, reply);
        if (!planContext) return;
        const { planHash, entry } = planContext;
        const renderStarted = process.hrtime.bigint();
        const bytes = await renderer.assemble(entry.plan, entry.target);
        const durationMs = Number(process.hrtime.bigint() - renderStarted) / 1_000_000;
        reply.header('Content-Type', 'application/octet-stream');
        annotateTrace({ planHash });
        extensionHost.emitAssembleServed({
          planHash,
          target: entry.target,
          durationMs,
          ...(req.traceContext?.span && { span: req.traceContext.span }),
        });
        reply.send(Buffer.from(bytes));
      } catch (err) {
        req.log.error({ err }, 'assemble request failed');
        annotateTrace({ error: 'assemble_failure' });
        extensionHost.emitRequestError({
          route: resolveRoute(req),
          method: req.method ?? 'GET',
          statusCode: 500,
          error: err instanceof Error ? err : new Error(String(err)),
          ...(req.traceContext?.span && { span: req.traceContext.span }),
        });
        reply.status(500).send({ error: 'assemble_failure', message: (err as Error).message });
      }
    },
  );

  app.post(
    '/merge',
    { onRequest: ensureLegacyRouteAvailable },
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const body = req.body as { base?: unknown; ours?: unknown; theirs?: unknown };
        if (!body?.base || !body?.ours || !body?.theirs) {
          reply.status(400).send({
            error: 'manifest_triplet_required',
            message: 'base, ours and theirs manifests are required',
          });
          annotateTrace({ error: 'manifest_triplet_required' });
          return;
        }

        const parsed = [body.base, body.ours, body.theirs].map((manifest) =>
          safeParseManifest(manifest),
        );
        const failures = parsed.filter(
          (result): result is { success: false; error: ValidationError } => !result.success,
        );
        if (failures.length > 0) {
          annotateTrace({ error: 'invalid_manifest' });
          return sendValidationFailure(reply, 'invalid_manifest', failures[0]!.error);
        }

        const [baseResult, oursResult, theirsResult] = parsed as [
          ManifestParseSuccess<Manifest>,
          ManifestParseSuccess<Manifest>,
          ManifestParseSuccess<Manifest>,
        ];

        const result = mergeManifests(baseResult.data, oursResult.data, theirsResult.data);
        reply.send(result);
      } catch (err) {
        req.log.error({ err }, 'merge request failed');
        annotateTrace({ error: 'merge_failure' });
        extensionHost.emitRequestError({
          route: resolveRoute(req),
          method: req.method ?? 'POST',
          statusCode: 500,
          error: err instanceof Error ? err : new Error(String(err)),
          ...(req.traceContext?.span && { span: req.traceContext.span }),
        });
        reply.status(500).send({ error: 'merge_failure', message: (err as Error).message });
      }
    },
  );

  const resolveRoute = (req: FastifyRequest): string =>
    req.routeOptions.url ?? req.url ?? 'unknown';

  registerVerifiedRenderRoutes(app, {
    resolveTenantRenderContext: tenantRenderContextResolver,
    ensureAuthorized,
    maxPixels: SERVER_MAX_PNG_PIXELS,
    observer: {
      onUpload: (result, reason) => {
        metrics.verifiedRender.uploads.inc({ result, reason: reason ?? 'none' });
      },
      onRender: (result, reason) => {
        metrics.verifiedRender.renders.inc({ result, reason: reason ?? 'none' });
      },
    },
  });

  let initialized = false;
  let started = false;

  const initialize = async () => {
    if (initialized) return;
    if (persistence) {
      try {
        await persistence.restore();
        syncCacheEntriesGauge();
      } catch (restoreError) {
        app.log.warn(
          { error: sanitizePersistenceError(restoreError) },
          'plan cache snapshot restore failed',
        );
      }
    }
    try {
      await bootstrapTelemetry(config.telemetry, app.log as any);
    } catch (telemetryError) {
      app.log.warn({ err: telemetryError }, 'telemetry bootstrap failed');
    }
    await extensionHost.registerAll();
    initialized = true;
  };

  const start = async () => {
    if (started) return;
    await initialize();
    try {
      await app.listen({ port: config.port, host: config.host });
      started = true;
    } catch (err) {
      await performCleanup();
      throw err;
    }
  };

  const stop = async () => {
    if (started) {
      await (app as any).close();
    } else {
      await performCleanup();
    }
  };

  return {
    app,
    config: runtimeConfig,
    metrics,
    heartbeat,
    planRegistry,
    persistence,
    extensionHost,
    blobStore,
    pngBitmapRenderer,
    tenantRenderContextResolver,
    initialize,
    start,
    stop,
  };
};

const resolveCachedPlanEntry = (
  planRegistry: PlanRegistry,
  planHashInput: string | undefined,
  reply: FastifyReply,
): { planHash: string; entry: StoredPlan } | undefined => {
  const planHash = planHashInput?.trim();
  if (!planHash) {
    reply.status(400).send({ error: 'planHash_required' });
    annotateTrace({ error: 'planHash_required' });
    return undefined;
  }
  const entry = planRegistry.get(planHash);
  if (!entry) {
    reply.status(404).send({ error: 'plan_not_found' });
    annotateTrace({ error: 'plan_not_found', planHash });
    return undefined;
  }
  return { planHash, entry };
};

const isValidationError = (value: unknown): value is ValidationError =>
  Boolean(
    value && typeof value === 'object' && Array.isArray((value as { issues?: unknown }).issues),
  );

const sendValidationFailure = (reply: FastifyReply, error: string, details: ValidationError) => {
  reply.status(400).send({ error, details: formatValidationErrors(details) });
};
