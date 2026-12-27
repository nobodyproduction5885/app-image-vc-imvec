import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EDITS,
  PngBitmapRenderer,
  decodePngSourceBytes,
  checkoutVerifiedImageBranch,
  commitVerifiedImageMerge,
  commitVerifiedImageRevision,
  createVerifiedImageBranch,
  createVerifiedImageRepository,
  createVerifiedPendingImageMerge,
  encodePng,
  previewVerifiedImageBranchMerge,
  restoreVerifiedPendingImageMerge,
  type Hash,
  type VerifiedImageRepositoryState,
} from '@imagevc/engine';
import { computeBlobHash, MemoryBlobStore, type BlobStore } from '@imagevc/storage';

import {
  registerVerifiedRenderRoutes,
  type VerifiedRenderRouteDependencies,
} from '../src/verifiedRenderRoutes.js';
import { createServer } from '../src/server.js';
import type { ImageVcPrincipal } from '../src/auth.js';
import type {
  TenantRenderContext,
  TenantRenderContextResolver,
} from '../src/tenantRenderContext.js';

const ROOT_TIME = Date.parse('2026-07-29T10:00:00.000Z');
const FIRST_TIME = Date.parse('2026-07-29T10:01:00.000Z');
const SECOND_TIME = Date.parse('2026-07-29T10:02:00.000Z');
const MERGE_TIME = Date.parse('2026-07-29T10:03:00.000Z');

const sourcePng = encodePng({
  width: 2,
  height: 1,
  data: Uint8Array.from([10, 20, 30, 255, 100, 150, 200, 128]),
});
const sourceHash = computeBlobHash(sourcePng);

class RecordingBlobStore implements BlobStore {
  readonly delegate = new MemoryBlobStore();
  putCalls = 0;
  getCalls = 0;

  async put(bytes: Uint8Array): Promise<Hash> {
    this.putCalls += 1;
    return this.delegate.put(bytes);
  }

  async get(hash: Hash): Promise<Uint8Array> {
    this.getCalls += 1;
    return this.delegate.get(hash);
  }
}

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const allow = (_request: FastifyRequest, _reply: FastifyReply): boolean => true;

const createRouteApp = async (
  overrides: Partial<VerifiedRenderRouteDependencies> = {},
): Promise<{
  app: FastifyInstance;
  store: RecordingBlobStore;
  renderer: PngBitmapRenderer;
}> => {
  const store =
    overrides.blobStore instanceof RecordingBlobStore
      ? overrides.blobStore
      : new RecordingBlobStore();
  const renderer = new PngBitmapRenderer(store, {
    maxPixels: overrides.maxPixels ?? 64 * 1024 * 1024,
  });
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 * 1024 });
  registerVerifiedRenderRoutes(app, {
    blobStore: store,
    pngBitmapRenderer: renderer,
    ensureAuthorized: allow,
    ...overrides,
  });
  await app.ready();
  apps.push(app);
  return { app, store, renderer };
};

const createTenantRouteApp = async (): Promise<{
  app: FastifyInstance;
  tenantA: { store: RecordingBlobStore; renderer: PngBitmapRenderer };
  tenantB: { store: RecordingBlobStore; renderer: PngBitmapRenderer };
  resolver: TenantRenderContextResolver;
}> => {
  const tenantAStore = new RecordingBlobStore();
  const tenantA = { store: tenantAStore, renderer: new PngBitmapRenderer(tenantAStore) };
  const tenantBStore = new RecordingBlobStore();
  const tenantB = { store: tenantBStore, renderer: new PngBitmapRenderer(tenantBStore) };
  const tenantContexts = new Map<string, TenantRenderContext>([
    ['tenant-a', { blobStore: tenantA.store, pngBitmapRenderer: tenantA.renderer }],
    ['tenant-b', { blobStore: tenantB.store, pngBitmapRenderer: tenantB.renderer }],
  ]);
  const resolver: TenantRenderContextResolver = {
    resolve(principal) {
      const context = tenantContexts.get(principal.tenantId);
      if (!context) throw new Error('missing tenant context');
      return context;
    },
  };
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 * 1024 });
  registerVerifiedRenderRoutes(app, {
    resolveTenantRenderContext: resolver,
    ensureAuthorized(request) {
      const tenantId = request.headers['x-imagevc-test-tenant'];
      request.imageVcPrincipal = {
        tenantId: typeof tenantId === 'string' ? tenantId : '',
        authMode: 'multi-tenant',
      } as unknown as ImageVcPrincipal;
      return true;
    },
  });
  await app.ready();
  apps.push(app);
  return { app, tenantA, tenantB, resolver };
};

const createRoot = (hash: string = sourceHash): Promise<VerifiedImageRepositoryState> =>
  createVerifiedImageRepository({
    sourceHash: hash,
    sourceName: 'fixture.png',
    now: ROOT_TIME,
  });

