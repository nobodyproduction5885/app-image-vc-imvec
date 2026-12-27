import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  IMAGE_EDIT_SEMANTICS_VERSION,
  commitVerifiedImageRevision,
  createVerifiedImageRepository,
  getVerifiedCurrentRevision,
  getVerifiedCurrentSnapshot,
  type EditSettings,
  type VerifiedImageRepositoryState,
  type VerifiedPendingImageMerge,
} from './verified-editor-model';
import { captureEditorState } from './verified-editor-state';
import {
  MAX_SERVER_RENDER_RESPONSE_BYTES,
  captureServerRenderRequest,
  copyCapturedServerRenderRequest,
  copyServerRenderCache,
  copyServerRenderResult,
  isCapturedServerRenderRequestCurrent,
  isServerRenderGenerationCurrent,
  nextServerRenderGeneration,
  serverRenderCacheMatches,
  serverRenderEligibility,
  serverRenderSourceHashPresentation,
  serverRenderedPngFilename,
  validateServerRenderResponse,
  validateServerUploadResponse,
  type CapturedServerRenderRequest,
  type ServerRenderCache,
} from './server-render-workflow';
import { decodeSourceDataUrl, hashSourceBytes, type SourceHash } from './source-integrity';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlJ8AAAAASUVORK5CYII=';
const JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/2Q==';
const PNG_BYTES = decodeSourceDataUrl(PNG_DATA_URL).bytes;
const pngWithHeaderDimensions = (width: number, height: number): Uint8Array => {
  const bytes = Uint8Array.from(PNG_BYTES);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
};
const NOW = Date.parse('2026-07-30T12:00:00.000Z');
const NEXT = Date.parse('2026-07-30T12:01:00.000Z');
const imageInfo = {
  originalWidth: 1,
  originalHeight: 1,
  workingWidth: 1,
  workingHeight: 1,
};
const validationDependencies = {
  validateDimensions: async () => imageInfo,
};

const fixture = async (): Promise<{
  sourceHash: SourceHash;
  repository: VerifiedImageRepositoryState;
  request: CapturedServerRenderRequest;
}> => {
  const sourceHash = await hashSourceBytes(PNG_BYTES);
  const repository = await createVerifiedImageRepository({
    sourceHash,
    sourceName: 'fixture.png',
    now: NOW,
  });
  const request = captureServerRenderRequest({
    projectGeneration: 4,
    sourceName: 'fixture.png',
    sourceDataUrl: PNG_DATA_URL,
    sourceHash,
    repository,
    workingEdits: DEFAULT_EDITS,
    pendingMerge: null,
  });
  return { sourceHash, repository, request };
};

