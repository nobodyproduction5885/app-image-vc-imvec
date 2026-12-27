import type { Logger } from 'pino';
import {
  diag,
  DiagConsoleLogger,
  DiagLogLevel,
  trace,
  type Span,
  type Tracer,
} from '@opentelemetry/api';

export interface TelemetryConfig {
  readonly enabled: boolean;
  readonly endpoint?: string;
  readonly serviceName: string;
  readonly sampleRatio: number;
  readonly flushIntervalMs: number;
  readonly timeoutMs: number;
  readonly debug: boolean;
}

export interface ActiveTelemetry {
  readonly tracer: Tracer;
  shutdown(): Promise<void>;
}

let activeTelemetry: ActiveTelemetry | undefined;

/**
 * Normalize telemetry configuration from environment variables.
 */
export const resolveTelemetryConfig = (env: NodeJS.ProcessEnv): TelemetryConfig => {
  const endpoint =
    env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim() || env.IMAGEVC_OTEL_EXPORTER_ENDPOINT?.trim();
  const enabled = endpoint !== undefined && endpoint.length > 0;
  const serviceName = env.OTEL_SERVICE_NAME?.trim() || 'imagevc-server';
  const sampleRatio = (() => {
    const raw = env.IMAGEVC_OTEL_SAMPLE_RATIO ?? '1';
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return 1;
    return Math.min(Math.max(parsed, 0), 1);
  })();
  const flushIntervalMs = (() => {
    const raw = env.IMAGEVC_OTEL_FLUSH_INTERVAL_MS ?? '5000';
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 5000;
  })();
  const timeoutMs = (() => {
    const raw = env.IMAGEVC_OTEL_TIMEOUT_MS ?? '30000';
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 30000;
  })();
  const debug = env.IMAGEVC_OTEL_DEBUG === 'true';

  return {
    enabled,
    ...(endpoint === undefined ? {} : { endpoint }),
    serviceName,
    sampleRatio,
    flushIntervalMs,
    timeoutMs,
    debug,
  };
};

/** Retrieve the currently active telemetry instance if one is bootstrapped. */
export const getActiveTelemetry = (): ActiveTelemetry | undefined => activeTelemetry;

/** Assign or clear the global telemetry instance. */
export const setActiveTelemetry = (telemetry: ActiveTelemetry | undefined): void => {
  activeTelemetry = telemetry;
};

/**
 * Initialize OpenTelemetry exporters and tracer providers when telemetry is enabled.
 */
export const bootstrapTelemetry = async (
  config: TelemetryConfig,
  logger: Logger,
): Promise<ActiveTelemetry | undefined> => {
  if (!config.enabled || !config.endpoint) {
    return undefined;
  }

  diag.setLogger(new DiagConsoleLogger(), config.debug ? DiagLogLevel.DEBUG : DiagLogLevel.ERROR);

  const [
    { NodeTracerProvider },
    { BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler },
    { OTLPTraceExporter },
    { resourceFromAttributes },
    { SemanticResourceAttributes },
  ] = await Promise.all([
    import('@opentelemetry/sdk-trace-node'),
    import('@opentelemetry/sdk-trace-base'),
    import('@opentelemetry/exporter-trace-otlp-http'),
    import('@opentelemetry/resources'),
    import('@opentelemetry/semantic-conventions'),
  ]);

  const exporter = new OTLPTraceExporter({ url: config.endpoint, timeoutMillis: config.timeoutMs });
  const spanProcessor = new BatchSpanProcessor(exporter, {
    maxExportBatchSize: 128,
    maxQueueSize: 2048,
    scheduledDelayMillis: config.flushIntervalMs,
  });
  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [SemanticResourceAttributes.SERVICE_NAME]: config.serviceName,
    }),
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(config.sampleRatio),
    }),
    spanProcessors: [spanProcessor],
  });

  provider.register();

  const tracer = provider.getTracer('imagevc-server');
  const telemetry: ActiveTelemetry = {
    tracer,
    shutdown: () => provider.shutdown(),
  };
  setActiveTelemetry(telemetry);
  logger.info(
    {
      telemetry: {
        exporter: 'otlp-http',
        endpoint: config.endpoint,
        sampleRatio: config.sampleRatio,
      },
    },
    'telemetry initialized',
  );
  return telemetry;
};

/** Gracefully shut down the active telemetry exporter, logging failures. */
export const shutdownTelemetry = async (logger: Logger): Promise<void> => {
  const telemetry = getActiveTelemetry();
  if (!telemetry) return;
  try {
    await telemetry.shutdown();
    logger.info('telemetry shutdown complete');
  } catch (err) {
    logger.warn({ err }, 'failed to shutdown telemetry');
  } finally {
    setActiveTelemetry(undefined);
  }
};

export interface SpanOptions {
  readonly name: string;
  readonly attributes?: Record<string, string | number | boolean>;
}

/** Start a span for an HTTP request if telemetry is active. */
export const startRequestSpan = (options: SpanOptions): Span | undefined => {
  const telemetry = getActiveTelemetry();
  if (!telemetry) return undefined;
  return telemetry.tracer.startSpan(options.name, {
    ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
  });
};

/** Execute a function within an active span, recording exceptions automatically. */
export const runWithSpan = async <T>(
  options: SpanOptions,
  fn: (span: Span | undefined) => Promise<T> | T,
): Promise<T> => {
  const telemetry = getActiveTelemetry();
  if (!telemetry) {
    return fn(undefined);
  }
  return (await telemetry.tracer.startActiveSpan(
    options.name,
    {
      ...(options.attributes === undefined ? {} : { attributes: options.attributes }),
    },
    async (span) => {
      try {
        return await fn(span);
      } catch (error) {
        span.recordException(error as Error);
        throw error;
      } finally {
        span.end();
      }
    },
  )) as T;
};

/** Merge additional attributes onto an existing span. */
export const annotateSpan = (
  span: Span | undefined,
  attributes: Record<string, string | number | boolean>,
): void => {
  if (!span) return;
  span.setAttributes(attributes);
};

/** Safely end a span if telemetry is active. */
export const endSpan = (span: Span | undefined): void => {
  if (!span) return;
  span.end();
};

/** Fetch the default tracer used across the server. */
export const getTracer = (): Tracer => trace.getTracer('imagevc-server');