const renderUrl = (hash: string, revisionId: string): string =>
  `/render/sources/${hash}/revisions/${revisionId}`;

const renderRepository = (
  app: FastifyInstance,
  repository: VerifiedImageRepositoryState,
  revisionId: string = repository.branches[repository.currentBranch]!,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method: 'POST',
    url: renderUrl(repository.sourceHash, revisionId),
    headers: { 'content-type': 'application/json', ...headers },
    payload: { repository },
  });

const createMergeRepository = async (): Promise<VerifiedImageRepositoryState> => {
  const root = await createRoot();
  const withBranch = createVerifiedImageBranch(root, 'incoming');
  const main = await commitVerifiedImageRevision(
    withBranch,
    { ...DEFAULT_EDITS, brightness: 120 },
    'Main edit',
    FIRST_TIME,
  );
  const incoming = checkoutVerifiedImageBranch(main, 'incoming');
  const incomingCommit = await commitVerifiedImageRevision(
    incoming,
    { ...DEFAULT_EDITS, saturation: 80 },
    'Incoming edit',
    SECOND_TIME,
  );
  const current = checkoutVerifiedImageBranch(incomingCommit, 'main');
  const preview = previewVerifiedImageBranchMerge(current, 'incoming');
  const pending = createVerifiedPendingImageMerge(preview);
  const restored = restoreVerifiedPendingImageMerge(current, pending);
  return commitVerifiedImageMerge(
    current,
    'incoming',
    restored.workingEdits,
    'Merge incoming',
    pending,
    MERGE_TIME,
  );
};

const repositoryTamperCases: ReadonlyArray<{
  name: string;
  tamper(repository: VerifiedImageRepositoryState, revisionId: string): void;
}> = [
  {
    name: 'snapshot edits',
    tamper(repository, revisionId) {
      const snapshotId = repository.revisions[revisionId]!.snapshotId;
      repository.snapshots[snapshotId]!.edits.brightness += 1;
    },
  },
  {
    name: 'snapshot ID',
    tamper(repository, revisionId) {
      const snapshotId = repository.revisions[revisionId]!.snapshotId;
      (repository.snapshots[snapshotId] as unknown as { id: string }).id =
        `imagevc-snapshot-v1-sha256:${'f'.repeat(64)}`;
    },
  },
  {
    name: 'revision ID',
    tamper(repository, revisionId) {
      (repository.revisions[revisionId] as unknown as { id: string }).id =
        `imagevc-revision-v1-sha256:${'f'.repeat(64)}`;
    },
  },
  {
    name: 'revision snapshot reference',
    tamper(repository, revisionId) {
      const root = Object.values(repository.revisions).find(
        (revision) => revision.parentId === null,
      )!;
      repository.revisions[revisionId]!.snapshotId = root.snapshotId;
    },
  },
  {
    name: 'ordered parents',
    tamper(repository, revisionId) {
      const revision = repository.revisions[revisionId]!;
      [revision.parentId, revision.mergeParentId] = [revision.mergeParentId, revision.parentId];
    },
  },
  {
    name: 'merge parent',
    tamper(repository, revisionId) {
      const revision = repository.revisions[revisionId]!;
      revision.mergeParentId = revision.parentId;
    },
  },
  {
    name: 'message',
    tamper(repository, revisionId) {
      repository.revisions[revisionId]!.message = 'Tampered message';
    },
  },
  {
    name: 'timestamp',
    tamper(repository, revisionId) {
      repository.revisions[revisionId]!.createdAt = '2026-07-29T11:03:00.000Z';
    },
  },
];

