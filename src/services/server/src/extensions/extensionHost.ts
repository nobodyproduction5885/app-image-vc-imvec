import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { Span } from '@opentelemetry/api';
import type { Manifest, RenderTarget, TileKey } from '@imagevc/engine';

import type { ServerMetrics } from '../metrics.js';
import type { PlanRegistry } from '../planRegistry.js';
import type { ServerHeartbeat } from '../observability/heartbeat.js';

export interface ExtensionContext {
  readonly app: FastifyInstance;
  readonly logger: Logger;
  readonly metrics: ServerMetrics;
  readonly planRegistry: PlanRegistry;
  readonly heartbeat: ServerHeartbeat;
}

export interface ExtensionHealthReport {
  readonly name: string;
  readonly status: 'ok' | 'degraded' | 'error';
  readonly detail?: string;
}

export interface PlanCachedEvent {
  readonly manifest: Manifest;
  readonly planHash: string;
  readonly target: RenderTarget;
  readonly span?: Span;
}

export interface TileServedEvent {
  readonly planHash: string;
  readonly tile: TileKey;
  readonly target: RenderTarget;
  readonly durationMs: number;
  readonly span?: Span;
}

export interface AssembleServedEvent {
  readonly planHash: string;
  readonly target: RenderTarget;
  readonly durationMs: number;
  readonly span?: Span;
}

export interface RequestErrorEvent {
  readonly route: string;
  readonly method: string;
  readonly statusCode: number;
  readonly error: Error;
  readonly span?: Span;
}

export interface ServerExtension {
  readonly name: string;
  register?(context: ExtensionContext): Promise<void> | void;
  onPlanCached?(context: ExtensionContext, event: PlanCachedEvent): Promise<void> | void;
  onTileServed?(context: ExtensionContext, event: TileServedEvent): Promise<void> | void;
  onAssembleServed?(context: ExtensionContext, event: AssembleServedEvent): Promise<void> | void;
  onRequestError?(context: ExtensionContext, event: RequestErrorEvent): Promise<void> | void;
  reportHealth?(): Promise<ExtensionHealthReport> | ExtensionHealthReport;
  shutdown?(): Promise<void> | void;
}

interface ExtensionLifecycleObserver {
  onExtensionEvent(event: string, extension: string, outcome: 'ok' | 'error'): void;
}

/**
 * Coordinates lifecycle hooks for renderer extensions loaded from the extension registry.
 */
export class ExtensionHost {
  private readonly context: ExtensionContext;
  private readonly extensions: ServerExtension[];
  private readonly observer: ExtensionLifecycleObserver | undefined;

  constructor(
    context: ExtensionContext,
    extensions: ServerExtension[],
    options: { observer?: ExtensionLifecycleObserver } = {},
  ) {
    this.context = context;
    this.extensions = extensions;
    this.observer = options.observer;
    this.context.metrics.extensions.active.set(undefined, extensions.length);
  }

  /** Register every extension, capturing errors and updating metrics. */
  async registerAll(): Promise<void> {
    for (const extension of this.extensions) {
      try {
        this.context.logger.info({ extension: extension.name }, 'registering server extension');
        await extension.register?.(this.context);
      } catch (err) {
        this.context.logger.error(
          { err, extension: extension.name },
          'failed to register server extension',
        );
        this.context.metrics.extensions.failures.inc({
          extension: extension.name,
          stage: 'register',
        });
      }
    }
  }

  /** Notify extensions that a render plan was cached. */
  emitPlanCached(event: PlanCachedEvent): void {
    this.emit('plan', event, (extension, payload) =>
      extension.onPlanCached?.(this.context, payload),
    );
  }

  /** Notify extensions that a tile request completed. */
  emitTileServed(event: TileServedEvent): void {
    this.emit('tile', event, (extension, payload) =>
      extension.onTileServed?.(this.context, payload),
    );
  }

