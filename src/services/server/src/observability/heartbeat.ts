import { setTimeout as delay } from 'node:timers/promises';

import type { CounterMetric, GaugeMetric } from '../metrics.js';
import type { HeartbeatConfig } from './heartbeatConfig.js';

export type HeartbeatSeverity = 'degraded' | 'stale';

export interface HeartbeatReason {
  readonly code: string;
  readonly severity: HeartbeatSeverity;
  readonly detail?: string;
}

export interface HeartbeatSnapshot {
  readonly observedAt: string;
  readonly status: 'ok' | 'degraded' | 'stale';
  readonly reasons: readonly HeartbeatReason[];
  readonly components: {
    readonly requests: {
      readonly status: 'ok' | 'degraded' | 'stale';
      readonly lastRequestAtMs: number | null;
      readonly msSinceLastRequest: number | null;
      readonly lastMethod: string | null;
      readonly lastRoute: string | null;
    };
    readonly cacheSweeps: {
      readonly status: 'ok' | 'degraded' | 'stale';
      readonly lastSweepAtMs: number | null;
      readonly msSinceLastSweep: number | null;
      readonly sweepsObserved: number;
    };
    readonly extensions: {
      readonly status: 'ok' | 'degraded' | 'stale';
      readonly lastEvents: Record<string, number>;
      readonly stale: readonly string[];
      readonly total: number;
      readonly lastErrorExtensions: readonly string[];
    };
    readonly errors: {
      readonly status: 'ok' | 'degraded' | 'stale';
      readonly lastErrorAtMs: number | null;
      readonly msSinceLastError: number | null;
      readonly lastErrorCode: string | null;
      readonly lastErrorRoute: string | null;
      readonly lastErrorMethod: string | null;
      readonly lastErrorStatus: number | null;
    };
    readonly persistence: {
      readonly status: 'ok' | 'degraded' | 'stale';
      readonly pending: boolean;
      readonly lastSuccessAtMs: number | null;
      readonly msSinceLastSuccess: number | null;
      readonly lastFailureAtMs: number | null;
      readonly msSinceLastFailure: number | null;
      readonly lastEvent: 'restored' | 'flush_success' | 'flush_failure' | null;
      readonly lastEventEntries: number | null;
      readonly lastError: string | null;
      readonly skippedExpired: number;
      readonly skippedWarmFailures: number;
    };
  };
}

export interface HeartbeatSubscription {
  readonly unsubscribe: () => void;
}

export interface MarkRequestContext {
  readonly method: string;
  readonly route: string;
}

export interface MarkErrorContext extends MarkRequestContext {
  readonly statusCode: number;
  readonly code: string;
}

export interface MarkExtensionContext {
  readonly event: string;
  readonly extension: string;
  readonly outcome: 'ok' | 'error';
}

export interface MarkSweepContext {
  readonly expiredEntries: number;
}

export interface MarkPersistenceContext {
  readonly event: 'pending' | 'restored' | 'flush_success' | 'flush_failure';
  readonly timestampMs: number;
  readonly entries?: number;
  readonly pending?: boolean;
  readonly error?: string;
  readonly skippedExpired?: number;
  readonly skippedWarmFailures?: number;
}

interface HeartbeatMetrics {
  readonly lastEvent: GaugeMetric;
  readonly status: GaugeMetric;
  readonly incidents: CounterMetric;
}

export interface ServerHeartbeat {
  markRequest(context: MarkRequestContext): void;
  markError(context: MarkErrorContext): void;
  markExtensionEvent(context: MarkExtensionContext): void;
  markCacheSweep(context: MarkSweepContext): void;
  markPersistence(context: MarkPersistenceContext): void;
  snapshot(): HeartbeatSnapshot;
  subscribe(listener: (snapshot: HeartbeatSnapshot) => void): HeartbeatSubscription;
  /**
   * Await until a degraded or stale snapshot is observed. Helpful for smoke tests
   * that need to assert behaviour over time without manual polling.
   */
  waitForIncident(options?: { timeoutMs?: number }): Promise<HeartbeatSnapshot | null>;
}

