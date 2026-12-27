import { timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import type { FastifyRequest } from 'fastify';

import { hasDuplicateTopLevelJsonObjectKeys } from './jsonObjectKeys.js';

type ApiKey = string & { readonly __brand: unique symbol };

declare const tenantIdBrand: unique symbol;

/** A validated, configuration-defined tenant identifier. */
export type TenantId = string & { readonly [tenantIdBrand]: 'TenantId' };

/** The tenant selected when authentication is not configured for local development. */
export const LOCAL_TENANT_ID = 'local' as TenantId;

/** The tenant used by the existing IMAGEVC_API_KEYS single-tenant configuration. */
export const DEFAULT_TENANT_ID = 'default' as TenantId;

/**
 * The maximum bytes accepted from IMAGEVC_TENANT_API_KEYS_JSON before parsing.
 * Keeping this bounded prevents environment configuration from becoming an
 * unbounded startup allocation.
 */
export const MAX_TENANT_API_KEYS_JSON_BYTES = 64 * 1024;
export const MAX_TENANTS = 1_000;
export const MAX_KEYS_PER_TENANT = 20;
export const MAX_TOTAL_API_KEYS = 5_000;
export const MAX_API_KEY_LENGTH = 512;

/** Tenant ids are stable, lower-case configuration identifiers. */
export const TENANT_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,62})$/;

export type ApiKeyAuthMode = 'local-disabled-auth' | 'legacy-single-tenant' | 'multi-tenant';

/** The only identity exposed after successful API-key authorization. */
export interface ImageVcPrincipal {
  readonly tenantId: TenantId;
  readonly authMode: ApiKeyAuthMode;
}

declare module 'fastify' {
  interface FastifyRequest {
    imageVcPrincipal?: ImageVcPrincipal;
  }
}

export interface ApiKeyConfig {
  /** Retained for existing server integrations. False only in local-disabled-auth mode. */
  readonly enabled: boolean;
  readonly header: string;
  /**
   * Retained for backwards-compatible diagnostics. Do not expose this set in
   * application responses or logs.
   */
  readonly keys: ReadonlySet<ApiKey>;
  readonly mode: ApiKeyAuthMode;
  readonly tenantCount: number;
  readonly keyCount: number;
  /** Keys partitioned by their authorized tenant. */
  readonly tenantApiKeys: ReadonlyMap<TenantId, ReadonlySet<ApiKey>>;
}

export type AuthorizationFailureReason = 'missing' | 'invalid';

export interface AuthorizationFailure {
  readonly authorized: false;
  readonly reason: AuthorizationFailureReason;
  readonly message: string;
}

export interface AuthorizationSuccess {
  readonly authorized: true;
  readonly principal: ImageVcPrincipal;
}

export type AuthorizationResult = AuthorizationFailure | AuthorizationSuccess;

const normalizeHeaderName = (value: string | undefined): string => {
  if (!value) return 'x-api-key';
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return 'x-api-key';
  if (!/^[-a-z0-9]+$/.test(trimmed)) {
    throw new Error(
      'IMAGEVC_API_KEY_HEADER must contain only lowercase letters, numbers, or dashes',
    );
  }
  return trimmed;
};

const normalizeLegacyKeys = (raw: string | undefined): Set<ApiKey> => {
  if (!raw) return new Set();
  const entries = raw
    .split(/[,\n]/g)
    .map((value) => value.trim())
    .filter(Boolean);
  return new Set(entries.map((value) => value as ApiKey));
};