describe('verified PNG source upload routes', () => {
  it('accepts authorized PNG bytes, returns dimensions, and safely repeats the upload', async () => {
    const ensureAuthorized = vi.fn(allow);
    const observer = { onUpload: vi.fn() };
    const { app, store } = await createRouteApp({ ensureAuthorized, observer });

    const upload = () =>
      app.inject({
        method: 'PUT',
        url: `/render/sources/${sourceHash}`,
        headers: { 'content-type': 'image/png' },
        payload: Buffer.from(sourcePng),
      });
    const first = await upload();
    const second = await upload();

    expect(first.statusCode).toBe(201);
    expect(first.json()).toEqual({
      sourceHash,
      mediaType: 'image/png',
      byteLength: sourcePng.byteLength,
      width: 2,
      height: 1,
      rendererSemanticsVersion: 'imagevc-rgba-v5',
    });
    expect(second.statusCode).toBe(201);
    expect(store.putCalls).toBe(2);
    expect(ensureAuthorized).toHaveBeenCalledTimes(2);
    expect(observer.onUpload).toHaveBeenNthCalledWith(1, 'accepted');
    expect(observer.onUpload).toHaveBeenNthCalledWith(2, 'accepted');
  });

  it('runs authorization before accepting a source body', async () => {
    const store = new RecordingBlobStore();
    const ensureAuthorized = vi.fn((_request: FastifyRequest, reply: FastifyReply) => {
      reply.status(401).send({ error: 'unauthorized' });
      return false;
    });
    const { app } = await createRouteApp({ blobStore: store, ensureAuthorized });

    const response = await app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: { 'content-type': 'application/json' },
      payload: '{"malformed":',
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'unauthorized' });
    expect(store.putCalls).toBe(0);
  });

  it('does not resolve a tenant context before authorization succeeds', async () => {
    const resolve = vi.fn();
    const ensureAuthorized = vi.fn((_request: FastifyRequest, reply: FastifyReply) => {
      reply.status(401).send({ error: 'unauthorized' });
      return false;
    });
    const { app } = await createRouteApp({
      resolveTenantRenderContext: { resolve },
      ensureAuthorized,
    });

    const response = await app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from(sourcePng),
    });

    expect(response.statusCode).toBe(401);
    expect(ensureAuthorized).toHaveBeenCalledOnce();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('resolves the authorized tenant context before source validation', async () => {
    const store = new RecordingBlobStore();
    const renderer = new PngBitmapRenderer(store);
    const resolve = vi.fn(() => ({ blobStore: store, pngBitmapRenderer: renderer }));
    const ensureAuthorized = vi.fn((request: FastifyRequest) => {
      request.imageVcPrincipal = {
        tenantId: 'tenant-a',
        authMode: 'multi-tenant',
      } as unknown as ImageVcPrincipal;
      return true;
    });
    const { app } = await createRouteApp({
      blobStore: store,
      pngBitmapRenderer: renderer,
      resolveTenantRenderContext: { resolve },
      ensureAuthorized,
    });

    const response = await app.inject({
      method: 'PUT',
      url: '/render/sources/not-a-hash',
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from(sourcePng),
    });

    expect(response.statusCode).toBe(400);
    expect(resolve).toHaveBeenCalledOnce();
    expect(ensureAuthorized.mock.invocationCallOrder[0]).toBeLessThan(
      resolve.mock.invocationCallOrder[0]!,
    );
  });

  it('rejects malformed and oversized JSON as unsupported media before parsing', async () => {
    const { app, store } = await createRouteApp({ maxSourceBytes: 4 });
    const malformed = await app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: { 'content-type': 'application/json' },
      payload: '{"malformed":',
    });
    const oversized = await app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ source: 'x'.repeat(128) }),
    });

    for (const response of [malformed, oversized]) {
      expect(response.statusCode).toBe(415);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.json().error).toBe('unsupported_media_type');
      expect(response.body).not.toContain('stack');
    }
    expect(store.putCalls).toBe(0);
  });

  it('rejects malformed hashes and a body/hash mismatch before storage', async () => {
    const { app, store } = await createRouteApp();
    const malformed = await app.inject({
      method: 'PUT',
      url: '/render/sources/not-a-hash',
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from(sourcePng),
    });
    const mismatch = await app.inject({
      method: 'PUT',
      url: `/render/sources/sha256:${'0'.repeat(64)}`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from(sourcePng),
    });

    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error).toBe('invalid_source_hash');
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error).toBe('source_hash_mismatch');
    expect(store.putCalls).toBe(0);
  });

  it('requires a non-empty raw image/png body and returns stable media errors', async () => {
    const { app, store } = await createRouteApp();
    const unsupported = await app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: { 'content-type': 'application/json' },
      payload: { bytes: 'not accepted' },
    });
    const emptyHash = computeBlobHash(new Uint8Array());
    const empty = await app.inject({
      method: 'PUT',
      url: `/render/sources/${emptyHash}`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.alloc(0),
    });

    expect(unsupported.statusCode).toBe(415);
    expect(unsupported.json().error).toBe('unsupported_media_type');
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toBe('source_required');
    expect(store.putCalls).toBe(0);
  });

  it('returns stable JSON for an oversized raw body', async () => {
    const bytes = Uint8Array.from([1, 2, 3, 4, 5]);
    const hash = computeBlobHash(bytes);
    const { app, store } = await createRouteApp({ maxSourceBytes: 4 });

    const response = await app.inject({
      method: 'PUT',
      url: `/render/sources/${hash}`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from(bytes),
    });

    expect(response.statusCode).toBe(413);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.json()).toMatchObject({ error: 'source_too_large' });
    expect(store.putCalls).toBe(0);
  });

  it('rejects malformed PNG and pixel-limit violations before storage', async () => {
    const invalid = Uint8Array.from([1, 2, 3, 4]);
    const invalidHash = computeBlobHash(invalid);
    const first = await createRouteApp();
    const invalidResponse = await first.app.inject({
      method: 'PUT',
      url: `/render/sources/${invalidHash}`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from(invalid),
    });
    const second = await createRouteApp({ maxPixels: 1 });
    const limitedResponse = await second.app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: { 'content-type': 'image/png' },
      payload: Buffer.from(sourcePng),
    });

    expect(invalidResponse.statusCode).toBe(415);
    expect(invalidResponse.json().error).toBe('invalid_png');
    expect(first.store.putCalls).toBe(0);
    expect(limitedResponse.statusCode).toBe(422);
    expect(limitedResponse.json()).toMatchObject({ error: 'source_pixel_limit' });
    expect(second.store.putCalls).toBe(0);
  });

  it('maps storage exceptions and returned-hash mismatches without exposing internals', async () => {
    const throwingStore: BlobStore = {
      put: vi.fn().mockRejectedValue(new Error('C:\\secret\\blob-root')),
      get: vi.fn(),
    };
    const wrongHashStore: BlobStore = {
      put: vi.fn().mockResolvedValue(`sha256:${'f'.repeat(64)}`),
      get: vi.fn(),
    };
    const throwing = await createRouteApp({ blobStore: throwingStore });
    const wrongHash = await createRouteApp({ blobStore: wrongHashStore });
    const request = (app: FastifyInstance) =>
      app.inject({
        method: 'PUT',
        url: `/render/sources/${sourceHash}`,
        headers: { 'content-type': 'image/png' },
        payload: Buffer.from(sourcePng),
      });

    const throwingResponse = await request(throwing.app);
    const wrongHashResponse = await request(wrongHash.app);

    expect(throwingResponse.statusCode).toBe(500);
    expect(throwingResponse.json().error).toBe('source_store_failure');
    expect(throwingResponse.body).not.toContain('secret');
    expect(wrongHashResponse.statusCode).toBe(500);
    expect(wrongHashResponse.json().error).toBe('source_store_failure');
  });
});

