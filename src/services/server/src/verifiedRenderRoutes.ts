import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  onRequestAsyncHookHandler,
} from 'fastify';
import {
  IMAGE_EDIT_SEMANTICS_VERSION,
  parseHash,
  parseRevisionId,
  renderedOutputDimensions,
  validateEditSettingsForFrame,
  validatePngSourceBytes,
  verifyVerifiedImageRepositoryState,
  type PngBitmapRenderer,
} from '@imagevc/engine';
import { computeBlobHash, type BlobStore } from '@imagevc/storage';

import { requireAuthenticatedPrincipal } from './auth.js';
import { type TenantRenderContextResolver } from './tenantRenderContext.js';

export const SERVER_MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const SERVER_MAX_PNG_PIXELS = 64 * 1024 * 1024;

type UploadResult = 'accepted' | 'rejected';
type RenderResult = 'success' | 'failure' | 'not_modified';

export interface VerifiedRenderRouteObserver {
  onUpload?(result: UploadResult, reason?: string): void;
  onRender?(result: RenderResult, reason?: string): void;
}

export interface VerifiedRenderRouteDependencies {
  /**
   * Resolve the blob store and renderer that belong to the authenticated tenant.
   *
   * New server integrations should provide this dependency. The legacy pair below is retained
   * for direct route-level consumers that have not yet adopted authenticated tenant contexts.
   */
  readonly resolveTenantRenderContext?: TenantRenderContextResolver;
  readonly blobStore?: BlobStore;
  readonly pngBitmapRenderer?: Pick<PngBitmapRenderer, 'render'>;
  readonly ensureAuthorized: (request: FastifyRequest, reply: FastifyReply) => boolean;
  readonly maxSourceBytes?: number;
  readonly maxPixels?: number;
  readonly observer?: VerifiedRenderRouteObserver;
}

type RouteOperation = 'upload' | 'render';

type RenderContext = {
  readonly blobStore: BlobStore;
  readonly pngBitmapRenderer: Pick<PngBitmapRenderer, 'render'>;
};

