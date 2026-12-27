import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createVerifiedImageRepository,
  encodePng,
  type Renderer,
  type VerifiedImageRepositoryState,
} from '@imagevc/engine';
import { computeBlobHash, MemoryBlobStore } from '@imagevc/storage';

import type { ConfigDiagnosticsSnapshot } from '../src/observability/configSnapshot.js';
import { createServer, type ServerRuntime } from '../src/server.js';

const baseManifest = {
  version: 1,
  baseImage: {
    blob: `sha256:${'a'.repeat(64)}`,
    colorSpace: 'srgb',
    dimensions: [32, 32],
  },
  layers: [{ id: 'bg', type: 'raster', source: '@base' }],
};

const sourcePng = encodePng({
  width: 2,
  height: 1,
  data: Uint8Array.from([10, 20, 30, 255, 100, 150, 200, 128]),
});
const sourceHash = computeBlobHash(sourcePng);

const createRendererStub = (): Renderer => ({
  warm: vi.fn().mockResolvedValue(undefined),
  render: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
  assemble: vi.fn().mockResolvedValue(new Uint8Array([4, 5, 6])),
  purge: vi.fn(),
});

const legacyRequests = [
  { method: 'POST', url: '/render', payload: { manifest: baseManifest } },
  { method: 'GET', url: '/render/tile?planHash=ignored&x=0&y=0&mip=0' },
  { method: 'GET', url: '/render/assemble?planHash=ignored' },
  { method: 'GET', url: '/render/plans' },
  { method: 'GET', url: '/render/plans/ignored' },
  { method: 'POST', url: '/render/plans/ignored/refresh' },
  { method: 'DELETE', url: '/render/plans/ignored' },
  { method: 'POST', url: '/render/plans/persistence/flush' },
  {
    method: 'POST',
    url: '/merge',
    payload: { base: baseManifest, ours: baseManifest, theirs: baseManifest },
  },
] as const;