describe('tenant-scoped verified render routes', () => {
  it('isolates identical source hashes across authenticated tenant contexts', async () => {
    const { app, tenantA, tenantB } = await createTenantRouteApp();
    const upload = await app.inject({
      method: 'PUT',
      url: `/render/sources/${sourceHash}`,
      headers: {
        'content-type': 'image/png',
        'x-imagevc-test-tenant': 'tenant-a',
      },
      payload: Buffer.from(sourcePng),
    });
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;

    expect(upload.statusCode).toBe(201);
    expect(tenantA.store.putCalls).toBe(1);
    expect(tenantB.store.putCalls).toBe(0);
    await expect(tenantB.store.get(sourceHash)).rejects.toThrow(/missing blob/i);

    const otherTenant = await renderRepository(app, repository, revisionId, {
      'if-none-match': `"${snapshotId}"`,
      'x-imagevc-test-tenant': 'tenant-b',
    });

    expect(otherTenant.statusCode).toBe(404);
    expect(otherTenant.json().error).toBe('source_not_found');
    expect(otherTenant.body).not.toContain('tenant');

    const expected = await tenantA.renderer.render(sourceHash, DEFAULT_EDITS);
    const owner = await renderRepository(app, repository, revisionId, {
      'x-imagevc-test-tenant': 'tenant-a',
    });

    expect(owner.statusCode).toBe(200);
    expect(new Uint8Array(owner.rawPayload)).toEqual(expected);
  });
});

