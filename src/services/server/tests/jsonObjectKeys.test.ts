import { describe, expect, it } from 'vitest';

import { resolveApiKeyConfig } from '../src/auth';
import { hasDuplicateTopLevelJsonObjectKeys } from '../src/jsonObjectKeys';

const readErrorMessage = (callback: () => unknown): string => {
  try {
    callback();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('Expected configuration rejection.');
};

describe('raw top-level JSON object key scanning', () => {
  it('rejects literal duplicate tenant ids without exposing tenant or key material', () => {
    const raw = '{"tenant-a":["first-sensitive-key"],"tenant-a":["second-sensitive-key"]}';

    expect(hasDuplicateTopLevelJsonObjectKeys(raw)).toBe(true);
    const message = readErrorMessage(() =>
      resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw }),
    );

    expect(message).toBe('IMAGEVC_TENANT_API_KEYS_JSON contains a duplicate tenant id.');
    for (const secret of ['tenant-a', 'first-sensitive-key', 'second-sensitive-key']) {
      expect(message).not.toContain(secret);
    }
  });

  it('rejects escaped-equivalent top-level tenant ids', () => {
    const raw = '{"tenant-a":["first-sensitive-key"],"tenant\\u002da":["second-sensitive-key"]}';

    expect(hasDuplicateTopLevelJsonObjectKeys(raw)).toBe(true);
    expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw })).toThrow(
      'IMAGEVC_TENANT_API_KEYS_JSON contains a duplicate tenant id.',
    );
  });

  it('does not confuse escaped or structural characters inside values with object members', () => {
    const raw =
      '{"tenant-a":["value containing } , : and \\"quotes\\" plus \\\\ slashes"],"tenant-b":["tenant-a [ ] { } , :"]}';

    expect(hasDuplicateTopLevelJsonObjectKeys(raw)).toBe(false);
    const config = resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw });
    expect(config.mode).toBe('multi-tenant');
    expect(config.tenantCount).toBe(2);
    expect(config.keyCount).toBe(2);
  });

  it('ignores nested object keys while the semantic validator rejects the unsupported value', () => {
    const raw = '{"tenant-a":["first-key"],"tenant-b":{"tenant-a":["nested-key"]}}';

    expect(hasDuplicateTopLevelJsonObjectKeys(raw)).toBe(false);
    expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw })).toThrow(
      'must configure a non-empty key array for every tenant',
    );
  });

  it('preserves the generic valid-JSON error for malformed input', () => {
    const malformed = [
      '{"tenant-a":["key"]',
      '{"tenant-a":["key]}',
      '{"tenant\\u00":["key"]}',
      '{"tenant-a" ["key"]}',
      '{"tenant-a":["key"] "tenant-b":["key-2"]}',
      '{"tenant-a":["key"',
    ];

    for (const raw of malformed) {
      expect(() => resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw })).toThrow(
        'IMAGEVC_TENANT_API_KEYS_JSON must be valid JSON.',
      );
    }
  });

  it('preserves valid multi-tenant authorization configuration', () => {
    const raw = '{"tenant-a":["key-a"],"tenant-b":["key-b"]}';

    expect(hasDuplicateTopLevelJsonObjectKeys(raw)).toBe(false);
    const config = resolveApiKeyConfig({ IMAGEVC_TENANT_API_KEYS_JSON: raw });
    expect(config).toMatchObject({
      enabled: true,
      mode: 'multi-tenant',
      tenantCount: 2,
      keyCount: 2,
    });
  });
});