describe('legacy render route compatibility gate', () => {
  let runtime: ServerRuntime | undefined;

  afterEach(async () => {
    await runtime?.stop();
    runtime = undefined;
  });

  it('authorizes before returning the exact 410 for every legacy route without side effects', async () => {
    const renderer = createRendererStub();
    const rendererFactory = vi.fn(() => renderer);
    runtime = createServer({
      env: {
        IMAGEVC_DISABLE_HTTP_LOGS: 'true',
        IMAGEVC_API_KEYS: 'alpha',
        IMAGEVC_API_KEY_HEADER: 'x-test-key',
      },
      renderer,
      legacyRendererFactory: rendererFactory,
      fastify: { logger: false },
    });
    await runtime.initialize();

    const set = vi.spyOn(runtime.planRegistry, 'set');
    const refresh = vi.spyOn(runtime.planRegistry, 'refresh');
    const remove = vi.spyOn(runtime.planRegistry, 'delete');
    const planEvent = vi.spyOn(runtime.extensionHost, 'emitPlanCached');
    const tileEvent = vi.spyOn(runtime.extensionHost, 'emitTileServed');
    const assembleEvent = vi.spyOn(runtime.extensionHost, 'emitAssembleServed');
    const errorEvent = vi.spyOn(runtime.extensionHost, 'emitRequestError');

    for (const request of legacyRequests) {
      const missing = await runtime.app.inject(request);
      expect(missing.statusCode, `${request.method} ${request.url} missing auth`).toBe(401);

      const disabled = await runtime.app.inject({
        ...request,
        headers: { 'x-test-key': 'alpha' },
      });
      expect(disabled.statusCode, `${request.method} ${request.url} gate`).toBe(410);
      expect(disabled.headers['content-type']).toContain('application/json');
      expect(disabled.json()).toEqual({
        error: 'legacy_render_disabled',
        message:
          'Legacy manifest/tile rendering is disabled. Use the verified PNG source and revision render API.',
      });
      expect(disabled.body).not.toContain('alpha');
    }

    const malformedMissing = await runtime.app.inject({
      method: 'POST',
      url: '/render',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(malformedMissing.statusCode).toBe(401);

    const malformedDisabled = await runtime.app.inject({
      method: 'POST',
      url: '/render',
      headers: { 'content-type': 'application/json', 'x-test-key': 'alpha' },
      payload: '{',
    });
    expect(malformedDisabled.statusCode).toBe(410);
    expect(malformedDisabled.json().error).toBe('legacy_render_disabled');

    expect(runtime.config.legacyPlanRendering).toEqual({
      enabled: false,
      mode: 'disabled',
    });
    expect(runtime.persistence).toBeUndefined();
    expect(runtime.planRegistry.size).toBe(0);
    expect(rendererFactory).not.toHaveBeenCalled();
    expect(renderer.warm).not.toHaveBeenCalled();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(renderer.assemble).not.toHaveBeenCalled();
    expect(renderer.purge).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(planEvent).not.toHaveBeenCalled();
    expect(tileEvent).not.toHaveBeenCalled();
    expect(assembleEvent).not.toHaveBeenCalled();
    expect(errorEvent).not.toHaveBeenCalled();
  });

  it('keeps disabled legacy routes under the global render rate limiter', async () => {
    runtime = createServer({
      env: {
        IMAGEVC_DISABLE_HTTP_LOGS: 'true',
        IMAGEVC_API_KEYS: 'render-key,merge-key',
        IMAGEVC_API_KEY_HEADER: 'x-test-key',
        IMAGEVC_RATE_LIMIT_ENABLED: 'true',
        IMAGEVC_RATE_LIMIT_WINDOW_MS: '1000',
        IMAGEVC_RATE_LIMIT_MAX: '1',
        IMAGEVC_RATE_LIMIT_SCOPE: 'render_only',
        IMAGEVC_TRUST_PROXY: 'true',
      },
      fastify: { logger: false },
    });
    await runtime.initialize();

    const first = await runtime.app.inject({
      method: 'POST',
      url: '/render',
      headers: { 'x-test-key': 'render-key', 'x-forwarded-for': '192.0.2.1' },
      payload: {},
    });
    const limited = await runtime.app.inject({
      method: 'POST',
      url: '/render',
      headers: { 'x-test-key': 'render-key', 'x-forwarded-for': '192.0.2.1' },
      payload: {},
    });

    expect(first.statusCode).toBe(410);
    expect(first.json().error).toBe('legacy_render_disabled');
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

    const mergeRequest = {
      method: 'POST' as const,
      url: '/merge',
      headers: { 'x-test-key': 'merge-key', 'x-forwarded-for': '192.0.2.2' },
      payload: { base: baseManifest, ours: baseManifest, theirs: baseManifest },
    };
    const mergeFirst = await runtime.app.inject(mergeRequest);
    const mergeLimited = await runtime.app.inject(mergeRequest);
    expect(mergeFirst.statusCode).toBe(410);
    expect(mergeFirst.json().error).toBe('legacy_render_disabled');
    expect(mergeLimited.statusCode).toBe(429);
    expect(mergeLimited.json().error).toBe('rate_limited');
  });

  it('reports exact disabled capabilities, sanitized diagnostics, and healthy probes', async () => {
    runtime = createServer({
      env: {
        IMAGEVC_DISABLE_HTTP_LOGS: 'true',
        IMAGEVC_API_KEYS: 'alpha',
        IMAGEVC_API_KEY_HEADER: 'x-test-key',
        IMAGEVC_RATE_LIMIT_ENABLED: 'true',
        IMAGEVC_RATE_LIMIT_WINDOW_MS: '1000',
        IMAGEVC_RATE_LIMIT_MAX: '1',
        IMAGEVC_RATE_LIMIT_SCOPE: 'render_only',
        IMAGEVC_TRUST_PROXY: 'true',
      },
      fastify: { logger: false },
    });
    await runtime.initialize();

    const missing = await runtime.app.inject({
      method: 'GET',
      url: '/render/capabilities',
      headers: { 'x-forwarded-for': '192.0.2.10' },
    });
    expect(missing.statusCode).toBe(401);

    const capabilities = await runtime.app.inject({
      method: 'GET',
      url: '/render/capabilities',
      headers: { 'x-test-key': 'alpha', 'x-forwarded-for': '192.0.2.11' },
    });
    expect(capabilities.statusCode).toBe(200);
    expect(capabilities.json()).toEqual({
      verifiedPng: {
        enabled: true,
        sourceUpload: true,
        revisionRender: true,
        rendererSemanticsVersion: 'imagevc-rgba-v5',
        orientation: {
          quarterTurns: true,
          horizontalFlip: true,
          verticalFlip: true,
          interpolation: false,
        },
        crop: {
          supported: true,
          coordinateSpace: 'source-pixels',
          interpolation: false,
          minimumWidth: 1,
          minimumHeight: 1,
        },
        resize: {
          supported: true,
          algorithm: 'nearest-center-v1',
          maxEdge: 16_384,
          maxPixels: 67_108_864,
        },
        levels: {
          supported: true,
          inputRange: [0, 255],
          outputRange: [0, 255],
          rounding: 'integer-half-up-v1',
        },
        channelGains: {
          supported: true,
          minimumPercent: 0,
          maximumPercent: 400,
          rounding: 'integer-half-up-v1',
        },
        maxSourceBytes: 33_554_432,
        maxPixels: 67_108_864,
      },
      legacyPlanRendering: {
        enabled: false,
        mode: 'disabled',
      },
      authorization: {
        mode: 'legacy-single-tenant',
        tenantScopedStorage: true,
      },
      formats: {
        verifiedSource: ['image/png'],
        legacyManifestTargets: [],
      },
    });
    expect(capabilities.body).not.toContain('alpha');
    expect(Object.keys(capabilities.json())).toEqual([
      'verifiedPng',
      'legacyPlanRendering',
      'authorization',
      'formats',
    ]);

    const limited = await runtime.app.inject({
      method: 'GET',
      url: '/render/capabilities',
      headers: { 'x-test-key': 'alpha', 'x-forwarded-for': '192.0.2.11' },
    });
    expect(limited.statusCode).toBe(429);

    const diagnostics = await runtime.app.inject({
      method: 'GET',
      url: '/observability/config',
      headers: { 'x-test-key': 'alpha', 'x-forwarded-for': '192.0.2.12' },
    });
    expect(diagnostics.statusCode).toBe(200);
    expect((diagnostics.json() as ConfigDiagnosticsSnapshot).legacyPlanRendering).toEqual({
      enabled: false,
      mode: 'disabled',
    });

    for (const url of ['/healthz', '/livez', '/readyz']) {
      const probe = await runtime.app.inject({ method: 'GET', url });
      expect(probe.statusCode, url).toBe(200);
      expect(probe.json().ok, url).toBe(true);
    }
  });

  it('restores exact compatibility capabilities and merge behavior when explicitly enabled', async () => {
    runtime = createServer({
      env: {
        IMAGEVC_DISABLE_HTTP_LOGS: 'true',
        IMAGEVC_LEGACY_PLAN_RENDER_ENABLED: 'true',
      },
      renderer: createRendererStub(),
      fastify: { logger: false },
    });
    await runtime.initialize();

    const capabilities = await runtime.app.inject({
      method: 'GET',
      url: '/render/capabilities',
    });
    expect(capabilities.statusCode).toBe(200);
    expect(capabilities.json()).toEqual({
      verifiedPng: {
        enabled: true,
        sourceUpload: true,
        revisionRender: true,
        rendererSemanticsVersion: 'imagevc-rgba-v5',
        orientation: {
          quarterTurns: true,
          horizontalFlip: true,
          verticalFlip: true,
          interpolation: false,
        },
        crop: {
          supported: true,
          coordinateSpace: 'source-pixels',
          interpolation: false,
          minimumWidth: 1,
          minimumHeight: 1,
        },
        resize: {
          supported: true,
          algorithm: 'nearest-center-v1',
          maxEdge: 16_384,
          maxPixels: 67_108_864,
        },
        levels: {
          supported: true,
          inputRange: [0, 255],
          outputRange: [0, 255],
          rounding: 'integer-half-up-v1',
        },
        channelGains: {
          supported: true,
          minimumPercent: 0,
          maximumPercent: 400,
          rounding: 'integer-half-up-v1',
        },
        maxSourceBytes: 33_554_432,
        maxPixels: 67_108_864,
      },
      legacyPlanRendering: {
        enabled: true,
        mode: 'placeholder-compatibility',
      },
      authorization: {
        mode: 'local-disabled-auth',
        tenantScopedStorage: true,
      },
      formats: {
        verifiedSource: ['image/png'],
        legacyManifestTargets: ['png', 'jpeg', 'webp', 'avif'],
      },
    });

    const merge = await runtime.app.inject({
      method: 'POST',
      url: '/merge',
      payload: { base: baseManifest, ours: baseManifest, theirs: baseManifest },
    });
    expect(merge.statusCode).toBe(200);
    expect(merge.json()).toMatchObject({ conflicts: [] });
  });

  it('keeps verified source upload and deterministic revision rendering enabled by default', async () => {
    const blobStore = new MemoryBlobStore();
    runtime = createServer({
      env: {
        IMAGEVC_DISABLE_HTTP_LOGS: 'true',
        IMAGEVC_API_KEYS: 'alpha',
        IMAGEVC_API_KEY_HEADER: 'x-test-key',
      },
      blobStore,
      fastify: { logger: false },
    });
    await runtime.initialize();

    const repository: VerifiedImageRepositoryState = await createVerifiedImageRepository({
      sourceHash,
      sourceName: 'fixture.png',
      now: Date.parse('2026-07-30T10:00:00.000Z'),
    });
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;

    const upload = await runtime.app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: { 'content-type': 'image/png', 'x-test-key': 'alpha' },
      payload: Buffer.from(sourcePng),
    });
    expect(upload.statusCode).toBe(201);

    const render = () =>
      runtime!.app.inject({
        method: 'POST',
        url: `/render/sources/${sourceHash}/revisions/${revisionId}`,
        headers: { 'content-type': 'application/json', 'x-test-key': 'alpha' },
        payload: { repository },
      });
    const first = await render();
    const second = await render();

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.rawPayload).toEqual(first.rawPayload);
    expect(first.headers['content-type']).toContain('image/png');
    expect(first.headers.etag).toBe(`"${snapshotId}"`);
    expect(first.headers['x-imagevc-source-hash']).toBe(sourceHash);
    expect(first.headers['x-imagevc-revision-id']).toBe(revisionId);
    expect(first.headers['x-imagevc-snapshot-id']).toBe(snapshotId);
    expect(first.headers['x-imagevc-renderer-semantics']).toBe('imagevc-rgba-v5');

    const notModified = await runtime.app.inject({
      method: 'POST',
      url: `/render/sources/${sourceHash}/revisions/${revisionId}`,
      headers: {
        'content-type': 'application/json',
        'if-none-match': `"${snapshotId}"`,
        'x-test-key': 'alpha',
      },
      payload: { repository },
    });
    expect(notModified.statusCode).toBe(304);
    expect(notModified.rawPayload.byteLength).toBe(0);
    expect(notModified.headers.etag).toBe(`"${snapshotId}"`);
    expect(notModified.headers['x-imagevc-source-hash']).toBe(sourceHash);
    expect(notModified.headers['x-imagevc-revision-id']).toBe(revisionId);
    expect(notModified.headers['x-imagevc-snapshot-id']).toBe(snapshotId);
    expect(notModified.headers['x-imagevc-renderer-semantics']).toBe('imagevc-rgba-v5');
  });
});
