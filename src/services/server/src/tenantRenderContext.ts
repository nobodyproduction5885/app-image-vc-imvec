import { promises as fs } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { PngBitmapRenderer, type PngBitmapRendererOptions } from '@imagevc/engine';
import { FileBlobStore, MemoryBlobStore, type BlobStore } from '@imagevc/storage';

import { TENANT_ID_PATTERN, type ImageVcPrincipal } from './auth.js';
import type { BlobStorageConfig } from './config.js';

/**
 * The render resources belonging to one validated tenant.
 *
 * This intentionally exposes only storage and rendering capabilities. Storage
 * roots and tenant identifiers must not escape into route-level dependencies.
 */
export interface TenantRenderContext {
  readonly blobStore: BlobStore;
  readonly pngBitmapRenderer: PngBitmapRenderer;
}

/** Resolves the lazily-created render context for an authenticated tenant. */
export interface TenantRenderContextResolver {
  resolve(principal: ImageVcPrincipal): TenantRenderContext;
}

export interface TenantRenderContextResolverOptions {
  readonly blobStorage: BlobStorageConfig;
  readonly pngBitmapRendererOptions?: PngBitmapRendererOptions;
  readonly memoryBlobStoreFactory?: () => BlobStore;
  readonly fileBlobStoreFactory?: (root: string) => BlobStore;
  readonly pngBitmapRendererFactory?: (
    blobStore: BlobStore,
    options: PngBitmapRendererOptions,
  ) => PngBitmapRenderer;
}

const requireFileStorageRoot = (blobStorage: BlobStorageConfig): string => {
  const root = blobStorage.root;
  if (!root) {
    throw new Error('File blob storage requires a configured root.');
  }
  return root;
};

const pathIsWithin = (root: string, candidate: string): boolean => {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate === root || candidate.startsWith(prefix);
};

const requireSafeDirectory = async (
  path: string,
  label: 'configured root' | 'tenant collection' | 'tenant directory' | 'blob directory',
  containmentRoot?: string,
): Promise<string> => {
  try {
    await fs.mkdir(path, { mode: 0o700 });
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EEXIST') throw error;
  }

  const stat = await fs.lstat(path);
  if (stat.isSymbolicLink()) {
    throw new Error(`Tenant storage ${label} must not be a symbolic link.`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Tenant storage ${label} must be a directory.`);
  }
  const realPath = await fs.realpath(path);
  if (containmentRoot && !pathIsWithin(containmentRoot, realPath)) {
    throw new Error(`Tenant storage ${label} escapes its configured boundary.`);
  }
  return realPath;
};

const prepareTenantBlobRoot = async (
  configuredRoot: string,
  tenantId: ImageVcPrincipal['tenantId'],
): Promise<string> => {
  if (!TENANT_ID_PATTERN.test(tenantId)) {
    throw new Error('Authenticated principal is required.');
  }

  const configuredPath = resolve(configuredRoot);
  await fs.mkdir(configuredPath, { recursive: true, mode: 0o700 });
  const rootRealPath = await requireSafeDirectory(configuredPath, 'configured root');
  const tenantsRealPath = await requireSafeDirectory(
    join(rootRealPath, 'tenants'),
    'tenant collection',
    rootRealPath,
  );
  const tenantRealPath = await requireSafeDirectory(
    join(tenantsRealPath, tenantId),
    'tenant directory',
    rootRealPath,
  );
  return requireSafeDirectory(join(tenantRealPath, 'blobs'), 'blob directory', rootRealPath);
};

class ProtectedTenantFileBlobStore implements BlobStore {
  private delegate: Promise<FileBlobStore> | undefined;

  constructor(
    private readonly configuredRoot: string,
    private readonly tenantId: ImageVcPrincipal['tenantId'],
  ) {}

  private resolveDelegate(): Promise<FileBlobStore> {
    this.delegate ??= prepareTenantBlobRoot(this.configuredRoot, this.tenantId).then(
      (blobRoot) => new FileBlobStore(blobRoot),
    );
    return this.delegate;
  }

  async put(bytes: Uint8Array) {
    return (await this.resolveDelegate()).put(bytes);
  }

  async get(hash: Parameters<BlobStore['get']>[0]) {
    return (await this.resolveDelegate()).get(hash);
  }
}

/**
 * Creates a tenant-scoped render-context resolver.
 *
 * Contexts are lazily created and cached by the tenant ID of an already
 * validated principal. In file mode, each context is rooted at
 * `<configured-root>/tenants/<validated-id>/blobs`; in memory mode, each gets
 * its own MemoryBlobStore instance.
 */
export const createTenantRenderContextResolver = (
  options: TenantRenderContextResolverOptions,
): TenantRenderContextResolver => {
  const contexts = new Map<ImageVcPrincipal['tenantId'], TenantRenderContext>();
  const memoryBlobStoreFactory = options.memoryBlobStoreFactory ?? (() => new MemoryBlobStore());
  const fileBlobStoreFactory = options.fileBlobStoreFactory ?? ((root) => new FileBlobStore(root));
  const pngBitmapRendererFactory =
    options.pngBitmapRendererFactory ??
    ((blobStore, rendererOptions) => new PngBitmapRenderer(blobStore, rendererOptions));
  const rendererOptions = options.pngBitmapRendererOptions ?? {};
  const fileStorageRoot =
    options.blobStorage.mode === 'file' ? requireFileStorageRoot(options.blobStorage) : undefined;

  return {
    resolve(principal: ImageVcPrincipal): TenantRenderContext {
      const tenantId = principal.tenantId;
      if (!TENANT_ID_PATTERN.test(tenantId)) {
        throw new Error('Authenticated principal is required.');
      }
      const cached = contexts.get(tenantId);
      if (cached) return cached;

      const blobStore =
        options.blobStorage.mode === 'file'
          ? options.fileBlobStoreFactory
            ? fileBlobStoreFactory(join(fileStorageRoot!, 'tenants', tenantId, 'blobs'))
            : new ProtectedTenantFileBlobStore(fileStorageRoot!, tenantId)
          : memoryBlobStoreFactory();
      const context: TenantRenderContext = {
        blobStore,
        pngBitmapRenderer: pngBitmapRendererFactory(blobStore, rendererOptions),
      };
      contexts.set(tenantId, context);
      return context;
    },
  };
};
