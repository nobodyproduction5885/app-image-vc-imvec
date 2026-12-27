import { describe, expect, it } from 'vitest';

import { resolveLegacyPlanRenderingConfig, resolveServerConfig } from '../src/config';

describe('resolveLegacyPlanRenderingConfig', () => {
  it('disables legacy placeholder rendering by default', () => {
    expect(resolveLegacyPlanRenderingConfig({})).toEqual({
      enabled: false,
      mode: 'disabled',
    });
  });

  it('accepts only the exact true and false values', () => {
    expect(
      resolveLegacyPlanRenderingConfig({
        IMAGEVC_LEGACY_PLAN_RENDER_ENABLED: 'true',
      }),
    ).toEqual({
      enabled: true,
      mode: 'placeholder-compatibility',
    });
    expect(
      resolveLegacyPlanRenderingConfig({
        IMAGEVC_LEGACY_PLAN_RENDER_ENABLED: 'false',
      }),
    ).toEqual({
      enabled: false,
      mode: 'disabled',
    });
  });

  it.each(['', 'TRUE', 'False', '1', ' true '])('rejects the invalid value %j', (value) => {
    expect(() =>
      resolveLegacyPlanRenderingConfig({
        IMAGEVC_LEGACY_PLAN_RENDER_ENABLED: value,
      }),
    ).toThrow(
      `Invalid IMAGEVC_LEGACY_PLAN_RENDER_ENABLED value: ${value}. Expected exact "true" or "false".`,
    );
  });

  it('includes the sanitized compatibility mode in server configuration', () => {
    expect(resolveServerConfig({ env: {} }).legacyPlanRendering).toEqual({
      enabled: false,
      mode: 'disabled',
    });
    expect(
      resolveServerConfig({
        env: { IMAGEVC_LEGACY_PLAN_RENDER_ENABLED: 'true' },
      }).legacyPlanRendering,
    ).toEqual({
      enabled: true,
      mode: 'placeholder-compatibility',
    });
  });

  it('rejects plan-cache persistence while compatibility mode is disabled', () => {
    expect(() =>
      resolveServerConfig({
        env: { PLAN_CACHE_SNAPSHOT_PATH: 'Z:\\path-that-is-never-read\\snapshot.json' },
      }),
    ).toThrow('Plan-cache snapshot persistence requires IMAGEVC_LEGACY_PLAN_RENDER_ENABLED=true.');

    expect(() =>
      resolveServerConfig({
        env: {
          PLAN_CACHE_SNAPSHOT_ENABLED: 'false',
          PLAN_CACHE_SNAPSHOT_PATH: 'Z:\\still-configured\\snapshot.json',
        },
      }),
    ).toThrow('Plan-cache snapshot persistence requires IMAGEVC_LEGACY_PLAN_RENDER_ENABLED=true.');
  });

  it('parses configured persistence without inspecting the filesystem when enabled', () => {
    const snapshotPath = 'Z:\\path-that-is-never-read\\snapshot.json';
    const config = resolveServerConfig({
      env: {
        IMAGEVC_LEGACY_PLAN_RENDER_ENABLED: 'true',
        PLAN_CACHE_SNAPSHOT_PATH: snapshotPath,
      },
    });

    expect(config.planCache.snapshot).toEqual({
      enabled: true,
      path: snapshotPath,
      flushIntervalMs: 5_000,
    });
  });

  it('rejects multi-tenant authentication with the global legacy renderer', () => {
    expect(() =>
      resolveServerConfig({
        env: {
          IMAGEVC_TENANT_API_KEYS_JSON: JSON.stringify({
            'tenant-a': ['tenant-a-key'],
          }),
          IMAGEVC_LEGACY_PLAN_RENDER_ENABLED: 'true',
        },
      }),
    ).toThrow('Multi-tenant verified rendering is incompatible with legacy placeholder rendering.');
  });
});