interface ExtensionState {
  lastEventAt: number;
  lastErrorAt: number | null;
}

const scoreForStatus = (status: 'ok' | 'degraded' | 'stale'): number => {
  switch (status) {
    case 'ok':
      return 1;
    case 'degraded':
      return 0.5;
    default:
      return 0;
  }
};

interface CreateHeartbeatOptions {
  readonly config: HeartbeatConfig;
  readonly metrics: HeartbeatMetrics;
  readonly clock?: () => number;
}

/**
 * Create the heartbeat tracker that records request, cache, and extension activity.
 *
 * @param options - Configuration, metrics handles, and optional clock override.
 * @returns Object that tracks events and emits structured heartbeat snapshots.
 */
export const createServerHeartbeat = (options: CreateHeartbeatOptions): ServerHeartbeat => {
  const clock = options.clock ?? Date.now;
  const config = options.config;
  const metrics = options.metrics;

  const listeners = new Set<(snapshot: HeartbeatSnapshot) => void>();
  const extensionEvents = new Map<string, ExtensionState>();
  const startedAt = clock();

  let lastRequestAt: number | null = null;
  let lastRequestMethod: string | null = null;
  let lastRequestRoute: string | null = null;
  let lastErrorAt: number | null = null;
  let lastErrorCode: string | null = null;
  let lastErrorMethod: string | null = null;
  let lastErrorRoute: string | null = null;
  let lastErrorStatus: number | null = null;
  let lastSweepAt: number | null = null;
  let sweepsObserved = 0;
  let lastSnapshot: HeartbeatSnapshot | null = null;
  let persistencePending = false;
  let lastPersistenceSuccessAt: number | null = null;
  let lastPersistenceFailureAt: number | null = null;
  let lastPersistenceEvent: 'restored' | 'flush_success' | 'flush_failure' | null = null;
  let lastPersistenceEntries: number | null = null;
  let lastPersistenceError: string | null = null;
  let lastPersistenceSkippedExpired = 0;
  let lastPersistenceSkippedWarmFailures = 0;

  const recordEvent = (component: string, timestampMs: number) => {
    metrics.lastEvent.set({ component }, timestampMs / 1000);
  };

  const downgrade = (
    current: 'ok' | 'degraded' | 'stale',
    severity: HeartbeatSeverity,
  ): 'ok' | 'degraded' | 'stale' => {
    if (severity === 'stale') return 'stale';
    if (current === 'ok') return 'degraded';
    if (current === 'degraded') return 'stale';
    return current;
  };

  const computeSnapshot = (): HeartbeatSnapshot => {
    const now = clock();
    const reasons: HeartbeatReason[] = [];

    let overall: 'ok' | 'degraded' | 'stale' = 'ok';
    let requestsStatus: 'ok' | 'degraded' | 'stale' = 'ok';
    let sweepsStatus: 'ok' | 'degraded' | 'stale' = 'ok';
    let extensionsStatus: 'ok' | 'degraded' | 'stale' = 'ok';
    let errorsStatus: 'ok' | 'degraded' | 'stale' = 'ok';

    const requestAge = lastRequestAt === null ? null : now - lastRequestAt;
    if (requestAge === null) {
      const startupAge = now - startedAt;
      if (startupAge > config.requestStaleAfterMs) {
        requestsStatus = 'degraded';
        reasons.push({
          code: 'requests_inactive',
          severity: 'degraded',
          detail: 'No requests observed since startup',
        });
        overall = downgrade(overall, 'degraded');
      }
    } else if (requestAge > config.requestStaleAfterMs) {
      const severity: HeartbeatSeverity =
        requestAge > config.requestStaleAfterMs * 2 ? 'stale' : 'degraded';
      requestsStatus = severity === 'stale' ? 'stale' : 'degraded';
      reasons.push({
        code: 'requests_stale',
        severity,
        detail: JSON.stringify({ ageMs: requestAge }),
      });
      overall = downgrade(overall, severity);
    }

    const sweepAge = lastSweepAt === null ? null : now - lastSweepAt;
    if (sweepsObserved === 0) {
      const age = now - startedAt;
      if (age > config.sweepStaleAfterMs) {
        sweepsStatus = 'degraded';
        reasons.push({
          code: 'sweeps_missing',
          severity: 'degraded',
          detail: 'No plan cache sweeps completed yet',
        });
        overall = downgrade(overall, 'degraded');
      }
    } else if (sweepAge !== null && sweepAge > config.sweepStaleAfterMs) {
      const severity: HeartbeatSeverity =
        sweepAge > config.sweepStaleAfterMs * 2 ? 'stale' : 'degraded';
      sweepsStatus = severity === 'stale' ? 'stale' : 'degraded';
      reasons.push({
        code: 'sweeps_stale',
        severity,
        detail: JSON.stringify({ ageMs: sweepAge }),
      });
      overall = downgrade(overall, severity);
    }

    const staleExtensions: string[] = [];
    const lastErrorExtensions: string[] = [];
    for (const [name, state] of extensionEvents.entries()) {
      const age = now - state.lastEventAt;
      if (age > config.extensionStaleAfterMs) {
        staleExtensions.push(name);
      }
      if (state.lastErrorAt !== null && now - state.lastErrorAt <= config.errorDecayMs) {
        lastErrorExtensions.push(name);
      }
    }

    if (extensionEvents.size === 0) {
      const age = now - startedAt;
      if (age > config.extensionStaleAfterMs) {
        extensionsStatus = 'degraded';
        reasons.push({
          code: 'extensions_idle',
          severity: 'degraded',
          detail: 'No extension events observed since startup',
        });
        overall = downgrade(overall, 'degraded');
      }
    } else if (staleExtensions.length > 0) {
      const severity: HeartbeatSeverity =
        staleExtensions.length > extensionEvents.size / 2 ? 'stale' : 'degraded';
      extensionsStatus = severity === 'stale' ? 'stale' : 'degraded';
      reasons.push({
        code: 'extensions_stale',
        severity,
        detail: JSON.stringify({ stale: staleExtensions }),
      });
      overall = downgrade(overall, severity);
    }

    if (lastErrorAt !== null && now - lastErrorAt <= config.errorDecayMs) {
      errorsStatus = 'degraded';
      reasons.push({
        code: 'recent_error',
        severity: 'degraded',
        detail: JSON.stringify({
          sinceMs: now - lastErrorAt,
          statusCode: lastErrorStatus,
          route: lastErrorRoute,
        }),
      });
      overall = downgrade(overall, 'degraded');
    }

    const persistenceSuccessAge =
      lastPersistenceSuccessAt === null ? null : now - lastPersistenceSuccessAt;
    const persistenceFailureAge =
      lastPersistenceFailureAt === null ? null : now - lastPersistenceFailureAt;

    let persistenceStatus: 'ok' | 'degraded' | 'stale' = 'ok';

    if (
      lastPersistenceFailureAt !== null &&
      (lastPersistenceSuccessAt === null || lastPersistenceFailureAt > lastPersistenceSuccessAt)
    ) {
      persistenceStatus = 'degraded';
      reasons.push({
        code: 'persistence_failed',
        severity: 'degraded',
        detail: JSON.stringify({
          sinceMs: persistenceFailureAge,
          error: lastPersistenceError,
        }),
      });
      overall = downgrade(overall, 'degraded');
    }

    if (persistenceSuccessAge === null) {
      const age = now - startedAt;
      if (age > config.persistenceStaleAfterMs) {
        persistenceStatus = 'degraded';
        reasons.push({
          code: 'persistence_missing',
          severity: 'degraded',
          detail: 'No persistence flush completed yet',
        });
        overall = downgrade(overall, 'degraded');
      }
    } else if (persistenceSuccessAge > config.persistenceStaleAfterMs) {
      const severity: HeartbeatSeverity =
        persistenceSuccessAge > config.persistenceStaleAfterMs * 2 ? 'stale' : 'degraded';
      persistenceStatus = severity === 'stale' ? 'stale' : 'degraded';
      reasons.push({
        code: 'persistence_stale',
        severity,
        detail: JSON.stringify({ ageMs: persistenceSuccessAge, pending: persistencePending }),
      });
      overall = downgrade(overall, severity);
    } else if (persistencePending && persistenceSuccessAge > config.persistenceStaleAfterMs / 2) {
      persistenceStatus = 'degraded';
      reasons.push({
        code: 'persistence_pending',
        severity: 'degraded',
        detail: JSON.stringify({ ageMs: persistenceSuccessAge }),
      });
      overall = downgrade(overall, 'degraded');
    }

    const snapshot: HeartbeatSnapshot = {
      observedAt: new Date(now).toISOString(),
      status: overall,
      reasons,
      components: {
        requests: {
          status: requestsStatus,
          lastRequestAtMs: lastRequestAt,
          msSinceLastRequest: requestAge,
          lastMethod: lastRequestMethod,
          lastRoute: lastRequestRoute,
        },
        cacheSweeps: {
          status: sweepsStatus,
          lastSweepAtMs: lastSweepAt,
          msSinceLastSweep: sweepAge,
          sweepsObserved,
        },
        extensions: {
          status: extensionsStatus,
          lastEvents: Object.fromEntries(
            [...extensionEvents.entries()].map(([name, state]) => [name, state.lastEventAt]),
          ),
          stale: staleExtensions,
          total: extensionEvents.size,
          lastErrorExtensions,
        },
        errors: {
          status: errorsStatus,
          lastErrorAtMs: lastErrorAt,
          msSinceLastError: lastErrorAt === null ? null : now - lastErrorAt,
          lastErrorCode,
          lastErrorRoute,
          lastErrorMethod,
          lastErrorStatus,
        },
        persistence: {
          status: persistenceStatus,
          pending: persistencePending,
          lastSuccessAtMs: lastPersistenceSuccessAt,
          msSinceLastSuccess: persistenceSuccessAge,
          lastFailureAtMs: lastPersistenceFailureAt,
          msSinceLastFailure: persistenceFailureAge,
          lastEvent: lastPersistenceEvent,
          lastEventEntries: lastPersistenceEntries,
          lastError: lastPersistenceError,
          skippedExpired: lastPersistenceSkippedExpired,
          skippedWarmFailures: lastPersistenceSkippedWarmFailures,
        },
      },
    } satisfies HeartbeatSnapshot;

    return snapshot;
  };

  const publishSnapshot = (notify: boolean): HeartbeatSnapshot => {
    const snapshot = computeSnapshot();
    metrics.status.set({ component: 'overall' }, scoreForStatus(snapshot.status));
    metrics.status.set(
      { component: 'requests' },
      scoreForStatus(snapshot.components.requests.status),
    );
    metrics.status.set(
      { component: 'cache_sweeps' },
      scoreForStatus(snapshot.components.cacheSweeps.status),
    );
    metrics.status.set(
      { component: 'extensions' },
      scoreForStatus(snapshot.components.extensions.status),
    );
    metrics.status.set({ component: 'errors' }, scoreForStatus(snapshot.components.errors.status));
    metrics.status.set(
      { component: 'persistence' },
      scoreForStatus(snapshot.components.persistence.status),
    );

    const previousStatus = lastSnapshot?.status;
    lastSnapshot = snapshot;
    if (notify && previousStatus !== snapshot.status) {
      if (snapshot.status !== 'ok') {
        metrics.incidents.inc({ type: 'status_change', severity: snapshot.status });
      }
      for (const listener of listeners) {
        try {
          listener(snapshot);
        } catch (err) {
          // Listener failures should not disrupt other observers.
        }
      }
    }
    return snapshot;
  };

  const snapshot = () => publishSnapshot(true);

  const markRequest = (context: MarkRequestContext) => {
    const now = clock();
    lastRequestAt = now;
    lastRequestMethod = context.method;
    lastRequestRoute = context.route;
    recordEvent('request', now);
    publishSnapshot(true);
  };

  const markError = (context: MarkErrorContext) => {
    const now = clock();
    lastErrorAt = now;
    lastErrorCode = context.code;
    lastErrorMethod = context.method;
    lastErrorRoute = context.route;
    lastErrorStatus = context.statusCode;
    recordEvent('error', now);
    metrics.incidents.inc({ type: 'request_error', severity: 'degraded' });
    publishSnapshot(true);
  };

  const markExtensionEvent = (context: MarkExtensionContext) => {
    const now = clock();
    const state = extensionEvents.get(context.extension) ?? { lastEventAt: now, lastErrorAt: null };
    state.lastEventAt = now;
    if (context.outcome === 'error') {
      state.lastErrorAt = now;
      metrics.incidents.inc({ type: 'extension_error', severity: 'degraded' });
    }
    extensionEvents.set(context.extension, state);
    recordEvent(`extension:${context.extension}`, now);
    publishSnapshot(true);
  };

  const markCacheSweep = (_context: MarkSweepContext) => {
    const now = clock();
    sweepsObserved += 1;
    lastSweepAt = now;
    recordEvent('cache_sweep', now);
    publishSnapshot(true);
  };

  const markPersistence = (context: MarkPersistenceContext) => {
    const timestamp = context.timestampMs;
    switch (context.event) {
      case 'pending':
        persistencePending = Boolean(context.pending);
        break;
      case 'flush_success':
        lastPersistenceSuccessAt = timestamp;
        lastPersistenceEvent = 'flush_success';
        lastPersistenceEntries = context.entries ?? null;
        lastPersistenceError = null;
        persistencePending = false;
        break;
      case 'flush_failure':
        lastPersistenceFailureAt = timestamp;
        lastPersistenceEvent = 'flush_failure';
        lastPersistenceError = context.error ?? null;
        persistencePending = true;
        metrics.incidents.inc({ type: 'persistence_failure', severity: 'degraded' });
        break;
      case 'restored':
        lastPersistenceSuccessAt = timestamp;
        lastPersistenceEvent = 'restored';
        lastPersistenceEntries = context.entries ?? null;
        lastPersistenceError = null;
        persistencePending = false;
        lastPersistenceSkippedExpired = context.skippedExpired ?? 0;
        lastPersistenceSkippedWarmFailures = context.skippedWarmFailures ?? 0;
        break;
    }
    recordEvent('persistence', timestamp);
    publishSnapshot(true);
  };

  const subscribe = (listener: (snapshot: HeartbeatSnapshot) => void): HeartbeatSubscription => {
    listeners.add(listener);
    if (lastSnapshot) {
      listener(lastSnapshot);
    } else {
      listener(publishSnapshot(false));
    }
    return {
      unsubscribe: () => listeners.delete(listener),
    };
  };

  const waitForIncident = async (
    options: { timeoutMs?: number } = {},
  ): Promise<HeartbeatSnapshot | null> => {
    const timeoutMs = options.timeoutMs ?? config.requestStaleAfterMs;
    const started = clock();
    while (clock() - started < timeoutMs) {
      const current = publishSnapshot(false);
      if (current.status !== 'ok') {
        return current;
      }
      const remaining = timeoutMs - (clock() - started);
      const sleepFor = Math.min(remaining, 250);
      if (sleepFor <= 0) break;
      await delay(sleepFor);
    }
    return null;
  };

  publishSnapshot(false);

  return {
    markRequest,
    markError,
    markExtensionEvent,
    markCacheSweep,
    markPersistence,
    snapshot,
    subscribe,
    waitForIncident,
  } satisfies ServerHeartbeat;
};