describe('verified revision PNG render routes', () => {
  it('renders a root revision with exact identity, cache, and content headers', async () => {
    const { app, store, renderer } = await createRouteApp();
    await store.put(sourcePng);
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;
    const expected = await renderer.render(sourceHash, DEFAULT_EDITS);

    const response = await renderRepository(app, repository);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(response.headers.etag).toBe(`"${snapshotId}"`);
    expect(response.headers['x-imagevc-source-hash']).toBe(sourceHash);
    expect(response.headers['x-imagevc-revision-id']).toBe(revisionId);
    expect(response.headers['x-imagevc-snapshot-id']).toBe(snapshotId);
    expect(response.headers['x-imagevc-renderer-semantics']).toBe('imagevc-rgba-v5');
    expect(Number(response.headers['content-length'])).toBe(expected.byteLength);
    expect(new Uint8Array(response.rawPayload)).toEqual(expected);
  });

  it('uses only verified snapshot edits and returns deterministic edited output', async () => {
    const { app, store, renderer } = await createRouteApp();
    await store.put(sourcePng);
    const root = await createRoot();
    const edited = { ...DEFAULT_EDITS, invert: 100 };
    const repository = await commitVerifiedImageRevision(root, edited, 'Invert source', FIRST_TIME);
    const expected = await renderer.render(sourceHash, edited);

    const first = await renderRepository(app, repository);
    const second = await renderRepository(app, repository);

    expect(first.statusCode).toBe(200);
    expect(new Uint8Array(first.rawPayload)).toEqual(expected);
    expect(second.rawPayload).toEqual(first.rawPayload);
  });

  it('renders quarter turns and flips with transformed dimensions and stable identity headers', async () => {
    const { app, store } = await createRouteApp();
    await store.put(sourcePng);
    const root = await createRoot();
    const edits = {
      ...DEFAULT_EDITS,
      rotationQuarterTurns: 1 as const,
      flipHorizontal: 1 as const,
    };
    const repository = await commitVerifiedImageRevision(root, edits, 'Orient source', FIRST_TIME);
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;

    const first = await renderRepository(app, repository);
    const second = await renderRepository(app, repository);
    const decoded = decodePngSourceBytes(first.rawPayload);

    expect(first.statusCode).toBe(200);
    expect([decoded.width, decoded.height]).toEqual([1, 2]);
    expect(Array.from(decoded.rgba)).toEqual([100, 150, 200, 128, 10, 20, 30, 255]);
    expect(first.headers['x-imagevc-revision-id']).toBe(revisionId);
    expect(first.headers['x-imagevc-snapshot-id']).toBe(snapshotId);
    expect(first.headers.etag).toBe(`"${snapshotId}"`);
    expect(first.headers['x-imagevc-renderer-semantics']).toBe('imagevc-rgba-v5');
    expect(second.rawPayload).toEqual(first.rawPayload);
  });

  it('crops exact source pixels before orientation and caches by verified snapshot', async () => {
    const { app, store, renderer } = await createRouteApp();
    await store.put(sourcePng);
    const root = await createRoot();
    const edits = {
      ...DEFAULT_EDITS,
      cropEnabled: 1 as const,
      cropX: 1,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
      rotationQuarterTurns: 1 as const,
    };
    const repository = await commitVerifiedImageRevision(root, edits, 'Crop source', FIRST_TIME);
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;

    const response = await renderRepository(app, repository);
    const decoded = decodePngSourceBytes(response.rawPayload);
    expect(response.statusCode).toBe(200);
    expect([decoded.width, decoded.height]).toEqual([1, 1]);
    expect(Array.from(decoded.rgba)).toEqual([100, 150, 200, 128]);
    expect(response.headers.etag).toBe(`"${snapshotId}"`);
    expect(response.headers['x-imagevc-revision-id']).toBe(revisionId);
    expect(response.headers['x-imagevc-renderer-semantics']).toBe('imagevc-rgba-v5');

    const render = vi.spyOn(renderer, 'render');
    const notModified = await renderRepository(app, repository, revisionId, {
      'if-none-match': `"${snapshotId}"`,
    });
    expect(notModified.statusCode).toBe(304);
    expect(notModified.rawPayload.byteLength).toBe(0);
    expect(notModified.headers.etag).toBe(`"${snapshotId}"`);
    expect(notModified.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(notModified.headers['x-imagevc-source-hash']).toBe(sourceHash);
    expect(notModified.headers['x-imagevc-revision-id']).toBe(revisionId);
    expect(notModified.headers['x-imagevc-snapshot-id']).toBe(snapshotId);
    expect(notModified.headers['x-imagevc-renderer-semantics']).toBe('imagevc-rgba-v5');
    expect(render).not.toHaveBeenCalled();
  });

  it('rejects a structurally valid crop outside the stored source dimensions', async () => {
    const { app, store, renderer } = await createRouteApp();
    const render = vi.spyOn(renderer, 'render');
    await store.put(sourcePng);
    const root = await createRoot();
    const repository = await commitVerifiedImageRevision(
      root,
      {
        ...DEFAULT_EDITS,
        cropEnabled: 1,
        cropX: 2,
        cropY: 0,
        cropWidth: 1,
        cropHeight: 1,
      },
      'Invalid crop context',
      FIRST_TIME,
    );
    const response = await renderRepository(app, repository);
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: 'invalid_crop',
      message: 'The verified snapshot crop is outside the stored source dimensions.',
    });
    expect(response.body).not.toContain(sourceHash);
    expect(render).not.toHaveBeenCalled();
  });

  it('rejects an out-of-bounds crop before reusing its exact snapshot ETag', async () => {
    const store = new RecordingBlobStore();
    await store.put(sourcePng);
    const render = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const { app } = await createRouteApp({
      blobStore: store,
      pngBitmapRenderer: { render },
    });
    const root = await createRoot();
    const repository = await commitVerifiedImageRevision(
      root,
      {
        ...DEFAULT_EDITS,
        cropEnabled: 1,
        cropX: 2,
        cropY: 0,
        cropWidth: 1,
        cropHeight: 1,
      },
      'Invalid crop context with ETag',
      FIRST_TIME,
    );
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;

    const response = await renderRepository(app, repository, revisionId, {
      'if-none-match': `"${snapshotId}"`,
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: 'invalid_crop',
      message: 'The verified snapshot crop is outside the stored source dimensions.',
    });
    expect(response.headers.etag).toBeUndefined();
    expect(response.body).not.toContain(sourceHash);
    expect(response.body).not.toContain('stack');
    expect(response.body).not.toContain('tenant');
    expect(render).not.toHaveBeenCalled();
  });

  it('rejects malformed grouped tone settings before reusing a snapshot ETag', async () => {
    const store = new RecordingBlobStore();
    await store.put(sourcePng);
    const render = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const { app } = await createRouteApp({ blobStore: store, pngBitmapRenderer: { render } });
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;
    const malformed = structuredClone(repository);
    malformed.snapshots[snapshotId]!.edits = {
      ...malformed.snapshots[snapshotId]!.edits,
      channelGainsEnabled: 1,
      redGain: 401,
    };

    const response = await renderRepository(app, malformed, revisionId, {
      'if-none-match': `"${snapshotId}"`,
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().error).toBe('invalid_repository');
    expect(response.headers.etag).toBeUndefined();
    expect(response.body).not.toContain(sourceHash);
    expect(render).not.toHaveBeenCalled();
  });

  it('rejects a server-limit resize before reusing its exact snapshot ETag', async () => {
    const store = new RecordingBlobStore();
    await store.put(sourcePng);
    const render = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const { app } = await createRouteApp({
      blobStore: store,
      pngBitmapRenderer: { render },
      maxPixels: 4,
    });
    const root = await createRoot();
    const repository = await commitVerifiedImageRevision(
      root,
      {
        ...DEFAULT_EDITS,
        resizeEnabled: 1,
        resizeWidth: 3,
        resizeHeight: 2,
      },
      'Resize beyond server output limit',
      FIRST_TIME,
    );
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;
    const response = await renderRepository(app, repository, revisionId, {
      'if-none-match': `"${snapshotId}"`,
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: 'invalid_resize',
      message: 'The verified snapshot resize exceeds the supported render output limits.',
    });
    expect(response.headers.etag).toBeUndefined();
    expect(response.body).not.toContain(sourceHash);
    expect(render).not.toHaveBeenCalled();
  });

  it('reuses a valid resized snapshot ETag without invoking the renderer', async () => {
    const store = new RecordingBlobStore();
    await store.put(sourcePng);
    const render = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const { app } = await createRouteApp({ blobStore: store, pngBitmapRenderer: { render } });
    const root = await createRoot();
    const repository = await commitVerifiedImageRevision(
      root,
      {
        ...DEFAULT_EDITS,
        resizeEnabled: 1,
        resizeWidth: 4,
        resizeHeight: 2,
      },
      'Valid resize ETag',
      FIRST_TIME,
    );
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;
    const response = await renderRepository(app, repository, revisionId, {
      'if-none-match': `"${snapshotId}"`,
    });
    expect(response.statusCode).toBe(304);
    expect(response.rawPayload.byteLength).toBe(0);
    expect(response.headers.etag).toBe(`"${snapshotId}"`);
    expect(response.headers['x-imagevc-renderer-semantics']).toBe('imagevc-rgba-v5');
    expect(render).not.toHaveBeenCalled();
  });

  it('shares bytes and snapshot ETags across metadata-only revisions', async () => {
    const { app, store } = await createRouteApp();
    await store.put(sourcePng);
    const root = await createRoot();
    const rootId = root.branches.main!;
    const committed = await commitVerifiedImageRevision(
      root,
      DEFAULT_EDITS,
      'Review metadata',
      FIRST_TIME,
    );
    const metadataId = committed.branches.main!;

    const rootResponse = await renderRepository(app, committed, rootId);
    const metadataResponse = await renderRepository(app, committed, metadataId);

    expect(metadataId).not.toBe(rootId);
    expect(metadataResponse.rawPayload).toEqual(rootResponse.rawPayload);
    expect(metadataResponse.headers.etag).toBe(rootResponse.headers.etag);
    expect(rootResponse.headers['x-imagevc-revision-id']).toBe(rootId);
    expect(metadataResponse.headers['x-imagevc-revision-id']).toBe(metadataId);
  });

  it('renders verified branch and ordered-parent merge revisions', async () => {
    const { app, store } = await createRouteApp();
    await store.put(sourcePng);
    const repository = await createMergeRepository();
    const mergeId = repository.branches.main!;
    const merge = repository.revisions[mergeId]!;
    const incomingId = repository.branches.incoming!;

    const branchResponse = await renderRepository(app, repository, incomingId);
    const mergeResponse = await renderRepository(app, repository, mergeId);

    expect(branchResponse.statusCode).toBe(200);
    expect(mergeResponse.statusCode).toBe(200);
    expect(merge.parentId).not.toBeNull();
    expect(merge.mergeParentId).toBe(incomingId);
    expect(mergeResponse.headers['x-imagevc-revision-id']).toBe(mergeId);
  });

  it('returns 304 only for an exact snapshot ETag and never renders that response', async () => {
    const store = new RecordingBlobStore();
    await store.put(sourcePng);
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;
    const render = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const observer = { onRender: vi.fn() };
    const { app } = await createRouteApp({
      blobStore: store,
      pngBitmapRenderer: { render },
      observer,
    });

    const response = await renderRepository(app, repository, revisionId, {
      'if-none-match': `"${snapshotId}"`,
    });

    expect(response.statusCode).toBe(304);
    expect(response.rawPayload.byteLength).toBe(0);
    expect(response.headers.etag).toBe(`"${snapshotId}"`);
    expect(response.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(response.headers['x-imagevc-revision-id']).toBe(revisionId);
    expect(response.headers['x-imagevc-snapshot-id']).toBe(snapshotId);
    expect(render).not.toHaveBeenCalled();
    expect(observer.onRender).toHaveBeenCalledWith('not_modified', 'etag_match');

    const weakMatch = await renderRepository(app, repository, revisionId, {
      'if-none-match': `W/"${snapshotId}"`,
    });
    expect(weakMatch.statusCode).toBe(200);
    expect(render).toHaveBeenCalledOnce();
  });

  it('strictly validates path identifiers and the exact request body', async () => {
    const { app } = await createRouteApp();
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const invalidSource = await app.inject({
      method: 'POST',
      url: renderUrl('not-a-hash', revisionId),
      payload: { repository },
    });
    const invalidRevision = await app.inject({
      method: 'POST',
      url: renderUrl(sourceHash, 'rev-1234'),
      payload: { repository },
    });
    const extraField = await app.inject({
      method: 'POST',
      url: renderUrl(sourceHash, revisionId),
      payload: { repository, edits: DEFAULT_EDITS },
    });

    expect(invalidSource.json().error).toBe('invalid_source_hash');
    expect(invalidRevision.json().error).toBe('invalid_revision_id');
    expect(extraField.statusCode).toBe(400);
    expect(extraField.json().error).toBe('invalid_request');
  });

  it('returns stable JSON for unsupported media types and malformed JSON', async () => {
    const { app } = await createRouteApp();
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const unsupported = await app.inject({
      method: 'POST',
      url: renderUrl(sourceHash, revisionId),
      headers: { 'content-type': 'text/plain' },
      payload: JSON.stringify({ repository }),
    });
    const malformed = await app.inject({
      method: 'POST',
      url: renderUrl(sourceHash, revisionId),
      headers: { 'content-type': 'application/json' },
      payload: '{"repository":',
    });

    expect(unsupported.statusCode).toBe(415);
    expect(unsupported.headers['content-type']).toContain('application/json');
    expect(unsupported.json().error).toBe('invalid_request');
    expect(malformed.statusCode).toBe(400);
    expect(malformed.headers['content-type']).toContain('application/json');
    expect(malformed.json().error).toBe('invalid_request');
    expect(malformed.body).not.toContain('stack');
  });

  it('rejects a large image/png render body before parsing or touching dependencies', async () => {
    const store = new RecordingBlobStore();
    const render = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const { app } = await createRouteApp({
      blobStore: store,
      pngBitmapRenderer: { render },
      maxSourceBytes: 4,
    });
    const repository = await createRoot();
    const revisionId = repository.branches.main!;

    const response = await app.inject({
      method: 'POST',
      url: renderUrl(sourceHash, revisionId),
      headers: { 'content-type': 'image/png' },
      payload: Buffer.alloc(128, 1),
    });

    expect(response.statusCode).toBe(415);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.json().error).toBe('invalid_request');
    expect(store.getCalls).toBe(0);
    expect(store.putCalls).toBe(0);
    expect(render).not.toHaveBeenCalled();
  });

  it('rejects source mismatch and cryptographically tampered repository content', async () => {
    const { app } = await createRouteApp();
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const mismatch = await app.inject({
      method: 'POST',
      url: renderUrl(`sha256:${'f'.repeat(64)}`, revisionId),
      payload: { repository },
    });
    const tampered = structuredClone(repository);
    tampered.revisions[revisionId]!.message = 'Tampered';
    const invalidRepository = await renderRepository(app, tampered);

    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error).toBe('repository_source_mismatch');
    expect(invalidRepository.statusCode).toBe(422);
    expect(invalidRepository.json().error).toBe('invalid_repository');
  });

  it.each(repositoryTamperCases)(
    'rejects cryptographically tampered $name content',
    async ({ tamper }) => {
      const { app } = await createRouteApp();
      const repository = await createMergeRepository();
      const revisionId = repository.branches.main!;
      tamper(repository, revisionId);

      const response = await renderRepository(app, repository, revisionId);

      expect(response.statusCode).toBe(422);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.json().error).toBe('invalid_repository');
      expect(response.headers.etag).toBeUndefined();
      expect(response.body).not.toContain('stack');
    },
  );

  it('reports unknown revisions and missing source blobs without internal details', async () => {
    const { app } = await createRouteApp();
    const repository = await createRoot();
    const missingId = `imagevc-revision-v1-sha256:${'f'.repeat(64)}`;
    const unknown = await renderRepository(app, repository, missingId);
    const missingSource = await renderRepository(app, repository);

    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBe('revision_not_found');
    expect(missingSource.statusCode).toBe(404);
    expect(missingSource.json().error).toBe('source_not_found');
    expect(missingSource.body).not.toContain('blob');
  });

  it('validates invalid stored PNG and pixel limits before exact ETag reuse', async () => {
    const invalid = Uint8Array.from([1, 2, 3, 4]);
    const invalidHash = computeBlobHash(invalid);
    const invalidStore = new RecordingBlobStore();
    await invalidStore.put(invalid);
    const invalidRender = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const invalidApp = await createRouteApp({
      blobStore: invalidStore,
      pngBitmapRenderer: { render: invalidRender },
    });
    const invalidRepository = await createRoot(invalidHash);
    const invalidRevisionId = invalidRepository.branches.main!;
    const invalidSnapshotId = invalidRepository.revisions[invalidRevisionId]!.snapshotId;

    const limitedStore = new RecordingBlobStore();
    await limitedStore.put(sourcePng);
    const limitedRender = vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3]));
    const limitedApp = await createRouteApp({
      blobStore: limitedStore,
      pngBitmapRenderer: { render: limitedRender },
      maxPixels: 1,
    });
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const snapshotId = repository.revisions[revisionId]!.snapshotId;

    const invalidResponse = await renderRepository(
      invalidApp.app,
      invalidRepository,
      invalidRevisionId,
      { 'if-none-match': `"${invalidSnapshotId}"` },
    );
    const limitedResponse = await renderRepository(limitedApp.app, repository, revisionId, {
      'if-none-match': `"${snapshotId}"`,
    });

    expect(invalidResponse.statusCode).toBe(415);
    expect(invalidResponse.headers['content-type']).toContain('application/json');
    expect(invalidResponse.headers.etag).toBeUndefined();
    expect(invalidResponse.headers['cache-control']).toBeUndefined();
    expect(invalidResponse.headers['x-imagevc-revision-id']).toBeUndefined();
    expect(invalidResponse.json().error).toBe('invalid_png');
    expect(limitedResponse.statusCode).toBe(422);
    expect(limitedResponse.json().error).toBe('render_pixel_limit');
    expect(invalidRender).not.toHaveBeenCalled();
    expect(limitedRender).not.toHaveBeenCalled();
  });

  it('runs authorization before repository parsing', async () => {
    const ensureAuthorized = vi.fn((_request: FastifyRequest, reply: FastifyReply) => {
      reply.status(401).send({ error: 'unauthorized' });
      return false;
    });
    const { app } = await createRouteApp({ ensureAuthorized });

    const response = await app.inject({
      method: 'POST',
      url: renderUrl(sourceHash, `imagevc-revision-v1-sha256:${'0'.repeat(64)}`),
      headers: { 'content-type': 'application/json' },
      payload: { repository: 'not validated' },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'unauthorized' });
    expect(ensureAuthorized).toHaveBeenCalledOnce();
  });
});

describe('verified render route composition', () => {
  it('applies the render-scoped rate limiter to verified revision POST requests', async () => {
    const runtime = createServer({
      env: {
        IMAGEVC_DISABLE_HTTP_LOGS: 'true',
        IMAGEVC_RATE_LIMIT_ENABLED: 'true',
        IMAGEVC_RATE_LIMIT_WINDOW_MS: '1000',
        IMAGEVC_RATE_LIMIT_MAX: '1',
        IMAGEVC_RATE_LIMIT_SCOPE: 'render_only',
      },
      fastify: { logger: false },
    });
    const repository = await createRoot();
    const revisionId = repository.branches.main!;
    const request = {
      method: 'POST' as const,
      url: renderUrl(sourceHash, revisionId),
      headers: { 'content-type': 'application/json' },
      payload: { repository },
    };

    try {
      await runtime.initialize();
      const first = await runtime.app.inject(request);
      const limited = await runtime.app.inject(request);

      expect(first.statusCode).toBe(404);
      expect(first.json().error).toBe('source_not_found');
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error).toBe('rate_limited');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await runtime.stop();
    }
  });
});
