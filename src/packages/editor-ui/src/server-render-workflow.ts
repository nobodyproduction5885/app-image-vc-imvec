import { encodeCanonicalSourceDataUrl } from './imagevc-bundle';
import { validateImageSourceDimensions, type ImageInfo } from './image-canvas';
import {
  assertSourceHash,
  decodeSourceDataUrl,
  preflightSourceDimensions,
  validateDecodedImageDimensions,
  type DecodedSource,
  type SourceHash,
} from './source-integrity';
import {
  IMAGE_EDIT_SEMANTICS_VERSION,
  editsEqual,
  getVerifiedCurrentRevision,
  getVerifiedCurrentSnapshot,
  renderedOutputDimensions,
  type EditSettings,
  type RevisionId,
  type SnapshotId,
  type VerifiedImageRepositoryState,
  type VerifiedPendingImageMerge,
} from './verified-editor-model';
import { isCapturedEditorStateCurrent, type CapturedEditorState } from './verified-editor-state';

export const MAX_SERVER_RENDER_RESPONSE_BYTES = 128 * 1024 * 1024;
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

export type ServerRenderIneligibilityReason =
  | 'no-project'
  | 'png-only'
  | 'dirty-working-tree'
  | 'pending-merge'
  | 'operation-active';

export type ServerRenderEligibility =
  | {
      eligible: true;
      revisionId: RevisionId;
      snapshotId: SnapshotId;
    }
  | {
      eligible: false;
      reason: ServerRenderIneligibilityReason;
      message: string;
    };

export interface ServerRenderEligibilityInput {
  sourceDataUrl: string | null;
  repository: VerifiedImageRepositoryState | null;
  workingEdits: EditSettings;
  pendingMerge: VerifiedPendingImageMerge | null;
  operationActive?: boolean;
}

export interface CaptureServerRenderRequestInput extends ServerRenderEligibilityInput {
  projectGeneration: number;
  sourceName: string;
  sourceHash: SourceHash | null;
}

export interface CapturedServerRenderRequest {
  projectGeneration: number;
  sourceName: string;
  sourceDataUrl: string;
  sourceHash: SourceHash;
  sourceBytes: Uint8Array;
  currentBranch: string;
  revisionId: RevisionId;
  snapshotId: SnapshotId;
  sourceWidth: number;
  sourceHeight: number;
  expectedWidth: number;
  expectedHeight: number;
  repository: VerifiedImageRepositoryState;
  workingEdits: EditSettings;
  pendingMerge: VerifiedPendingImageMerge | null;
}

export interface ValidatedServerSourceUpload {
  sourceHash: SourceHash;
  mediaType: 'image/png';
  byteLength: number;
  width: number;
  height: number;
  rendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
}

export interface ServerRenderCache {
  sourceHash: SourceHash;
  snapshotId: SnapshotId;
  etag: string;
  bytes: Uint8Array;
  width: number;
  height: number;
}

export type ServerRenderByteSource = 'rendered' | 'reused-from-304';

export interface ServerRenderResult {
  sourceName: string;
  currentBranch: string;
  sourceHash: SourceHash;
  revisionId: RevisionId;
  snapshotId: SnapshotId;
  etag: string;
  rendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  bytes: Uint8Array;
  width: number;
  height: number;
  byteSource: ServerRenderByteSource;
}

export interface ValidatedServerRenderResponse {
  result: ServerRenderResult;
  cache: ServerRenderCache;
}

export type ServerRenderWorkflowState =
  | {
      status: 'idle';
      generation: number;
      cache: ServerRenderCache | null;
    }
  | {
      status: 'uploading';
      generation: number;
      request: CapturedServerRenderRequest;
      cache: ServerRenderCache | null;
    }
  | {
      status: 'rendering';
      generation: number;
      request: CapturedServerRenderRequest;
      cache: ServerRenderCache | null;
    }
  | {
      status: 'ready';
      generation: number;
      result: ServerRenderResult;
      cache: ServerRenderCache;
    }
  | {
      status: 'error';
      generation: number;
      message: string;
      cache: ServerRenderCache | null;
    };