const configurationError = (message: string): never => {
  // Configuration errors intentionally describe only the invalid category; no
  // raw tenant id, API key, JSON fragment, or fingerprint is ever included.
  throw new Error(message);
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isTenantId = (value: unknown): value is TenantId =>
  typeof value === 'string' && TENANT_ID_PATTERN.test(value);

const toPrincipal = (tenantId: TenantId, authMode: ApiKeyAuthMode): ImageVcPrincipal =>
  Object.freeze({ tenantId, authMode });

const parseTenantApiKeys = (raw: string): ReadonlyMap<TenantId, ReadonlySet<ApiKey>> => {
  if (Buffer.byteLength(raw, 'utf8') > MAX_TENANT_API_KEYS_JSON_BYTES) {
    return configurationError(
      'IMAGEVC_TENANT_API_KEYS_JSON exceeds the maximum supported configuration size.',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return configurationError('IMAGEVC_TENANT_API_KEYS_JSON must be valid JSON.');
  }

  if (!isPlainObject(parsed)) {
    return configurationError(
      'IMAGEVC_TENANT_API_KEYS_JSON must be a JSON object mapping tenant ids to key arrays.',
    );
  }

  if (hasDuplicateTopLevelJsonObjectKeys(raw)) {
    return configurationError('IMAGEVC_TENANT_API_KEYS_JSON contains a duplicate tenant id.');
  }

  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    return configurationError('IMAGEVC_TENANT_API_KEYS_JSON must configure at least one tenant.');
  }
  if (entries.length > MAX_TENANTS) {
    return configurationError('IMAGEVC_TENANT_API_KEYS_JSON exceeds the maximum tenant count.');
  }

  const tenantApiKeys = new Map<TenantId, ReadonlySet<ApiKey>>();
  const allKeys = new Set<ApiKey>();
  let totalKeys = 0;

  for (const [rawTenantId, rawKeys] of entries) {
    if (!isTenantId(rawTenantId)) {
      return configurationError('IMAGEVC_TENANT_API_KEYS_JSON contains an invalid tenant id.');
    }
    if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
      return configurationError(
        'IMAGEVC_TENANT_API_KEYS_JSON must configure a non-empty key array for every tenant.',
      );
    }
    if (rawKeys.length > MAX_KEYS_PER_TENANT) {
      return configurationError(
        'IMAGEVC_TENANT_API_KEYS_JSON exceeds the maximum key count for a tenant.',
      );
    }

    totalKeys += rawKeys.length;
    if (totalKeys > MAX_TOTAL_API_KEYS) {
      return configurationError(
        'IMAGEVC_TENANT_API_KEYS_JSON exceeds the maximum total key count.',
      );
    }

    const keys = new Set<ApiKey>();
    for (const rawKey of rawKeys) {
      if (
        typeof rawKey !== 'string' ||
        rawKey.length === 0 ||
        rawKey !== rawKey.trim() ||
        Buffer.byteLength(rawKey, 'utf8') > MAX_API_KEY_LENGTH
      ) {
        return configurationError(
          'IMAGEVC_TENANT_API_KEYS_JSON contains an invalid API key value.',
        );
      }
      const key = rawKey as ApiKey;
      if (keys.has(key) || allKeys.has(key)) {
        return configurationError('IMAGEVC_TENANT_API_KEYS_JSON contains a duplicate API key.');
      }
      keys.add(key);
      allKeys.add(key);
    }
    tenantApiKeys.set(rawTenantId, keys);
  }

  return tenantApiKeys;
};

const createConfig = (
  header: string,
  mode: ApiKeyAuthMode,
  tenantApiKeys: ReadonlyMap<TenantId, ReadonlySet<ApiKey>>,
): ApiKeyConfig => {
  const keys = new Set<ApiKey>();
  for (const tenantKeys of tenantApiKeys.values()) {
    for (const key of tenantKeys) keys.add(key);
  }
  return {
    enabled: mode !== 'local-disabled-auth',
    header,
    keys,
    mode,
    tenantCount: tenantApiKeys.size,
    keyCount: keys.size,
    tenantApiKeys,
  };
};