  /** Notify extensions that an assemble request completed. */
  emitAssembleServed(event: AssembleServedEvent): void {
    this.emit('assemble', event, (extension, payload) =>
      extension.onAssembleServed?.(this.context, payload),
    );
  }

  /** Notify extensions that a request failed with an error. */
  emitRequestError(event: RequestErrorEvent): void {
    this.emit('error', event, (extension, payload) =>
      extension.onRequestError?.(this.context, payload),
    );
  }

  /** Gather health reports from every extension, updating Prometheus gauges. */
  async gatherHealth(): Promise<ExtensionHealthReport[]> {
    const reports: ExtensionHealthReport[] = [];
    for (const extension of this.extensions) {
      if (!extension.reportHealth) {
        this.context.metrics.extensions.health.set({ extension: extension.name }, 1);
        continue;
      }
      try {
        const report = await extension.reportHealth();
        reports.push(report);
        this.context.metrics.extensions.health.set(
          { extension: extension.name },
          this.healthScore(report.status),
        );
      } catch (err) {
        this.context.logger.warn(
          { err, extension: extension.name },
          'extension health check failed',
        );
        reports.push({ name: extension.name, status: 'error', detail: (err as Error).message });
        this.context.metrics.extensions.failures.inc({
          extension: extension.name,
          stage: 'health',
        });
        this.context.metrics.extensions.health.set({ extension: extension.name }, 0);
      }
    }
    return reports;
  }

  /** Invoke shutdown hooks for all extensions, surfacing metrics on failure. */
  async shutdown(): Promise<void> {
    for (const extension of this.extensions) {
      if (!extension.shutdown) continue;
      try {
        await extension.shutdown();
      } catch (err) {
        this.context.logger.warn({ err, extension: extension.name }, 'extension shutdown failed');
        this.context.metrics.extensions.failures.inc({
          extension: extension.name,
          stage: 'shutdown',
        });
      }
    }
  }

  private emit<T>(
    event: string,
    payload: T,
    invoke: (extension: ServerExtension, payload: T) => Promise<void> | void,
  ): void {
    const observedAt = Date.now() / 1000;
    this.context.metrics.extensions.heartbeat.set({ event }, observedAt);
    for (const extension of this.extensions) {
      const started = process.hrtime.bigint();
      try {
        const result = invoke(extension, payload);
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          void (result as Promise<unknown>).then(
            () => this.finalizeInvocation(extension.name, event, started, 'ok'),
            (err) => this.finalizeInvocation(extension.name, event, started, 'error', err),
          );
        } else {
          this.finalizeInvocation(extension.name, event, started, 'ok');
        }
      } catch (err) {
        this.finalizeInvocation(extension.name, event, started, 'error', err);
      }
    }
    this.context.metrics.extensions.events.inc({ event });
  }

  private finalizeInvocation(
    name: string,
    event: string,
    started: bigint,
    outcome: 'ok' | 'error',
    error?: unknown,
  ): void {
    this.context.metrics.extensions.invocations.inc({ extension: name, event });
    this.recordLatency(name, event, started);
    this.observer?.onExtensionEvent(event, name, outcome);
    if (error) {
      this.logInvocationFailure(name, event, error);
    }
  }

  private recordLatency(name: string, event: string, started: bigint): void {
    const finished = process.hrtime.bigint();
    const durationSeconds = Number(finished - started) / 1_000_000_000;
    this.context.metrics.extensions.latency.observe({ extension: name, event }, durationSeconds);
  }

  private healthScore(status: 'ok' | 'degraded' | 'error'): number {
    switch (status) {
      case 'ok':
        return 1;
      case 'degraded':
        return 0.5;
      default:
        return 0;
    }
  }

  private logInvocationFailure(name: string, event: string, error: unknown): void {
    this.context.logger.error({ err: error, extension: name, event }, 'extension hook failed');
    this.context.metrics.extensions.failures.inc({ extension: name, stage: event });
  }
}
