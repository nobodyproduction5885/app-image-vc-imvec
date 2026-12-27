import { afterEach, describe, expect, it } from 'vitest';

import {
  resolveTelemetryConfig,
  setActiveTelemetry,
  startRequestSpan,
  type ActiveTelemetry,
} from '../src/observability/telemetry';

describe('telemetry config', () => {
  afterEach(() => {
    setActiveTelemetry(undefined);
  });

  it('disables telemetry when no endpoint is provided', () => {
    const config = resolveTelemetryConfig({});
    expect(config.enabled).toBe(false);
    expect(config.endpoint).toBeUndefined();
  });

  it('clamps sample ratios to between 0 and 1', () => {
    const config = resolveTelemetryConfig({
      IMAGEVC_OTEL_SAMPLE_RATIO: '2',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel',
    });
    expect(config.sampleRatio).toBe(1);
    const zeroConfig = resolveTelemetryConfig({
      IMAGEVC_OTEL_SAMPLE_RATIO: '-1',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otel',
    });
    expect(zeroConfig.sampleRatio).toBe(0);
  });

  it('returns undefined spans when telemetry is inactive', () => {
    setActiveTelemetry(undefined);
    const span = startRequestSpan({ name: 'unit-test' });
    expect(span).toBeUndefined();
  });

  it('supports manual telemetry injection for unit tests', () => {
    const fakeSpan = {
      setAttribute: () => undefined,
      spanContext: () => ({ traceId: 'trace', spanId: 'span' }),
      end: () => undefined,
    };
    const fakeTelemetry: ActiveTelemetry = {
      tracer: {
        startSpan: () => fakeSpan as never,
        startActiveSpan: (_name: string, _options: unknown, callback: (span: unknown) => unknown) =>
          callback(fakeSpan),
      } as never,
      shutdown: async () => undefined,
    };
    setActiveTelemetry(fakeTelemetry);
    const span = startRequestSpan({ name: 'unit-test' });
    expect(span?.spanContext().traceId).toBe('trace');
  });
});
