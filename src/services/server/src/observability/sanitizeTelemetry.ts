import type { TelemetryConfig } from './telemetry.js';

export interface SanitizedTelemetryConfig {
  readonly enabled: boolean;
  readonly endpoint?: string;
  readonly sampleRatio: number;
  readonly flushIntervalMs: number;
  readonly timeoutMs: number;
  readonly debug: boolean;
}

export const sanitizeTelemetryConfig = (telemetry: TelemetryConfig): SanitizedTelemetryConfig => {
  const endpoint = sanitizeEndpoint(telemetry.endpoint);
  return {
    enabled: telemetry.enabled,
    ...(endpoint === undefined ? {} : { endpoint }),
    sampleRatio: telemetry.sampleRatio,
    flushIntervalMs: telemetry.flushIntervalMs,
    timeoutMs: telemetry.timeoutMs,
    debug: telemetry.debug,
  };
};

const sanitizeEndpoint = (endpoint: string | undefined): string | undefined => {
  if (!endpoint) return undefined;
  try {
    const url = new URL(endpoint);
    url.username = '';
    url.password = '';
    return url.toString();
  } catch (err) {
    return endpoint.replace(/:[^:@/]+@/, ':***@');
  }
};