const asymmetricRotatedFixture = async (): Promise<{
  sourceBytes: Uint8Array;
  sourceHash: SourceHash;
  repository: VerifiedImageRepositoryState;
  edits: EditSettings;
  request: CapturedServerRenderRequest;
}> => {
  const sourceBytes = pngWithHeaderDimensions(3, 2);
  const sourceDataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...sourceBytes))}`;
  const sourceHash = await hashSourceBytes(sourceBytes);
  const root = await createVerifiedImageRepository({
    sourceHash,
    sourceName: 'asymmetric.png',
    now: NOW,
  });
  const edits: EditSettings = { ...DEFAULT_EDITS, rotationQuarterTurns: 1 };
  const repository = await commitVerifiedImageRevision(root, edits, 'Rotate', NEXT);
  const request = captureServerRenderRequest({
    projectGeneration: 5,
    sourceName: 'asymmetric.png',
    sourceDataUrl,
    sourceHash,
    repository,
    workingEdits: edits,
    pendingMerge: null,
  });
  return { sourceBytes, sourceHash, repository, edits, request };
};

const uploadResponse = (
  request: CapturedServerRenderRequest,
  overrides: Record<string, unknown> = {},
): Response =>
  Response.json(
    {
      sourceHash: request.sourceHash,
      mediaType: 'image/png',
      byteLength: request.sourceBytes.byteLength,
      width: request.sourceWidth,
      height: request.sourceHeight,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      ...overrides,
    },
    { status: 201 },
  );

const renderHeaders = (
  request: CapturedServerRenderRequest,
  overrides: Record<string, string> = {},
): Headers => {
  const headers = new Headers({
    'content-type': 'image/png',
    'content-length': String(PNG_BYTES.byteLength),
    etag: `"${request.snapshotId}"`,
    'x-imagevc-source-hash': request.sourceHash,
    'x-imagevc-revision-id': request.revisionId,
    'x-imagevc-snapshot-id': request.snapshotId,
    'x-imagevc-renderer-semantics': IMAGE_EDIT_SEMANTICS_VERSION,
  });
  for (const [name, value] of Object.entries(overrides)) {
    headers.set(name, value);
  }
  return headers;
};

const renderedResponse = (
  request: CapturedServerRenderRequest,
  bytes: Uint8Array = PNG_BYTES,
  overrides: Record<string, string> = {},
): Response =>
  new Response(Uint8Array.from(bytes), {
    status: 200,
    headers: renderHeaders(request, {
      'content-length': String(bytes.byteLength),
      ...overrides,
    }),
  });

const notModifiedResponse = (
  request: CapturedServerRenderRequest,
  overrides: Record<string, string> = {},
): Response =>
  new Response(null, {
    status: 304,
    headers: renderHeaders(request, overrides),
  });

const pendingMergeFor = (repository: VerifiedImageRepositoryState): VerifiedPendingImageMerge => {
  const revision = getVerifiedCurrentRevision(repository);
  return {
    currentBranch: repository.currentBranch,
    incomingBranch: 'incoming',
    expectedCurrentRevisionId: revision.id,
    expectedIncomingRevisionId: revision.id,
    expectedBaseRevisionId: revision.id,
    resolutions: {},
    cropResolution: null,
    resizeResolution: null,
    levelsResolution: null,
    channelGainsResolution: null,
  };
};

describe('server-render eligibility and capture', () => {
  it('accepts only a clean committed PNG revision', async () => {
    const { repository } = await fixture();

    expect(
      serverRenderEligibility({
        sourceDataUrl: PNG_DATA_URL,
        repository,
        workingEdits: DEFAULT_EDITS,
        pendingMerge: null,
      }),
    ).toEqual({
      eligible: true,
      revisionId: getVerifiedCurrentRevision(repository).id,
      snapshotId: getVerifiedCurrentSnapshot(repository).id,
    });
  });

  it('returns actionable no-project, PNG-only, dirty, merge, and operation guidance', async () => {
    const { repository } = await fixture();
    const dirty = { ...DEFAULT_EDITS, brightness: 101 };

    expect(
      serverRenderEligibility({
        sourceDataUrl: null,
        repository: null,
        workingEdits: DEFAULT_EDITS,
        pendingMerge: null,
      }),
    ).toMatchObject({ eligible: false, reason: 'no-project' });
    expect(
      serverRenderEligibility({
        sourceDataUrl: JPEG_DATA_URL,
        repository,
        workingEdits: DEFAULT_EDITS,
        pendingMerge: null,
      }),
    ).toEqual({
      eligible: false,
      reason: 'png-only',
      message: 'PNG-only server rendering is currently supported.',
    });
    expect(
      serverRenderEligibility({
        sourceDataUrl: PNG_DATA_URL,
        repository,
        workingEdits: dirty,
        pendingMerge: null,
      }),
    ).toEqual({
      eligible: false,
      reason: 'dirty-working-tree',
      message: 'Commit or discard working-tree edits before server rendering.',
    });
    expect(
      serverRenderEligibility({
        sourceDataUrl: PNG_DATA_URL,
        repository,
        workingEdits: DEFAULT_EDITS,
        pendingMerge: pendingMergeFor(repository),
      }),
    ).toEqual({
      eligible: false,
      reason: 'pending-merge',
      message: 'Complete or cancel the pending merge before server rendering.',
    });
    expect(
      serverRenderEligibility({
        sourceDataUrl: PNG_DATA_URL,
        repository,
        workingEdits: DEFAULT_EDITS,
        pendingMerge: null,
        operationActive: true,
      }),
    ).toMatchObject({ eligible: false, reason: 'operation-active' });
  });

  it('captures exact source bytes and defensively copies all mutable state', async () => {
    const { repository, request } = await fixture();
    const originalSnapshot = getVerifiedCurrentSnapshot(repository);
    const capturedSnapshot = getVerifiedCurrentSnapshot(request.repository);

    repository.currentBranch = 'mutated';
    originalSnapshot.edits.brightness = 1;
    originalSnapshot.edits.inputBlack = 99;

    expect(request.currentBranch).toBe('main');
    expect(request).toMatchObject({
      sourceWidth: 1,
      sourceHeight: 1,
      expectedWidth: 1,
      expectedHeight: 1,
    });
    expect(capturedSnapshot.edits.brightness).toBe(100);
    expect(capturedSnapshot.edits.inputBlack).toBe(0);
    expect(request.sourceBytes).toEqual(PNG_BYTES);
    expect(request.sourceBytes).not.toBe(PNG_BYTES);

    const copied = copyCapturedServerRenderRequest(request);
    expect(copied).toMatchObject({
      sourceWidth: request.sourceWidth,
      sourceHeight: request.sourceHeight,
      expectedWidth: request.expectedWidth,
      expectedHeight: request.expectedHeight,
    });
    copied.sourceBytes[0] = 0;
    getVerifiedCurrentSnapshot(copied.repository).edits.contrast = 1;
    getVerifiedCurrentSnapshot(copied.repository).edits.redGain = 400;
    expect(request.sourceBytes[0]).toBe(PNG_BYTES[0]);
    expect(getVerifiedCurrentSnapshot(request.repository).edits.contrast).toBe(100);
    expect(getVerifiedCurrentSnapshot(request.repository).edits.redGain).toBe(100);
  });

  it('rejects repository/source mismatch and ineligible captures', async () => {
    const { repository, sourceHash } = await fixture();
    await expect(
      Promise.resolve().then(() =>
        captureServerRenderRequest({
          projectGeneration: 1,
          sourceName: 'fixture.png',
          sourceDataUrl: PNG_DATA_URL,
          sourceHash: `sha256:${'f'.repeat(64)}` as SourceHash,
          repository,
          workingEdits: DEFAULT_EDITS,
          pendingMerge: null,
        }),
      ),
    ).rejects.toThrow(/repository source hash/i);
    expect(() =>
      captureServerRenderRequest({
        projectGeneration: 1,
        sourceName: 'fixture.png',
        sourceDataUrl: PNG_DATA_URL,
        sourceHash,
        repository,
        workingEdits: { ...DEFAULT_EDITS, invert: 1 },
        pendingMerge: null,
      }),
    ).toThrow(/commit or discard/i);
  });
});

describe('server-render generation and staleness', () => {
  it('advances and compares validated generations', () => {
    expect(nextServerRenderGeneration(0)).toBe(1);
    expect(isServerRenderGenerationCurrent(2, 2)).toBe(true);
    expect(isServerRenderGenerationCurrent(2, 3)).toBe(false);
    expect(() => nextServerRenderGeneration(-1)).toThrow(/non-negative/);
    expect(() => nextServerRenderGeneration(Number.MAX_SAFE_INTEGER)).toThrow(/safe integer range/);
  });

  it('accepts the matching editor capture and rejects stale edits, heads, and sources', async () => {
    const { repository, sourceHash, request } = await fixture();
    const current = captureEditorState(
      request.projectGeneration,
      request.sourceName,
      request.sourceDataUrl,
      sourceHash,
      repository,
      DEFAULT_EDITS,
      null,
    );

    expect(isCapturedServerRenderRequestCurrent(request, current, repository)).toBe(true);
    expect(
      isCapturedServerRenderRequestCurrent(
        request,
        {
          ...current,
          workingEdits: { ...DEFAULT_EDITS, hue: 1 },
        },
        repository,
      ),
    ).toBe(false);
    expect(
      isCapturedServerRenderRequestCurrent(
        request,
        {
          ...current,
          workingEdits: {
            ...DEFAULT_EDITS,
            levelsEnabled: 1,
            inputBlack: 10,
            inputWhite: 240,
          },
        },
        repository,
      ),
    ).toBe(false);
    expect(
      isCapturedServerRenderRequestCurrent(
        request,
        { ...current, sourceDataUrl: `${PNG_DATA_URL}#replacement` },
        repository,
      ),
    ).toBe(false);

    const committed = await commitVerifiedImageRevision(
      repository,
      DEFAULT_EDITS,
      'Metadata event',
      NEXT,
    );
    const committedState = captureEditorState(
      request.projectGeneration,
      request.sourceName,
      request.sourceDataUrl,
      sourceHash,
      committed,
      DEFAULT_EDITS,
      null,
    );
    expect(isCapturedServerRenderRequestCurrent(request, committedState, committed)).toBe(false);
  });
});