const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const validatePositiveLimit = (value: number, name: string): number => {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive safe integer.`);
  }
  return value;
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const isMissingBlobError = (error: unknown): boolean => /missing blob/i.test(errorMessage(error));

const isPixelLimitError = (error: unknown): boolean =>
  /pixel count|pixel limit|maxPixels/i.test(errorMessage(error));

const isInvalidPngError = (error: unknown): boolean =>
  /PNG|supported image/i.test(errorMessage(error));

const isInvalidCropError = (error: unknown): boolean =>
  /crop|source frame bounds/i.test(errorMessage(error));

const isInvalidResizeError = (error: unknown): boolean =>
  /resize|output dimensions|output pixel/i.test(errorMessage(error));

const notify = (
  observer: VerifiedRenderRouteObserver | undefined,
  operation: RouteOperation,
  result: UploadResult | RenderResult,
  reason?: string,
): void => {
  try {
    if (operation === 'upload') {
      if (reason === undefined) observer?.onUpload?.(result as UploadResult);
      else observer?.onUpload?.(result as UploadResult, reason);
    } else if (reason === undefined) {
      observer?.onRender?.(result as RenderResult);
    } else {
      observer?.onRender?.(result as RenderResult, reason);
    }
  } catch {
    // Observability must never alter an upload or render outcome.
  }
};

const sendError = (
  observer: VerifiedRenderRouteObserver | undefined,
  operation: RouteOperation,
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply => {
  notify(observer, operation, operation === 'upload' ? 'rejected' : 'failure', code);
  return reply.status(statusCode).send({ error: code, message });
};

const operationForRequest = (request: FastifyRequest): RouteOperation =>
  request.method === 'PUT' ? 'upload' : 'render';

const contentTypeEssence = (request: FastifyRequest): string | undefined => {
  const header = request.headers['content-type'];
  if (typeof header !== 'string') return undefined;
  return header.split(';', 1)[0]?.trim().toLowerCase();
};

const hasJsonContentType = (request: FastifyRequest): boolean =>
  contentTypeEssence(request) === 'application/json';

const authorizationHook = (
  dependencies: VerifiedRenderRouteDependencies,
  operation: RouteOperation,
): onRequestAsyncHookHandler => {
  return async (request, reply) => {
    if (dependencies.ensureAuthorized(request, reply)) return;
    notify(
      dependencies.observer,
      operation,
      operation === 'upload' ? 'rejected' : 'failure',
      'unauthorized',
    );
    return reply;
  };
};

const uploadContentTypeHook = (
  dependencies: VerifiedRenderRouteDependencies,
): onRequestAsyncHookHandler => {
  return async (request, reply) => {
    if (contentTypeEssence(request) === 'image/png') return;
    sendError(
      dependencies.observer,
      'upload',
      reply,
      415,
      'unsupported_media_type',
      'PNG uploads require Content-Type: image/png.',
    );
    return reply;
  };
};

const renderContentTypeHook = (
  dependencies: VerifiedRenderRouteDependencies,
): onRequestAsyncHookHandler => {
  return async (request, reply) => {
    if (hasJsonContentType(request)) return;
    sendError(
      dependencies.observer,
      'render',
      reply,
      415,
      'invalid_request',
      'Verified render requests require Content-Type: application/json.',
    );
    return reply;
  };
};

const setRenderHeaders = (
  reply: FastifyReply,
  sourceHash: string,
  revisionId: string,
  snapshotId: string,
): void => {
  reply
    .header('Content-Type', 'image/png')
    .header('Cache-Control', 'private, max-age=31536000, immutable')
    .header('ETag', `"${snapshotId}"`)
    .header('X-ImageVC-Source-Hash', sourceHash)
    .header('X-ImageVC-Revision-ID', revisionId)
    .header('X-ImageVC-Snapshot-ID', snapshotId)
    .header('X-ImageVC-Renderer-Semantics', IMAGE_EDIT_SEMANTICS_VERSION);
};

/**
 * Register authenticated, content-addressed PNG upload and verified-revision render routes.
 *
 * The image/png content parser is encapsulated with these routes so existing JSON routes retain
 * their current parser behavior.
 */
export const registerVerifiedRenderRoutes = (
  app: FastifyInstance,
  dependencies: VerifiedRenderRouteDependencies,
): void => {
  const maxSourceBytes = validatePositiveLimit(
    dependencies.maxSourceBytes ?? SERVER_MAX_SOURCE_BYTES,
    'maxSourceBytes',
  );
  const maxPixels = validatePositiveLimit(
    dependencies.maxPixels ?? SERVER_MAX_PNG_PIXELS,
    'maxPixels',
  );
  const hasLegacyBlobStore = dependencies.blobStore !== undefined;
  const hasLegacyRenderer = dependencies.pngBitmapRenderer !== undefined;
  if (hasLegacyBlobStore !== hasLegacyRenderer) {
    throw new Error(
      'blobStore and pngBitmapRenderer must be provided together when using legacy route dependencies.',
    );
  }
  const legacyRenderContext: RenderContext | undefined =
    hasLegacyBlobStore && hasLegacyRenderer
      ? {
          blobStore: dependencies.blobStore!,
          pngBitmapRenderer: dependencies.pngBitmapRenderer!,
        }
      : undefined;
  if (!dependencies.resolveTenantRenderContext && !legacyRenderContext) {
    throw new Error(
      'resolveTenantRenderContext or legacy blobStore and pngBitmapRenderer dependencies are required.',
    );
  }

  const resolveRenderContext = async (request: FastifyRequest): Promise<RenderContext> => {
    if (!dependencies.resolveTenantRenderContext) return legacyRenderContext!;
    return dependencies.resolveTenantRenderContext.resolve(requireAuthenticatedPrincipal(request));
  };

  app.register(async (routes) => {
    routes.addContentTypeParser(
      'image/png',
      { parseAs: 'buffer', bodyLimit: maxSourceBytes },
      (_request, body, done) => {
        done(null, new Uint8Array(body as Uint8Array));
      },
    );

    routes.setErrorHandler((error, request, reply) => {
      const operation = operationForRequest(request);
      const candidateStatusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error
          ? error.statusCode
          : undefined;
      const statusCode = typeof candidateStatusCode === 'number' ? candidateStatusCode : undefined;
      if (statusCode === 413) {
        const code = operation === 'upload' ? 'source_too_large' : 'invalid_request';
        sendError(
          dependencies.observer,
          operation,
          reply,
          413,
          code,
          operation === 'upload'
            ? `PNG source exceeds the ${maxSourceBytes}-byte upload limit.`
            : 'The verified render request body is too large.',
        );
        return;
      }
      if (statusCode === 415) {
        const code = operation === 'upload' ? 'unsupported_media_type' : 'invalid_request';
        sendError(
          dependencies.observer,
          operation,
          reply,
          415,
          code,
          operation === 'upload'
            ? 'PNG uploads require Content-Type: image/png.'
            : 'Verified render requests require Content-Type: application/json.',
        );
        return;
      }
      if (statusCode === 400) {
        sendError(
          dependencies.observer,
          operation,
          reply,
          400,
          operation === 'upload' ? 'source_required' : 'invalid_request',
          operation === 'upload'
            ? 'A non-empty PNG source body is required.'
            : 'The verified render request body is invalid JSON.',
        );
        return;
      }
      sendError(
        dependencies.observer,
        operation,
        reply,
        500,
        operation === 'upload' ? 'source_store_failure' : 'render_failure',
        operation === 'upload'
          ? 'The PNG source could not be stored.'
          : 'The verified revision could not be rendered.',
      );
    });

    routes.put(
      '/render/sources/:sourceHash',
      {
        onRequest: [authorizationHook(dependencies, 'upload'), uploadContentTypeHook(dependencies)],
      },
      async (request, reply) => {
        let renderContext: RenderContext;
        try {
          renderContext = await resolveRenderContext(request);
        } catch {
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            500,
            'source_store_failure',
            'The source PNG could not be stored.',
          );
        }

        let sourceHash;
        try {
          sourceHash = parseHash((request.params as { sourceHash?: unknown }).sourceHash);
        } catch {
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            400,
            'invalid_source_hash',
            'The sourceHash path parameter must be a lowercase SHA-256 content hash.',
          );
        }

        if (!(request.body instanceof Uint8Array)) {
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            415,
            'unsupported_media_type',
            'PNG uploads require Content-Type: image/png.',
          );
        }
        const sourceBytes = request.body;
        if (sourceBytes.byteLength === 0) {
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            400,
            'source_required',
            'A non-empty PNG source body is required.',
          );
        }
        if (sourceBytes.byteLength > maxSourceBytes) {
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            413,
            'source_too_large',
            `PNG source exceeds the ${maxSourceBytes}-byte upload limit.`,
          );
        }

        const actualHash = computeBlobHash(sourceBytes);
        if (actualHash !== sourceHash) {
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            409,
            'source_hash_mismatch',
            'The uploaded PNG bytes do not match the source hash in the request path.',
          );
        }

        let imageInfo;
        try {
          imageInfo = validatePngSourceBytes(sourceBytes, { maxPixels });
        } catch (error) {
          if (isPixelLimitError(error)) {
            return sendError(
              dependencies.observer,
              'upload',
              reply,
              422,
              'source_pixel_limit',
              `The PNG exceeds the ${maxPixels}-pixel server limit.`,
            );
          }
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            415,
            'invalid_png',
            'The uploaded source is not a valid supported PNG image.',
          );
        }

        try {
          const storedHash = await renderContext.blobStore.put(new Uint8Array(sourceBytes));
          if (storedHash !== sourceHash) {
            return sendError(
              dependencies.observer,
              'upload',
              reply,
              500,
              'source_store_failure',
              'The source store did not preserve the expected content identity.',
            );
          }
        } catch {
          return sendError(
            dependencies.observer,
            'upload',
            reply,
            500,
            'source_store_failure',
            'The PNG source could not be stored.',
          );
        }

        notify(dependencies.observer, 'upload', 'accepted');
        return reply.status(201).send({
          sourceHash,
          mediaType: 'image/png',
          byteLength: sourceBytes.byteLength,
          width: imageInfo.width,
          height: imageInfo.height,
          rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
        });
      },
    );

    routes.post(
      '/render/sources/:sourceHash/revisions/:revisionId',
      {
        onRequest: [authorizationHook(dependencies, 'render'), renderContentTypeHook(dependencies)],
      },
      async (request, reply) => {
        let renderContext: RenderContext;
        try {
          renderContext = await resolveRenderContext(request);
        } catch {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            500,
            'render_failure',
            'The verified revision could not be rendered.',
          );
        }

        let sourceHash;
        try {
          sourceHash = parseHash((request.params as { sourceHash?: unknown }).sourceHash);
        } catch {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            400,
            'invalid_source_hash',
            'The sourceHash path parameter must be a lowercase SHA-256 content hash.',
          );
        }

        let revisionId;
        try {
          revisionId = parseRevisionId((request.params as { revisionId?: unknown }).revisionId);
        } catch {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            400,
            'invalid_revision_id',
            'The revisionId path parameter must be a verified ImageVC revision ID.',
          );
        }

        if (!hasJsonContentType(request)) {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            415,
            'invalid_request',
            'Verified render requests require Content-Type: application/json.',
          );
        }

        if (
          !isRecord(request.body) ||
          Object.keys(request.body).length !== 1 ||
          !hasOwn(request.body, 'repository')
        ) {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            400,
            'invalid_request',
            'The request body must contain exactly one repository field.',
          );
        }

        let repository;
        try {
          repository = await verifyVerifiedImageRepositoryState(request.body.repository);
        } catch (error) {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            422,
            'invalid_repository',
            `Verified repository validation failed: ${errorMessage(error)}`,
          );
        }

        if (repository.sourceHash !== sourceHash) {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            409,
            'repository_source_mismatch',
            'The verified repository source hash does not match the request path.',
          );
        }

        const revision = hasOwn(repository.revisions, revisionId)
          ? repository.revisions[revisionId]
          : undefined;
        if (!revision) {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            404,
            'revision_not_found',
            'The requested verified revision does not exist in this repository.',
          );
        }
        const snapshot = hasOwn(repository.snapshots, revision.snapshotId)
          ? repository.snapshots[revision.snapshotId]
          : undefined;
        if (!snapshot) {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            404,
            'snapshot_not_found',
            'The requested verified revision references a missing snapshot.',
          );
        }

        let sourceBytes: Uint8Array;
        try {
          sourceBytes = await renderContext.blobStore.get(sourceHash);
        } catch (error) {
          return sendError(
            dependencies.observer,
            'render',
            reply,
            isMissingBlobError(error) ? 404 : 500,
            isMissingBlobError(error) ? 'source_not_found' : 'render_failure',
            isMissingBlobError(error)
              ? 'The source PNG has not been uploaded.'
              : 'The source PNG could not be read.',
          );
        }

        try {
          const sourceDimensions = validatePngSourceBytes(sourceBytes, { maxPixels });
          validateEditSettingsForFrame(
            snapshot.edits,
            sourceDimensions.width,
            sourceDimensions.height,
          );
          const outputDimensions = renderedOutputDimensions(
            sourceDimensions.width,
            sourceDimensions.height,
            snapshot.edits,
          );
          if (outputDimensions.width * outputDimensions.height > maxPixels) {
            throw new RangeError('The resize output pixel count exceeds the server limit.');
          }
        } catch (error) {
          if (isInvalidResizeError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              422,
              'invalid_resize',
              'The verified snapshot resize exceeds the supported render output limits.',
            );
          }
          if (isPixelLimitError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              422,
              'render_pixel_limit',
              `The source PNG exceeds the ${maxPixels}-pixel server render limit.`,
            );
          }
          if (isInvalidCropError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              422,
              'invalid_crop',
              'The verified snapshot crop is outside the stored source dimensions.',
            );
          }
          if (isInvalidPngError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              415,
              'invalid_png',
              'The stored source is not a valid supported PNG image.',
            );
          }
          return sendError(
            dependencies.observer,
            'render',
            reply,
            500,
            'render_failure',
            'The verified revision could not be rendered.',
          );
        }

        const etag = `"${snapshot.id}"`;
        if (request.headers['if-none-match'] === etag) {
          setRenderHeaders(reply, sourceHash, revision.id, snapshot.id);
          notify(dependencies.observer, 'render', 'not_modified', 'etag_match');
          return reply.status(304).send();
        }

        let rendered: Uint8Array;
        try {
          rendered = await renderContext.pngBitmapRenderer.render(sourceHash, snapshot.edits);
        } catch (error) {
          if (isMissingBlobError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              404,
              'source_not_found',
              'The source PNG has not been uploaded.',
            );
          }
          if (isInvalidResizeError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              422,
              'invalid_resize',
              'The verified snapshot resize exceeds the supported render output limits.',
            );
          }
          if (isPixelLimitError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              422,
              'render_pixel_limit',
              `The source PNG exceeds the ${maxPixels}-pixel server render limit.`,
            );
          }
          if (isInvalidCropError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              422,
              'invalid_crop',
              'The verified snapshot crop is outside the stored source dimensions.',
            );
          }
          if (isInvalidPngError(error)) {
            return sendError(
              dependencies.observer,
              'render',
              reply,
              415,
              'invalid_png',
              'The stored source is not a valid supported PNG image.',
            );
          }
          return sendError(
            dependencies.observer,
            'render',
            reply,
            500,
            'render_failure',
            'The verified revision could not be rendered.',
          );
        }

        notify(dependencies.observer, 'render', 'success');
        setRenderHeaders(reply, sourceHash, revision.id, snapshot.id);
        reply.header('Content-Length', String(rendered.byteLength));
        return reply.status(200).send(Buffer.from(rendered));
      },
    );
  });
};
