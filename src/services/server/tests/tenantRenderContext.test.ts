import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_EDITS, PngBitmapRenderer, encodePng } from '@imagevc/engine';
import { MemoryBlobStore, type BlobStore } from '@imagevc/storage';
import { afterEach, describe, expect, it } from 'vitest';

import type { ImageVcPrincipal } from '../src/auth.js';
import { createTenantRenderContextResolver } from '../src/tenantRenderContext.js';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

const createTemporaryRoot = async (): Promise<string> => {
  const root = await fs.mkdtemp(join(tmpdir(), 'imagevc-tenant-context-'));
  temporaryRoots.push(root);
  return root;
};

const principal = (tenantId: string): ImageVcPrincipal =>
  ({ tenantId }) as unknown as ImageVcPrincipal;

const fixturePng = encodePng({
  width: 1,
  height: 1,
  data: Uint8Array.from([20, 40, 60, 255]),
});

describe('tenant render contexts', () => {
  it('caches one default memory context for a validated tenant', () => {
    const resolver = createTenantRenderContextResolver({
      blobStorage: { mode: 'memory' },
    });

    const first = resolver.resolve(principal('tenant-alpha'));
    const second = resolver.resolve(principal('tenant-alpha'));

    expect(second).toBe(first);
    expect(first.blobStore).toBeInstanceOf(MemoryBlobStore);
    expect(first.pngBitmapRenderer).toBeDefined();
  });

  it('fails closed for a manufactured principal with an invalid tenant id', () => {
    const resolver = createTenantRenderContextResolver({
      blobStorage: { mode: 'memory' },
    });

    expect(() => resolver.resolve(principal('../another-tenant'))).toThrow(
      'Authenticated principal is required.',
    );
  });

  it('creates distinct memory contexts whose matching content hashes remain independent', async () => {
    const resolver = createTenantRenderContextResolver({
      blobStorage: { mode: 'memory' },
    });
    const alpha = resolver.resolve(principal('tenant-alpha'));
    const beta = resolver.resolve(principal('tenant-beta'));

    const alphaHash = await alpha.blobStore.put(fixturePng);
    const betaHash = await beta.blobStore.put(fixturePng);

    expect(alpha).not.toBe(beta);
    expect(alpha.blobStore).not.toBe(beta.blobStore);
    expect(alpha.pngBitmapRenderer).not.toBe(beta.pngBitmapRenderer);
    expect(alphaHash).toBe(betaHash);
    await expect(alpha.blobStore.get(alphaHash)).resolves.toEqual(fixturePng);
    await expect(beta.blobStore.get(betaHash)).resolves.toEqual(fixturePng);
  });

  it('isolates a tenant source from every other memory context and its renderer', async () => {
    const resolver = createTenantRenderContextResolver({
      blobStorage: { mode: 'memory' },
    });
    const alpha = resolver.resolve(principal('tenant-alpha'));
    const beta = resolver.resolve(principal('tenant-beta'));
    const sourceHash = await alpha.blobStore.put(fixturePng);

    await expect(alpha.pngBitmapRenderer.render(sourceHash, DEFAULT_EDITS)).resolves.toBeInstanceOf(
      Uint8Array,
    );
    await expect(beta.blobStore.get(sourceHash)).rejects.toThrow(/missing blob/);
    await expect(beta.pngBitmapRenderer.render(sourceHash, DEFAULT_EDITS)).rejects.toThrow(
      /missing blob/,
    );
  });

  it('derives each file-store root from the configured root without exposing it on contexts', () => {
    const configuredRoot = join('configured', 'blob-root');
    const requestedRoots: string[] = [];
    const resolver = createTenantRenderContextResolver({
      blobStorage: { mode: 'file', root: configuredRoot },
      fileBlobStoreFactory: (root) => {
        requestedRoots.push(root);
        return new MemoryBlobStore();
      },
    });

    const alpha = resolver.resolve(principal('tenant-alpha'));
    resolver.resolve(principal('tenant-beta'));

    expect(requestedRoots).toEqual([
      join(configuredRoot, 'tenants', 'tenant-alpha', 'blobs'),
      join(configuredRoot, 'tenants', 'tenant-beta', 'blobs'),
    ]);
    expect(Object.keys(alpha).sort()).toEqual(['blobStore', 'pngBitmapRenderer']);
  });

  it('uses injected store and renderer factories while retaining a shared store within the context', () => {
    const store = new MemoryBlobStore();
    let memoryFactoryCalls = 0;
    let rendererStore: BlobStore | undefined;
    let rendererOptions: object | undefined;
    const resolver = createTenantRenderContextResolver({
      blobStorage: { mode: 'memory' },
      pngBitmapRendererOptions: { maxPixels: 123 },
      memoryBlobStoreFactory: () => {
        memoryFactoryCalls += 1;
        return store;
      },
      pngBitmapRendererFactory: (blobStore, options) => {
        rendererStore = blobStore;
        rendererOptions = options;
        return new PngBitmapRenderer(blobStore, options);
      },
    });

    const context = resolver.resolve(principal('tenant-alpha'));
    const cached = resolver.resolve(principal('tenant-alpha'));

    expect(context.blobStore).toBe(store);
    expect(cached).toBe(context);
    expect(memoryFactoryCalls).toBe(1);
    expect(rendererStore).toBe(store);
    expect(rendererOptions).toEqual({ maxPixels: 123 });
  });

  it.each(['configured root', 'tenant collection', 'tenant directory', 'blob directory'] as const)(
    'rejects a symbolic-link %s before file storage when the platform allows it',
    async (linkPosition) => {
      const sandbox = await createTemporaryRoot();
      const configuredRoot = join(sandbox, 'configured');
      const tenantRoot = join(configuredRoot, 'tenants', 'tenant-alpha');
      const outside = join(sandbox, 'outside');
      const blobRoot = join(tenantRoot, 'blobs');
      await fs.mkdir(outside, { recursive: true });

      let linkPath: string;
      if (linkPosition === 'configured root') {
        linkPath = configuredRoot;
      } else if (linkPosition === 'tenant collection') {
        await fs.mkdir(configuredRoot, { recursive: true });
        linkPath = join(configuredRoot, 'tenants');
      } else if (linkPosition === 'tenant directory') {
        await fs.mkdir(join(configuredRoot, 'tenants'), { recursive: true });
        linkPath = tenantRoot;
      } else {
        await fs.mkdir(tenantRoot, { recursive: true });
        linkPath = blobRoot;
      }

      try {
        await fs.symlink(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EACCES' || code === 'EPERM' || code === 'ENOSYS') return;
        throw error;
      }

      const resolver = createTenantRenderContextResolver({
        blobStorage: { mode: 'file', root: configuredRoot },
      });
      const context = resolver.resolve(principal('tenant-alpha'));

      await expect(context.blobStore.put(fixturePng)).rejects.toThrow(
        /must not be a symbolic link/,
      );
      try {
        await context.blobStore.put(fixturePng);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).not.toContain(configuredRoot);
        expect(message).not.toContain('tenant-alpha');
      }
    },
  );
});
