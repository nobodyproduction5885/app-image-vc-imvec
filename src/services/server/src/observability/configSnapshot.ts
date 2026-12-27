import type { ApiKeyConfig } from '../auth.js';
import type { BlobStorageConfig, HttpLoggingConfig, LegacyPlanRenderingConfig } from '../config.js';
import type { ExtensionRegistry } from '../extensions/registry.js';
import type { PlanCacheOptions } from '../planCacheConfig.js';
import type { PlanRegistry } from '../planRegistry.js';
import {
  sanitizePlanRegistryPersistenceStatus,
  type PlanRegistryPersistenceStatus,
  type SanitizedPlanRegistryPersistenceStatus,
} from '../planRegistryPersistence.js';
import type { TelemetryConfig } from './telemetry.js';
import { sanitizeTelemetryConfig, type SanitizedTelemetryConfig } from './sanitizeTelemetry.js';
import type { HeartbeatConfig } from './heartbeatConfig.js';

interface ConfigDiagnosticsContext {
  readonly config: {
    readonly host: string;
    readonly port: number;
    readonly sweepIntervalMs: number;
    readonly httpLogging: HttpLoggingConfig;
    readonly blobStorage: BlobStorageConfig;
    readonly legacyPlanRendering: LegacyPlanRenderingConfig;
    readonly planCache: PlanCacheOptions;
    readonly telemetry: TelemetryConfig;
    readonly apiKey: ApiKeyConfig;
    readonly heartbeat: HeartbeatConfig;
  };
  readonly planRegistry: PlanRegistry;
  readonly extensionRegistry: ExtensionRegistry;
  readonly persistenceStatus: PlanRegistryPersistenceStatus | undefined;
}

export interface ConfigDiagnosticsSnapshot {
  readonly timestamp: string;
  readonly server: {
    readonly host: string;
    readonly port: number;
    readonly sweepIntervalMs: number;
    readonly httpLogging: HttpLoggingConfig;
  };
  readonly planCache: {
    readonly summary: ReturnType<PlanRegistry['snapshot']>;
    readonly overrides: PlanCacheOptions;
    readonly persistence: SanitizedPlanRegistryPersistenceStatus | { enabled: false };
  };
  readonly authentication: {
    readonly enabled: boolean;
    readonly mode: ApiKeyConfig['mode'];
    readonly tenantCount: number;
    readonly keyCount: number;
    readonly header: string;
  };
  readonly blobStorage: {
    readonly mode: BlobStorageConfig['mode'];
  };
  readonly tenantStorage: {
    readonly isolated: true;
    readonly mode: BlobStorageConfig['mode'];
  };
  readonly legacyPlanRendering: LegacyPlanRenderingConfig;
  readonly telemetry: SanitizedTelemetryConfig;
  readonly extensions: {
    readonly enabled: readonly string[];
    readonly manifest: ReturnType<ExtensionRegistry['manifest']>;
  };
  readonly heartbeat: HeartbeatConfig;
}

export const createConfigDiagnosticsSnapshot = (
  context: ConfigDiagnosticsContext,
): ConfigDiagnosticsSnapshot => ({
  timestamp: new Date().toISOString(),
  server: {
    host: context.config.host,
    port: context.config.port,
    sweepIntervalMs: context.config.sweepIntervalMs,
    httpLogging: context.config.httpLogging,
  },
  planCache: {
    summary: context.planRegistry.snapshot(),
    overrides: {
      ...(context.config.planCache.ttlMs === undefined
        ? {}
        : { ttlMs: context.config.planCache.ttlMs }),
      ...(context.config.planCache.maxEntries === undefined
        ? {}
        : { maxEntries: context.config.planCache.maxEntries }),
    },
    persistence:
      context.persistenceStatus === undefined
        ? { enabled: false }
        : sanitizePlanRegistryPersistenceStatus(context.persistenceStatus),
  },
  authentication: {
    enabled: context.config.apiKey.enabled,
    mode: context.config.apiKey.mode,
    tenantCount: context.config.apiKey.tenantCount,
    keyCount: context.config.apiKey.keyCount,
    header: context.config.apiKey.header,
  },
  blobStorage: {
    mode: context.config.blobStorage.mode,
  },
  tenantStorage: {
    isolated: true,
    mode: context.config.blobStorage.mode,
  },
  legacyPlanRendering: context.config.legacyPlanRendering,
  telemetry: sanitizeTelemetryConfig(context.config.telemetry),
  extensions: {
    enabled: context.extensionRegistry.enabledIds(),
    manifest: context.extensionRegistry.manifest(),
  },
  heartbeat: context.config.heartbeat,
});