describe('server-render upload response validation', () => {
  it('validates the exact successful upload contract', async () => {
    const { request } = await fixture();
    await expect(validateServerUploadResponse(uploadResponse(request), request)).resolves.toEqual({
      sourceHash: request.sourceHash,
      mediaType: 'image/png',
      byteLength: request.sourceBytes.byteLength,
      width: 1,
      height: 1,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    });
  });

  it('binds upload dimensions to the captured asymmetric source rather than transformed output', async () => {
    const { request } = await asymmetricRotatedFixture();
    await expect(validateServerUploadResponse(uploadResponse(request), request)).resolves.toEqual({
      sourceHash: request.sourceHash,
      mediaType: 'image/png',
      byteLength: request.sourceBytes.byteLength,
      width: 3,
      height: 2,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    });

    await expect(
      validateServerUploadResponse(uploadResponse(request, { width: 2, height: 2 }), request),
    ).rejects.toThrow('The server-render upload dimensions do not match the captured source PNG.');
    await expect(
      validateServerUploadResponse(uploadResponse(request, { width: 3, height: 3 }), request),
    ).rejects.toThrow('The server-render upload dimensions do not match the captured source PNG.');
  });

  it.each([
    ['source hash', { sourceHash: `sha256:${'f'.repeat(64)}` }, /source hash/i],
    ['media type', { mediaType: 'image/jpeg' }, /media type/i],
    ['byte length', { byteLength: 0 }, /byte length/i],
    ['width', { width: 0 }, /width/i],
    ['height', { height: Number.NaN }, /height/i],
    ['semantics', { rendererSemanticsVersion: 'future' }, /semantics/i],
  ])('rejects a mismatched %s', async (_name, override, expected) => {
    const { request } = await fixture();
    await expect(
      validateServerUploadResponse(uploadResponse(request, override), request),
    ).rejects.toThrow(expected);
  });

  it('propagates stable upstream JSON errors without exposing response internals', async () => {
    const { request } = await fixture();
    const response = Response.json(
      { error: 'unauthorized', message: 'A valid API key is required.' },
      { status: 401 },
    );
    await expect(validateServerUploadResponse(response, request)).rejects.toThrow(
      /valid API key.*unauthorized.*HTTP 401/i,
    );
  });
});