export interface ServerRenderValidationDependencies {
  validateDimensions?: (sourceDataUrl: string, decodedSource: DecodedSource) => Promise<ImageInfo>;
  maxResponseBytes?: number;
}

export interface ServerRenderIdentifierPresentation {
  visible: string;
  full: string;
  title: string;
  ariaLabel: string;
}

const copyEdits = (edits: EditSettings): EditSettings => ({ ...edits });

const copyPendingMerge = (
  pendingMerge: VerifiedPendingImageMerge | null,
): VerifiedPendingImageMerge | null =>
  pendingMerge
    ? {
        ...pendingMerge,
        resolutions: Object.fromEntries(
          Object.entries(pendingMerge.resolutions).map(([key, resolution]) => [
            key,
            resolution ? { ...resolution } : resolution,
          ]),
        ) as VerifiedPendingImageMerge['resolutions'],
        cropResolution: pendingMerge.cropResolution
          ? {
              choice: pendingMerge.cropResolution.choice,
              value: { ...pendingMerge.cropResolution.value },
            }
          : null,
        resizeResolution: pendingMerge.resizeResolution
          ? {
              choice: pendingMerge.resizeResolution.choice,
              value: { ...pendingMerge.resizeResolution.value },
            }
          : null,
        levelsResolution: pendingMerge.levelsResolution
          ? {
              choice: pendingMerge.levelsResolution.choice,
              value: { ...pendingMerge.levelsResolution.value },
            }
          : null,
        channelGainsResolution: pendingMerge.channelGainsResolution
          ? {
              choice: pendingMerge.channelGainsResolution.choice,
              value: { ...pendingMerge.channelGainsResolution.value },
            }
          : null,
      }
    : null;

const copyRepository = (
  repository: VerifiedImageRepositoryState,
): VerifiedImageRepositoryState => ({
  ...repository,
  branches: { ...repository.branches },
  snapshots: Object.fromEntries(
    Object.entries(repository.snapshots).map(([id, snapshot]) => [
      id,
      { ...snapshot, edits: copyEdits(snapshot.edits) },
    ]),
  ),
  revisions: Object.fromEntries(
    Object.entries(repository.revisions).map(([id, revision]) => [id, { ...revision }]),
  ),
});

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

const assertNonNegativeGeneration = (generation: number): number => {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new Error('Server-render generation must be a non-negative safe integer.');
  }
  return generation;
};

const contentTypeEssence = (response: Response): string =>
  response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? '';

const requireHeader = (response: Response, name: string): string => {
  const value = response.headers.get(name);
  if (!value) {
    throw new Error(`The server-render response is missing the ${name} identity header.`);
  }
  return value;
};