/** Resolve API-key authentication configuration from environment variables. */
export const resolveApiKeyConfig = (env: NodeJS.ProcessEnv): ApiKeyConfig => {
  const header = normalizeHeaderName(env.IMAGEVC_API_KEY_HEADER);
  const legacyKeysRaw = env.IMAGEVC_API_KEYS;
  const tenantKeysJson = env.IMAGEVC_TENANT_API_KEYS_JSON;

  if (legacyKeysRaw !== undefined && tenantKeysJson !== undefined) {
    return configurationError(
      'IMAGEVC_API_KEYS and IMAGEVC_TENANT_API_KEYS_JSON cannot be configured together.',
    );
  }

  if (tenantKeysJson !== undefined) {
    return createConfig(header, 'multi-tenant', parseTenantApiKeys(tenantKeysJson));
  }

  const legacyKeys = normalizeLegacyKeys(legacyKeysRaw);
  if (legacyKeys.size > 0) {
    return createConfig(header, 'legacy-single-tenant', new Map([[DEFAULT_TENANT_ID, legacyKeys]]));
  }

  return createConfig(header, 'local-disabled-auth', new Map());
};

const extractBearerToken = (headers: IncomingHttpHeaders): ApiKey | undefined => {
  const authorization = headers.authorization;
  if (typeof authorization !== 'string') return undefined;
  const trimmed = authorization.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return undefined;
  const token = trimmed.slice(7).trim();
  return token ? (token as ApiKey) : undefined;
};

const extractHeaderToken = (headers: IncomingHttpHeaders, header: string): ApiKey | undefined => {
  const value = headers[header];
  if (!value) return undefined;
  if (Array.isArray(value)) {
    const token = value.find((entry) => typeof entry === 'string' && entry.trim());
    return token ? (token.trim() as ApiKey) : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? (trimmed as ApiKey) : undefined;
};

const keysMatch = (provided: ApiKey, configured: ApiKey): boolean => {
  const providedBuffer = Buffer.from(provided);
  const configuredBuffer = Buffer.from(configured);
  return (
    providedBuffer.length === configuredBuffer.length &&
    timingSafeEqual(providedBuffer, configuredBuffer)
  );
};

const findTenantForToken = (
  tenantApiKeys: ReadonlyMap<TenantId, ReadonlySet<ApiKey>>,
  token: ApiKey,
): TenantId | undefined => {
  let matchedTenant: TenantId | undefined;
  // Do not short-circuit after a match: compare against every configured key so
  // the observable work does not reveal which tenant's key matched.
  for (const [tenantId, keys] of tenantApiKeys) {
    for (const configuredKey of keys) {
      if (keysMatch(token, configuredKey) && matchedTenant === undefined) {
        matchedTenant = tenantId;
      }
    }
  }
  return matchedTenant;
};

/**
 * Return the principal attached by the authorization hook or throw a generic
 * error. This fails closed for missing and malformed request context instead
 * of allowing handlers to manufacture a tenant from untrusted request data.
 */
export const requireAuthenticatedPrincipal = (request: FastifyRequest): ImageVcPrincipal => {
  const principal = request.imageVcPrincipal;
  if (
    !principal ||
    !isTenantId(principal.tenantId) ||
    !(
      principal.authMode === 'local-disabled-auth' ||
      principal.authMode === 'legacy-single-tenant' ||
      principal.authMode === 'multi-tenant'
    )
  ) {
    throw new Error('Authenticated principal is required.');
  }
  return principal;
};

/** Determine whether the provided request headers satisfy API-key requirements. */
export const verifyApiKey = (
  config: ApiKeyConfig,
  headers: IncomingHttpHeaders,
): AuthorizationResult => {
  if (!config.enabled) {
    return {
      authorized: true,
      principal: toPrincipal(LOCAL_TENANT_ID, 'local-disabled-auth'),
    };
  }

  // The explicit API-key header deliberately wins over Authorization Bearer,
  // matching the original single-tenant behavior.
  const headerToken = extractHeaderToken(headers, config.header);
  const bearerToken = extractBearerToken(headers);
  const token = headerToken ?? bearerToken;

  if (!token) {
    return {
      authorized: false,
      reason: 'missing',
      message: `Missing API key. Provide via ${config.header} header or Authorization Bearer token.`,
    };
  }

  const tenantId = findTenantForToken(config.tenantApiKeys, token);
  if (!tenantId) {
    return {
      authorized: false,
      reason: 'invalid',
      message: 'Invalid API key provided.',
    };
  }

  return {
    authorized: true,
    principal: toPrincipal(tenantId, config.mode),
  };
};