describe('server-render PNG response protocol', () => {
  it('accepts exact rendered bytes and creates isolated result/cache copies', async () => {
    const { request } = await fixture();
    const validated = await validateServerRenderResponse(
      renderedResponse(request),
      request,
      null,
      validationDependencies,
    );

    expect(validated.result).toMatchObject({
      sourceHash: request.sourceHash,
      revisionId: request.revisionId,
      snapshotId: request.snapshotId,
      etag: `"${request.snapshotId}"`,
      width: 1,
      height: 1,
      byteSource: 'rendered',
    });
    expect(validated.result.bytes).toEqual(PNG_BYTES);
    expect(validated.cache.bytes).toEqual(PNG_BYTES);
    expect(validated.result.bytes).not.toBe(validated.cache.bytes);
    validated.result.bytes[0] = 0;
    expect(validated.cache.bytes[0]).toBe(PNG_BYTES[0]);
  });

  it('captures orientation output dimensions and rejects a server dimension mismatch', async () => {
    const { request, sourceBytes } = await asymmetricRotatedFixture();
    expect(request).toMatchObject({
      sourceWidth: 3,
      sourceHeight: 2,
      expectedWidth: 2,
      expectedHeight: 3,
    });

    const transformedBytes = pngWithHeaderDimensions(2, 3);
    const dimensions = {
      validateDimensions: async () => ({
        originalWidth: 2,
        originalHeight: 3,
        workingWidth: 2,
        workingHeight: 3,
      }),
    };
    await expect(
      validateServerRenderResponse(
        renderedResponse(request, transformedBytes),
        request,
        null,
        dimensions,
      ),
    ).resolves.toMatchObject({ result: { width: 2, height: 3 } });

    await expect(
      validateServerRenderResponse(renderedResponse(request, sourceBytes), request, null, {
        validateDimensions: async () => ({
          originalWidth: 3,
          originalHeight: 2,
          workingWidth: 3,
          workingHeight: 2,
        }),
      }),
    ).rejects.toThrow(/snapshot crop and orientation/);
  });

  it('captures exact resize output dimensions and rejects source-sized server output', async () => {
    const sourceBytes = pngWithHeaderDimensions(3, 2);
    const sourceDataUrl = `data:image/png;base64,${btoa(String.fromCharCode(...sourceBytes))}`;
    const sourceHash = await hashSourceBytes(sourceBytes);
    const root = await createVerifiedImageRepository({
      sourceHash,
      sourceName: 'resized.png',
      now: NOW,
    });
    const edits: EditSettings = {
      ...DEFAULT_EDITS,
      resizeEnabled: 1,
      resizeWidth: 5,
      resizeHeight: 4,
    };
    const repository = await commitVerifiedImageRevision(root, edits, 'Resize', NEXT);
    const request = captureServerRenderRequest({
      projectGeneration: 6,
      sourceName: 'resized.png',
      sourceDataUrl,
      sourceHash,
      repository,
      workingEdits: edits,
      pendingMerge: null,
    });
    expect(request).toMatchObject({ expectedWidth: 5, expectedHeight: 4 });

    await expect(
      validateServerRenderResponse(
        renderedResponse(request, pngWithHeaderDimensions(3, 2)),
        request,
        null,
        {
          validateDimensions: async () => ({
            originalWidth: 3,
            originalHeight: 2,
            workingWidth: 3,
            workingHeight: 2,
          }),
        },
      ),
    ).rejects.toThrow(/snapshot orientation, crop, and resize|requested snapshot/i);
  });

  it('accepts only transformed dimensions from an exact 304 snapshot cache', async () => {
    const { request } = await asymmetricRotatedFixture();
    const transformedCache: ServerRenderCache = {
      sourceHash: request.sourceHash,
      snapshotId: request.snapshotId,
      etag: `"${request.snapshotId}"`,
      bytes: Uint8Array.of(1),
      width: 2,
      height: 3,
    };
    await expect(
      validateServerRenderResponse(
        notModifiedResponse(request),
        request,
        transformedCache,
        validationDependencies,
      ),
    ).resolves.toMatchObject({ result: { width: 2, height: 3, byteSource: 'reused-from-304' } });

    await expect(
      validateServerRenderResponse(
        notModifiedResponse(request),
        request,
        { ...transformedCache, width: 3, height: 2 },
        validationDependencies,
      ),
    ).rejects.toThrow(/cached server-render dimensions.*requested snapshot/i);
  });

  it.each([
    ['source hash', { 'x-imagevc-source-hash': `sha256:${'f'.repeat(64)}` }, /source hash/i],
    [
      'revision ID',
      {
        'x-imagevc-revision-id': `imagevc-revision-v1-sha256:${'f'.repeat(64)}`,
      },
      /revision ID/i,
    ],
    [
      'snapshot ID',
      {
        'x-imagevc-snapshot-id': `imagevc-snapshot-v1-sha256:${'f'.repeat(64)}`,
      },
      /snapshot ID/i,
    ],
    ['renderer semantics', { 'x-imagevc-renderer-semantics': 'future' }, /semantics/i],
    ['ETag', { etag: '"wrong"' }, /ETag/i],
  ])('rejects a mismatched %s header', async (_name, headers, expected) => {
    const { request } = await fixture();
    await expect(
      validateServerRenderResponse(
        renderedResponse(request, PNG_BYTES, headers),
        request,
        null,
        validationDependencies,
      ),
    ).rejects.toThrow(expected);
  });

  it('rejects wrong content type, empty or invalid PNG bytes, and response limits', async () => {
    const { request } = await fixture();
    await expect(
      validateServerRenderResponse(
        renderedResponse(request, PNG_BYTES, {
          'content-type': 'application/json',
        }),
        request,
        null,
        validationDependencies,
      ),
    ).rejects.toThrow(/Content-Type.*image\/png/i);
    await expect(
      validateServerRenderResponse(
        renderedResponse(request, new Uint8Array()),
        request,
        null,
        validationDependencies,
      ),
    ).rejects.toThrow(/empty PNG/i);
    await expect(
      validateServerRenderResponse(
        renderedResponse(request, Uint8Array.from([1, 2, 3])),
        request,
        null,
        validationDependencies,
      ),
    ).rejects.toThrow(/PNG|source payload/i);
    await expect(
      validateServerRenderResponse(renderedResponse(request), request, null, {
        ...validationDependencies,
        maxResponseBytes: PNG_BYTES.byteLength - 1,
      }),
    ).rejects.toThrow(/byte limit|exceeds/i);
    expect(MAX_SERVER_RENDER_RESPONSE_BYTES).toBe(128 * 1024 * 1024);
  });

  it('rejects a browser/header dimension mismatch', async () => {
    const { request } = await fixture();
    await expect(
      validateServerRenderResponse(renderedResponse(request), request, null, {
        validateDimensions: async () => ({
          ...imageInfo,
          originalWidth: 2,
        }),
      }),
    ).rejects.toThrow(/header dimensions.*decoded browser dimensions/i);
  });

  it('requires an exact cache for 304 and returns defensive cached bytes', async () => {
    const { request } = await fixture();
    const first = await validateServerRenderResponse(
      renderedResponse(request),
      request,
      null,
      validationDependencies,
    );
    const reused = await validateServerRenderResponse(
      notModifiedResponse(request),
      request,
      first.cache,
      validationDependencies,
    );

    expect(reused.result.byteSource).toBe('reused-from-304');
    expect(reused.result.bytes).toEqual(first.cache.bytes);
    expect(reused.result.bytes).not.toBe(first.cache.bytes);
    expect(reused.cache.bytes).not.toBe(reused.result.bytes);
    await expect(
      validateServerRenderResponse(
        notModifiedResponse(request),
        request,
        null,
        validationDependencies,
      ),
    ).rejects.toThrow(/304.*exact cached source and snapshot/i);
  });

  it('reuses one snapshot cache for a metadata-only revision while updating revision identity', async () => {
    const { repository, request } = await fixture();
    const first = await validateServerRenderResponse(
      renderedResponse(request),
      request,
      null,
      validationDependencies,
    );
    const metadataRepository = await commitVerifiedImageRevision(
      repository,
      DEFAULT_EDITS,
      'Metadata event',
      NEXT,
    );
    const metadataRequest = captureServerRenderRequest({
      projectGeneration: request.projectGeneration,
      sourceName: request.sourceName,
      sourceDataUrl: request.sourceDataUrl,
      sourceHash: request.sourceHash,
      repository: metadataRepository,
      workingEdits: DEFAULT_EDITS,
      pendingMerge: null,
    });

    expect(metadataRequest.revisionId).not.toBe(request.revisionId);
    expect(metadataRequest.snapshotId).toBe(request.snapshotId);
    expect(
      serverRenderCacheMatches(first.cache, metadataRequest.sourceHash, metadataRequest.snapshotId),
    ).toBe(true);

    const reused = await validateServerRenderResponse(
      notModifiedResponse(metadataRequest),
      metadataRequest,
      first.cache,
      validationDependencies,
    );
    expect(reused.result.revisionId).toBe(metadataRequest.revisionId);
    expect(reused.result.snapshotId).toBe(request.snapshotId);
    expect(reused.result.bytes).toEqual(first.result.bytes);
  });

  it('keeps cache and result copy helpers defensive', async () => {
    const { request } = await fixture();
    const validated = await validateServerRenderResponse(
      renderedResponse(request),
      request,
      null,
      validationDependencies,
    );
    const cache = copyServerRenderCache(validated.cache);
    const result = copyServerRenderResult(validated.result);
    cache.bytes[0] = 0;
    result.bytes[1] = 0;
    expect(validated.cache.bytes[0]).toBe(PNG_BYTES[0]);
    expect(validated.result.bytes[1]).toBe(PNG_BYTES[1]);
  });

  it('preserves actionable JSON render errors', async () => {
    const { request } = await fixture();
    const response = Response.json(
      { error: 'rate_limited', message: 'Rate limit exceeded.' },
      { status: 429 },
    );
    await expect(
      validateServerRenderResponse(response, request, null, validationDependencies),
    ).rejects.toThrow(/rate limit.*rate_limited.*HTTP 429/i);
  });
});

describe('server-render filename and identifier presentation', () => {
  it('creates a safe deterministic server PNG filename', () => {
    expect(serverRenderedPngFilename('Café photo.PNG', 'feature/one')).toBe(
      'Cafe-photo-feature-one-server.png',
    );
    expect(serverRenderedPngFilename('.png', '')).toBe('image-main-server.png');
  });

  it('abbreviates source hashes while retaining the complete accessible value', async () => {
    const { sourceHash } = await fixture();
    expect(serverRenderSourceHashPresentation(sourceHash)).toEqual({
      visible: `sha256:${sourceHash.slice(7, 15)}…${sourceHash.slice(-8)}`,
      full: sourceHash,
      title: sourceHash,
      ariaLabel: `Source SHA-256 ${sourceHash}`,
    });
    expect(() =>
      serverRenderSourceHashPresentation(`sha256:${'A'.repeat(64)}` as SourceHash),
    ).toThrow(/strict sha256/i);
  });
});
