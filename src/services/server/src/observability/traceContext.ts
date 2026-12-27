import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import type { Span } from '@opentelemetry/api';

import { annotateSpan } from './telemetry.js';

export interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  startTime: bigint;
  attributes: Record<string, string>;
  span: Span | undefined;
}

const store = new AsyncLocalStorage<TraceContext>();

/**
 * Build a trace context suitable for attaching to Fastify requests or background jobs.
 */
export const createTraceContext = (
  overrides: Partial<Omit<TraceContext, 'startTime' | 'attributes'>> & {
    attributes?: Record<string, string>;
  } = {},
): TraceContext => ({
  traceId: overrides.traceId ?? randomUUID(),
  spanId: overrides.spanId ?? randomUUID().replace(/-/g, '').slice(0, 16),
  startTime: process.hrtime.bigint(),
  attributes: { ...overrides.attributes },
  span: overrides.span,
});

/**
 * Execute a function with a trace context bound to AsyncLocalStorage.
 */
export const runWithTrace = async <T>(
  context: TraceContext,
  fn: () => Promise<T> | T,
): Promise<T> => {
  return store.run(context, fn);
};

/**
 * Set the active trace context for the current async call chain.
 */
export const enterTraceContext = (context: TraceContext): void => {
  store.enterWith(context);
};

/** Retrieve the active trace context if one is bound. */
export const getActiveTrace = (): TraceContext | undefined => store.getStore();

/** Merge additional attributes into the active trace context and span. */
export const annotateTrace = (attributes: Record<string, string>): void => {
  const context = store.getStore();
  if (!context) return;
  context.attributes = { ...context.attributes, ...attributes };
  annotateSpan(context.span, attributes);
};

/** Capture a serializable snapshot of the active trace context. */
export const snapshotTrace = () => {
  const context = store.getStore();
  if (!context) return undefined;
  const duration = Number(process.hrtime.bigint() - context.startTime) / 1_000_000_000;
  return {
    traceId: context.traceId,
    spanId: context.spanId,
    durationSeconds: duration,
    attributes: { ...context.attributes },
  };
};