const validatePositiveDimension = (value: unknown, label: string): number => {
  if (typeof value !== 'number') {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return validateDecodedImageDimensions(value, 1).width;
};

const normalizeImageInfo = (value: ImageInfo): ImageInfo => {
  const original = validateDecodedImageDimensions(value.originalWidth, value.originalHeight);
  const working = validateDecodedImageDimensions(value.workingWidth, value.workingHeight);
  return {
    originalWidth: original.width,
    originalHeight: original.height,
    workingWidth: working.width,
    workingHeight: working.height,
  };
};

const serverResponseError = async (response: Response, fallback: string): Promise<Error> => {
  let message = fallback;
  let code: string | null = null;
  if (contentTypeEssence(response) === 'application/json') {
    try {
      const value: unknown = await response.clone().json();
      if (isRecord(value)) {
        if (typeof value.message === 'string' && value.message.trim().length > 0) {
          message = value.message.trim().slice(0, 1_000);
        }
        if (typeof value.error === 'string' && value.error.trim().length > 0) {
          code = value.error.trim().slice(0, 100);
        }
      }
    } catch {
      // Preserve the bounded fallback for malformed error responses.
    }
  }
  return new Error(`${message}${code ? ` (${code})` : ''} [HTTP ${response.status}]`);
};

const assertProtocolIdentity = (
  response: Response,
  request: CapturedServerRenderRequest,
): string => {
  const sourceHash = requireHeader(response, 'x-imagevc-source-hash');
  const revisionId = requireHeader(response, 'x-imagevc-revision-id');
  const snapshotId = requireHeader(response, 'x-imagevc-snapshot-id');
  const rendererSemantics = requireHeader(response, 'x-imagevc-renderer-semantics');
  const expectedEtag = `"${request.snapshotId}"`;
  const etag = requireHeader(response, 'etag');

  if (sourceHash !== request.sourceHash) {
    throw new Error('The server-render response source hash does not match the captured project.');
  }
  if (revisionId !== request.revisionId) {
    throw new Error(
      'The server-render response revision ID does not match the requested revision.',
    );
  }
  if (snapshotId !== request.snapshotId) {
    throw new Error(
      'The server-render response snapshot ID does not match the requested revision.',
    );
  }
  if (rendererSemantics !== IMAGE_EDIT_SEMANTICS_VERSION) {
    throw new Error('The server-render response uses an unsupported renderer semantics version.');
  }
  if (etag !== expectedEtag) {
    throw new Error(
      'The server-render response ETag does not match the requested snapshot identity.',
    );
  }
  return etag;
};

const validateRenderedPng = async (
  bytes: Uint8Array,
  dependencies: ServerRenderValidationDependencies,
): Promise<{ width: number; height: number }> => {
  if (bytes.byteLength === 0) {
    throw new Error('The server-render response returned an empty PNG body.');
  }
  const sourceDataUrl = encodeCanonicalSourceDataUrl(bytes, 'image/png');
  const decodedSource = decodeSourceDataUrl(sourceDataUrl);
  const preflight = preflightSourceDimensions(decodedSource);
  const validateDimensions = dependencies.validateDimensions ?? validateImageSourceDimensions;
  const imageInfo = normalizeImageInfo(
    await validateDimensions(sourceDataUrl, {
      bytes: Uint8Array.from(decodedSource.bytes),
      mimeType: decodedSource.mimeType,
    }),
  );
  if (
    preflight &&
    (preflight.width !== imageInfo.originalWidth || preflight.height !== imageInfo.originalHeight)
  ) {
    throw new Error(
      'The server-render PNG header dimensions do not match the decoded browser dimensions.',
    );
  }
  return {
    width: imageInfo.originalWidth,
    height: imageInfo.originalHeight,
  };
};

const requestAsCapturedEditorState = (
  request: CapturedServerRenderRequest,
): CapturedEditorState => ({
  projectGeneration: request.projectGeneration,
  sourceName: request.sourceName,
  sourceDataUrl: request.sourceDataUrl,
  sourceHash: request.sourceHash,
  currentBranch: request.currentBranch,
  headRevisionId: request.revisionId,
  workingEdits: copyEdits(request.workingEdits),
  pendingMerge: copyPendingMerge(request.pendingMerge),
  pendingPatch: null,
});

export const serverRenderEligibility = ({
  sourceDataUrl,
  repository,
  workingEdits,
  pendingMerge,
  operationActive = false,
}: ServerRenderEligibilityInput): ServerRenderEligibility => {
  if (!sourceDataUrl || !repository) {
    return {
      eligible: false,
      reason: 'no-project',
      message: 'Open or create a verified image project before server rendering.',
    };
  }

  if (!sourceDataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return {
      eligible: false,
      reason: 'png-only',
      message: 'PNG-only server rendering is currently supported.',
    };
  }
  if (pendingMerge) {
    return {
      eligible: false,
      reason: 'pending-merge',
      message: 'Complete or cancel the pending merge before server rendering.',
    };
  }

  let revisionId: RevisionId;
  let snapshotId: SnapshotId;
  try {
    const revision = getVerifiedCurrentRevision(repository);
    const snapshot = getVerifiedCurrentSnapshot(repository);
    revisionId = revision.id;
    snapshotId = snapshot.id;
    if (!editsEqual(snapshot.edits, workingEdits)) {
      return {
        eligible: false,
        reason: 'dirty-working-tree',
        message: 'Commit or discard working-tree edits before server rendering.',
      };
    }
  } catch {
    return {
      eligible: false,
      reason: 'no-project',
      message: 'The verified project has no current revision available for server rendering.',
    };
  }
  if (operationActive) {
    return {
      eligible: false,
      reason: 'operation-active',
      message: 'Wait for the active project operation to finish before server rendering.',
    };
  }
  return { eligible: true, revisionId, snapshotId };
};

export const captureServerRenderRequest = ({
  projectGeneration,
  sourceName,
  sourceDataUrl,
  sourceHash,
  repository,
  workingEdits,
  pendingMerge,
  operationActive = false,
}: CaptureServerRenderRequestInput): CapturedServerRenderRequest => {
  assertNonNegativeGeneration(projectGeneration);
  if (typeof sourceName !== 'string' || sourceName.length === 0) {
    throw new Error('Server rendering requires the current source name.');
  }
  if (!sourceDataUrl || !sourceHash || !repository) {
    throw new Error('Server rendering requires a complete verified project.');
  }
  const eligibility = serverRenderEligibility({
    sourceDataUrl,
    repository,
    workingEdits,
    pendingMerge,
    operationActive,
  });
  if (!eligibility.eligible) throw new Error(eligibility.message);
  if (repository.sourceHash !== sourceHash) {
    throw new Error('The current repository source hash does not match the captured source.');
  }
  const decodedSource = decodeSourceDataUrl(sourceDataUrl);
  if (decodedSource.mimeType !== 'image/png') {
    throw new Error('PNG-only server rendering is currently supported.');
  }
  const sourceDimensions = preflightSourceDimensions(decodedSource);
  if (!sourceDimensions) {
    throw new Error('The PNG source dimensions could not be established for server rendering.');
  }
  const snapshot = repository.snapshots[eligibility.snapshotId]!;
  const outputDimensions = renderedOutputDimensions(
    sourceDimensions.width,
    sourceDimensions.height,
    snapshot.edits,
  );

  return {
    projectGeneration,
    sourceName,
    sourceDataUrl,
    sourceHash,
    sourceBytes: Uint8Array.from(decodedSource.bytes),
    currentBranch: repository.currentBranch,
    revisionId: eligibility.revisionId,
    snapshotId: eligibility.snapshotId,
    sourceWidth: sourceDimensions.width,
    sourceHeight: sourceDimensions.height,
    expectedWidth: outputDimensions.width,
    expectedHeight: outputDimensions.height,
    repository: copyRepository(repository),
    workingEdits: copyEdits(workingEdits),
    pendingMerge: copyPendingMerge(pendingMerge),
  };
};

export const copyCapturedServerRenderRequest = (
  request: CapturedServerRenderRequest,
): CapturedServerRenderRequest => ({
  ...request,
  sourceBytes: Uint8Array.from(request.sourceBytes),
  repository: copyRepository(request.repository),
  workingEdits: copyEdits(request.workingEdits),
  pendingMerge: copyPendingMerge(request.pendingMerge),
});

export const isCapturedServerRenderRequestCurrent = (
  request: CapturedServerRenderRequest,
  currentEditorState: CapturedEditorState,
  currentRepository: VerifiedImageRepositoryState | null,
): boolean => {
  if (
    !isCapturedEditorStateCurrent(requestAsCapturedEditorState(request), currentEditorState) ||
    !currentRepository
  ) {
    return false;
  }
  try {
    return (
      getVerifiedCurrentRevision(currentRepository).id === request.revisionId &&
      getVerifiedCurrentSnapshot(currentRepository).id === request.snapshotId
    );
  } catch {
    return false;
  }
};

export const nextServerRenderGeneration = (current: number): number => {
  const generation = assertNonNegativeGeneration(current);
  if (generation === Number.MAX_SAFE_INTEGER) {
    throw new Error('Server-render generation cannot exceed the safe integer range.');
  }
  return generation + 1;
};

export const isServerRenderGenerationCurrent = (expected: number, current: number): boolean =>
  assertNonNegativeGeneration(expected) === assertNonNegativeGeneration(current);

export const validateServerUploadResponse = async (
  response: Response,
  request: CapturedServerRenderRequest,
): Promise<ValidatedServerSourceUpload> => {
  if (response.status !== 201) {
    throw await serverResponseError(
      response,
      'The PNG source could not be uploaded for server rendering.',
    );
  }
  if (contentTypeEssence(response) !== 'application/json') {
    throw new Error('The server-render upload response must use application/json.');
  }

  let value: unknown;
  try {
    value = await response.json();
  } catch (cause) {
    throw new Error('The server-render upload response is not valid JSON.', {
      cause,
    });
  }
  if (!isRecord(value)) {
    throw new Error('The server-render upload response must be a JSON object.');
  }
  const required = [
    'sourceHash',
    'mediaType',
    'byteLength',
    'width',
    'height',
    'rendererSemanticsVersion',
  ] as const;
  if (
    Object.keys(value).length !== required.length ||
    required.some((key) => !hasOwn(value, key))
  ) {
    throw new Error(
      'The server-render upload response fields do not match the supported protocol.',
    );
  }
  if (value.sourceHash !== request.sourceHash) {
    throw new Error(
      'The server-render upload response source hash does not match the uploaded bytes.',
    );
  }
  if (value.mediaType !== 'image/png') {
    throw new Error('The server-render upload response media type must be image/png.');
  }
  if (
    typeof value.byteLength !== 'number' ||
    !Number.isSafeInteger(value.byteLength) ||
    value.byteLength !== request.sourceBytes.byteLength
  ) {
    throw new Error(
      'The server-render upload response byte length does not match the uploaded bytes.',
    );
  }
  const width = validatePositiveDimension(value.width, 'The uploaded PNG width');
  const height = validatePositiveDimension(value.height, 'The uploaded PNG height');
  validateDecodedImageDimensions(width, height);
  if (width !== request.sourceWidth || height !== request.sourceHeight) {
    throw new Error('The server-render upload dimensions do not match the captured source PNG.');
  }
  if (value.rendererSemanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION) {
    throw new Error(
      'The server-render upload response uses an unsupported renderer semantics version.',
    );
  }

  return {
    sourceHash: request.sourceHash,
    mediaType: 'image/png',
    byteLength: request.sourceBytes.byteLength,
    width,
    height,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
  };
};

export const serverRenderCacheMatches = (
  cache: ServerRenderCache | null,
  sourceHash: SourceHash,
  snapshotId: SnapshotId,
): cache is ServerRenderCache =>
  cache !== null &&
  cache.sourceHash === sourceHash &&
  cache.snapshotId === snapshotId &&
  cache.etag === `"${snapshotId}"`;

export const copyServerRenderCache = (cache: ServerRenderCache): ServerRenderCache => ({
  ...cache,
  bytes: Uint8Array.from(cache.bytes),
});

export const copyServerRenderResult = (result: ServerRenderResult): ServerRenderResult => ({
  ...result,
  bytes: Uint8Array.from(result.bytes),
});

export const validateServerRenderResponse = async (
  response: Response,
  request: CapturedServerRenderRequest,
  cache: ServerRenderCache | null,
  dependencies: ServerRenderValidationDependencies = {},
): Promise<ValidatedServerRenderResponse> => {
  if (response.status !== 200 && response.status !== 304) {
    throw await serverResponseError(
      response,
      'The committed revision could not be rendered by the server.',
    );
  }
  const etag = assertProtocolIdentity(response, request);

  if (response.status === 304) {
    if (!serverRenderCacheMatches(cache, request.sourceHash, request.snapshotId)) {
      throw new Error('The server returned 304 without an exact cached source and snapshot.');
    }
    const cached = copyServerRenderCache(cache);
    validateDecodedImageDimensions(cached.width, cached.height);
    if (cached.width !== request.expectedWidth || cached.height !== request.expectedHeight) {
      throw new Error('The cached server-render dimensions do not match the requested snapshot.');
    }
    if (cached.bytes.byteLength === 0) {
      throw new Error('The matching server-render cache contains no PNG bytes.');
    }
    const result: ServerRenderResult = {
      sourceName: request.sourceName,
      currentBranch: request.currentBranch,
      sourceHash: request.sourceHash,
      revisionId: request.revisionId,
      snapshotId: request.snapshotId,
      etag,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      bytes: Uint8Array.from(cached.bytes),
      width: cached.width,
      height: cached.height,
      byteSource: 'reused-from-304',
    };
    return { result, cache: copyServerRenderCache(cached) };
  }

  if (contentTypeEssence(response) !== 'image/png') {
    throw new Error('The server-render response must use Content-Type: image/png.');
  }
  const configuredMaximum = dependencies.maxResponseBytes ?? MAX_SERVER_RENDER_RESPONSE_BYTES;
  if (!Number.isSafeInteger(configuredMaximum) || configuredMaximum <= 0) {
    throw new Error('The server-render response byte limit must be a positive safe integer.');
  }
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (parsedLength === 0) {
      throw new Error('The server-render response returned an empty PNG body.');
    }
    if (
      !Number.isSafeInteger(parsedLength) ||
      parsedLength < 0 ||
      parsedLength > configuredMaximum
    ) {
      throw new Error(
        `The server-render response exceeds the supported ${configuredMaximum.toLocaleString(
          'en-US',
        )}-byte limit.`,
      );
    }
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > configuredMaximum) {
    throw new Error(
      `The server-render response exceeds the supported ${configuredMaximum.toLocaleString(
        'en-US',
      )}-byte limit.`,
    );
  }
  if (declaredLength !== null && Number(declaredLength) !== bytes.byteLength) {
    throw new Error('The server-render response Content-Length does not match its PNG bytes.');
  }
  const dimensions = await validateRenderedPng(bytes, dependencies);
  if (dimensions.width !== request.expectedWidth || dimensions.height !== request.expectedHeight) {
    throw new Error(
      'The server-render dimensions do not match the requested snapshot crop and orientation.',
    );
  }
  const result: ServerRenderResult = {
    sourceName: request.sourceName,
    currentBranch: request.currentBranch,
    sourceHash: request.sourceHash,
    revisionId: request.revisionId,
    snapshotId: request.snapshotId,
    etag,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    bytes: Uint8Array.from(bytes),
    width: dimensions.width,
    height: dimensions.height,
    byteSource: 'rendered',
  };
  const nextCache: ServerRenderCache = {
    sourceHash: request.sourceHash,
    snapshotId: request.snapshotId,
    etag,
    bytes: Uint8Array.from(bytes),
    width: dimensions.width,
    height: dimensions.height,
  };
  return {
    result,
    cache: nextCache,
  };
};

export const serverRenderedPngFilename = (sourceName: string, branch: string): string => {
  const stem = sourceName
    .replace(/\.[^.]+$/, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const safeBranch = branch
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${stem || 'image'}-${safeBranch || 'main'}-server.png`;
};

export const serverRenderSourceHashPresentation = (
  sourceHash: SourceHash,
): ServerRenderIdentifierPresentation => {
  const strictSourceHash = assertSourceHash(sourceHash);
  const digest = strictSourceHash.slice('sha256:'.length);
  return {
    visible: `sha256:${digest.slice(0, 8)}…${digest.slice(-8)}`,
    full: strictSourceHash,
    title: strictSourceHash,
    ariaLabel: `Source SHA-256 ${strictSourceHash}`,
  };
};
