import type { IncomingHttpHeaders } from 'node:http';

import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TENANT_ID,
  LOCAL_TENANT_ID,
  MAX_API_KEY_LENGTH,
  MAX_KEYS_PER_TENANT,
  MAX_TENANT_API_KEYS_JSON_BYTES,
  MAX_TENANTS,
  MAX_TOTAL_API_KEYS,
  requireAuthenticatedPrincipal,
  resolveApiKeyConfig,
  TENANT_ID_PATTERN,
  verifyApiKey,
  type AuthorizationResult,
  type AuthorizationSuccess,
} from '../src/auth';

const expectAuthorized = (result: AuthorizationResult): AuthorizationSuccess => {
  expect(result.authorized).toBe(true);
  if (!result.authorized) throw new Error('Expected authorization success.');
  return result;
};

const expectConfigErrorWithoutSecrets = (callback: () => void, secrets: readonly string[]) => {
  let caught: unknown;
  try {
    callback();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  const message = caught instanceof Error ? caught.message : String(caught);
  for (const secret of secrets) expect(message).not.toContain(secret);
};

describe('auth', () => {
  it('uses the local tenant when authentication is disabled', () => {
    const config = resolveApiKeyConfig({});
    const result = expectAuthorized(verifyApiKey(config, {} as IncomingHttpHeaders));

    expect(config).toMatchObject({
      enabled: false,
      header: 'x-api-key',
      mode: 'local-disabled-auth',
      tenantCount: 0,
      keyCount: 0,
    });
    expect(result).toEqual({
      authorized: true,
      principal: { tenantId: LOCAL_TENANT_ID, authMode: 'local-disabled-auth' },
    });
    expect(JSON.stringify(result)).not.toContain('key');
  });

  it('keeps IMAGEVC_API_KEYS as the default legacy tenant', () => {
    const config = resolveApiKeyConfig({
      IMAGEVC_API_KEYS: 'alpha, beta\ngamma',
      IMAGEVC_API_KEY_HEADER: 'X-Custom-Key',
    });
    const result = expectAuthorized(
      verifyApiKey(config, { 'x-custom-key': 'beta' } as IncomingHttpHeaders),
    );

    expect(config.mode).toBe('legacy-single-tenant');
    expect(config.enabled).toBe(true);
    expect(config.header).toBe('x-custom-key');
    expect(config.tenantCount).toBe(1);
    expect(config.keyCount).toBe(3);
    expect([...config.keys].map(String).sort()).toEqual(['alpha', 'beta', 'gamma']);
    expect(result.principal).toEqual({
      tenantId: DEFAULT_TENANT_ID,
      authMode: 'legacy-single-tenant',
    });
  });

  it('resolves separate tenants from bounded JSON configuration', () => {
    const config = resolveApiKeyConfig({
      IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({
        alpha: ['alpha-key', 'alpha-rotated'],
        beta_2: ['beta-key'],
      }),
      IMAGEVC_API_KEY_HEADER: 'X-Tenant-Key',
    });

    const alpha = expectAuthorized(
      verifyApiKey(config, { 'x-tenant-key': 'alpha-key' } as IncomingHttpHeaders),
    );
    const beta = expectAuthorized(
      verifyApiKey(config, { authorization: 'Bearer beta-key' } as IncomingHttpHeaders),
    );

    expect(config).toMatchObject({
      enabled: true,
      mode: 'multi-tenant',
      tenantCount: 2,
      keyCount: 3,
    });
    expect(alpha.principal).toEqual({ tenantId: 'alpha', authMode: 'multi-tenant' });
    expect(beta.principal).toEqual({ tenantId: 'beta_2', authMode: 'multi-tenant' });
    expect(JSON.stringify(alpha)).not.toContain('alpha-key');
    expect(JSON.stringify(beta)).not.toContain('beta-key');
  });

  it('retains custom-header precedence over Authorization Bearer', () => {
    const config = resolveApiKeyConfig({
      IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ alpha: ['header-key'], beta: ['bearer-key'] }),
      IMAGEVC_API_KEY_HEADER: 'X-Tenant-Key',
    });

    const headerWins = expectAuthorized(
      verifyApiKey(config, {
        'x-tenant-key': 'header-key',
        authorization: 'Bearer bearer-key',
      } as IncomingHttpHeaders),
    );
    const invalidHeaderWins = verifyApiKey(config, {
      'x-tenant-key': 'wrong-key',
      authorization: 'Bearer bearer-key',
    } as IncomingHttpHeaders);

    expect(headerWins.principal.tenantId).toBe('alpha');
    expect(invalidHeaderWins).toMatchObject({ authorized: false, reason: 'invalid' });
  });

  it('handles multi-value custom headers using the first non-empty token', () => {
    const config = resolveApiKeyConfig({ IMAGEVC_API_KEYS: 'secret' });
    const result = expectAuthorized(
      verifyApiKey(config, { 'x-api-key': [' ', ' secret '] } as unknown as IncomingHttpHeaders),
    );
    expect(result.principal.tenantId).toBe(DEFAULT_TENANT_ID);
  });

  it('rejects missing and invalid credentials without exposing credential material', () => {
    const config = resolveApiKeyConfig({ IMAGEVC_API_KEYS: 'secret' });
    const missing = verifyApiKey(config, {} as IncomingHttpHeaders);
    const invalid = verifyApiKey(config, {
      authorization: 'Bearer private-wrong-key',
    } as IncomingHttpHeaders);

    expect(missing).toMatchObject({ authorized: false, reason: 'missing' });
    expect(invalid).toMatchObject({ authorized: false, reason: 'invalid' });
    if (!invalid.authorized) expect(invalid.message).not.toContain('private-wrong-key');
  });

  it('rejects invalid custom header names early to avoid Fastify poisoning', () => {
    expect(() => resolveApiKeyConfig({ IMAGEVC_API_KEY_HEADER: 'X Api Key' })).toThrow(
      'IMAGEVC_API_KEY_HEADER must contain only lowercase letters, numbers, or dashes',
    );
    expect(() => resolveApiKeyConfig({ IMAGEVC_API_KEY_HEADER: 'x_api_key' })).toThrow(
      'IMAGEVC_API_KEY_HEADER must contain only lowercase letters, numbers, or dashes',
    );
  });

  it('rejects conflicting legacy and multi-tenant configuration without leaking values', () => {
    const legacyKey = 'legacy-sensitive-key';
    const tenantId = 'private_tenant';
    const tenantKey = 'tenant-sensitive-key';
    expectConfigErrorWithoutSecrets(
      () =>
        resolveApiKeyConfig({
          IMAGEVC_API_KEYS: legacyKey,
          IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ [tenantId]: [tenantKey] }),
        }),
      [legacyKey, tenantId, tenantKey],
    );
  });

  it('treats both configured authentication variables as mutually exclusive', () => {
    expect(() =>
      resolveApiKeyConfig({ IMAGEVC_API_KEYS: '', IMAGEVC_TENANT_API_KEYS_JSON: '{}' }),
    ).toThrow('cannot be configured together');
  });

  it('rejects blank multi-tenant JSON rather than silently disabling auth', () => {
    expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: '   ' })).toThrow(
      'must be valid JSON',
    );
  });

  it('requires a JSON object of valid tenant ids and non-empty key arrays', () => {
    expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: '[]' })).toThrow(
      'must be a JSON object',
    );
    for (const scalar of ['null', '42', '"tenant"']) {
      expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: scalar })).toThrow(
        'must be a JSON object',
      );
    }
    expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({}) })).toThrow(
      'at least one tenant',
    );
    expect(() =>
      resolveApiKeyConfig({
        IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ 'Uppercase-Tenant': ['x'] }),
      }),
    ).toThrow('invalid tenant id');
    expect(() =>
      resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ alpha: [] }) }),
    ).toThrow('non-empty key array');
    expect(TENANT_ID_PATTERN.test('0-tenant_name')).toBe(true);
    expect(TENANT_ID_PATTERN.test('a'.repeat(64))).toBe(false);
  });

  it('enforces the per-tenant key count and key-length bounds', () => {
    expect(() =>
      resolveApiKeyConfig({
        IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({
          alpha: Array.from({ length: MAX_KEYS_PER_TENANT + 1 }, (_, index) => `key-${index}`),
        }),
      }),
    ).toThrow('maximum key count for a tenant');
    expect(() =>
      resolveApiKeyConfig({
        IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({
          alpha: ['x'.repeat(MAX_API_KEY_LENGTH + 1)],
        }),
      }),
    ).toThrow('invalid API key value');
    for (const invalidKey of ['', '   ', ' padded ']) {
      expect(() =>
        resolveApiKeyConfig({
          IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ alpha: [invalidKey] }),
        }),
      ).toThrow('invalid API key value');
    }
    expect(() =>
      resolveApiKeyConfig({
        IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ alpha: [123] }),
      }),
    ).toThrow('invalid API key value');
  });

  it('enforces the tenant-count bound', () => {
    const tenants = Object.fromEntries(
      Array.from({ length: MAX_TENANTS + 1 }, (_, index) => [`tenant${index}`, [`k${index}`]]),
    );
    expect(() =>
      resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify(tenants) }),
    ).toThrow('maximum tenant count');
  });

  it('enforces the total-key bound before accepting the configuration', () => {
    const tenants: Record<string, string[]> = {};
    let keyIndex = 0;
    for (let tenantIndex = 0; keyIndex <= MAX_TOTAL_API_KEYS; tenantIndex += 1) {
      const keys: string[] = [];
      while (keys.length < MAX_KEYS_PER_TENANT && keyIndex <= MAX_TOTAL_API_KEYS) {
        keys.push(`k${keyIndex}`);
        keyIndex += 1;
      }
      tenants[`t${tenantIndex}`] = keys;
    }
    const raw = JSON.stringify(tenants);
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThan(MAX_TENANT_API_KEYS_JSON_BYTES);
    expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw })).toThrow(
      'maximum total key count',
    );
  });

  it('enforces the raw JSON byte bound before parsing', () => {
    const raw = ' '.repeat(MAX_TENANT_API_KEYS_JSON_BYTES + 1);
    expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw })).toThrow(
      'maximum supported configuration size',
    );
  });

  it('rejects duplicate API keys because they would make tenant resolution ambiguous', () => {
    expect(() =>
      resolveApiKeyConfig({
        IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ alpha: ['duplicate', 'duplicate'] }),
      }),
    ).toThrow('duplicate API key');
    expect(() =>
      resolveApiKeyConfig({
        IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ alpha: ['shared'], beta: ['shared'] }),
      }),
    ).toThrow('duplicate API key');
  });

  it('requires the authorization hook to attach a valid request principal', () => {
    const result = expectAuthorized(
      verifyApiKey(
        resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({ alpha: ['key'] }) }),
        { 'x-api-key': 'key' } as IncomingHttpHeaders,
      ),
    );
    const request = { imageVcPrincipal: result.principal } as FastifyRequest;

    expect(requireAuthenticatedPrincipal(request)).toEqual(result.principal);
    expect(() => requireAuthenticatedPrincipal({} as FastifyRequest)).toThrow(
      'Authenticated principal is required.',
    );
    expect(() =>
      requireAuthenticatedPrincipal({
        imageVcPrincipal: { tenantId: 'UPPERCASE', authMode: 'multi-tenant' },
      } as unknown as FastifyRequest),
    ).toThrow('Authenticated principal is required.');
  });
});
