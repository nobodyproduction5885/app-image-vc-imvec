import { canonical, type CanonicalObject } from '../../../packages/shared/src/json/canonical';
import { validateImageSourceDimensions, type ImageInfo } from './image-canvas';
import {
  assertSourceHash,
  decodeSourceDataUrl,
  preflightSourceDimensions,
  validateDecodedImageDimensions,
  verifySourceHash,
  type DecodedSource,
  type SourceHash,
} from './source-integrity';
import {
  EDIT_SCHEMA_VERSION,
  EDIT_SETTING_KEYS,
  IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_PROJECT_SCHEMA_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  isEditSettings,
  validateEditSettingsForFrame,
  parseRevisionId,
  parseSnapshotId,
  restorePendingImagePatchReview,
  restoreVerifiedPendingImageMerge,
  snapshotPendingImagePatchReview,
  snapshotVerifiedImageStash,
  validateVerifiedImageStashCollection,
  verifyVerifiedImageRepositoryState,
  type EditSettings,
  type PendingImagePatchReview,
  type RestoredPendingImagePatchReview,
  type VerifiedImageStash,
  type VerifiedImageRepositoryState,
  type VerifiedImageRevision,
  type VerifiedImageSnapshot,
  type VerifiedPendingImageMerge,
  type VerifiedRepositoryDependencies,
  type VerifiedRestoredPendingImageMerge,
} from './verified-editor-model';

export const VERIFIED_PROJECT_FORMAT = 'imagevc-project' as const;
export const VERIFIED_PROJECT_VERSION = VERIFIED_PROJECT_SCHEMA_VERSION;
export const MAX_VERIFIED_PROJECT_BYTES = 64 * 1024 * 1024;

export interface VerifiedImageProjectFile {
  format: typeof VERIFIED_PROJECT_FORMAT;
  version: typeof VERIFIED_PROJECT_VERSION;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceName: string;
  sourceDataUrl: string;
  sourceHash: SourceHash;
  repository: VerifiedImageRepositoryState;
  workingEdits: EditSettings;
  stashes: VerifiedImageStash[];
  pendingMerge?: VerifiedPendingImageMerge;
  pendingPatch?: PendingImagePatchReview;
}

export interface ParsedVerifiedImageProjectFile extends VerifiedImageProjectFile {
  decodedSource: DecodedSource;
  imageInfo: ImageInfo;
  restoredPendingMerge?: VerifiedRestoredPendingImageMerge;
  restoredPendingPatch?: RestoredPendingImagePatchReview;
}

export interface CreateVerifiedProjectFileInput {
  sourceName: string;
  sourceDataUrl: string;
  sourceHash: SourceHash;
  repository: VerifiedImageRepositoryState;
  workingEdits: EditSettings;
  stashes?: VerifiedImageStash[];
  pendingMerge?: VerifiedPendingImageMerge;
  pendingPatch?: PendingImagePatchReview;
}

export interface VerifiedProjectCodecDependencies extends VerifiedRepositoryDependencies {
  validateDimensions?: (sourceDataUrl: string, decodedSource: DecodedSource) => Promise<ImageInfo>;
}

const PROJECT_REQUIRED_FIELDS = [
  'format',
  'version',
  'repositoryVersion',
  'identityVersion',
  'editSchemaVersion',
  'rendererSemanticsVersion',
  'sourceName',
  'sourceDataUrl',
  'sourceHash',
  'repository',
  'workingEdits',
  'stashes',
] as const;
const PROJECT_OPTIONAL_FIELDS = ['pendingMerge', 'pendingPatch'] as const;
const PARSED_EVIDENCE_FIELDS = [
  'decodedSource',
  'imageInfo',
  'restoredPendingMerge',
  'restoredPendingPatch',
] as const;
const REPOSITORY_FIELDS = [
  'repositoryVersion',
  'identityVersion',
  'editSchemaVersion',
  'rendererSemanticsVersion',
  'sourceHash',
  'currentBranch',
  'branches',
  'snapshots',
  'revisions',
] as const;
const SNAPSHOT_FIELDS = ['id', 'edits'] as const;
const REVISION_FIELDS = [
  'id',
  'snapshotId',
  'parentId',
  'mergeParentId',
  'message',
  'createdAt',
] as const;
const PENDING_MERGE_FIELDS = [
  'currentBranch',
  'incomingBranch',
  'expectedCurrentRevisionId',
  'expectedIncomingRevisionId',
  'expectedBaseRevisionId',
  'resolutions',
  'cropResolution',
  'resizeResolution',
  'levelsResolution',
  'channelGainsResolution',
] as const;
const RESOLUTION_FIELDS = ['choice', 'value'] as const;
const IMAGE_INFO_FIELDS = [
  'originalWidth',
  'originalHeight',
  'workingWidth',
  'workingHeight',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOwn = (record: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const assertFields = (
  record: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void => {
  const allowed = new Set([...required, ...optional]);
  const missing = required.filter((key) => !hasOwn(record, key));
  const unexpected = Object.keys(record).filter((key) => !allowed.has(key));
  if (missing.length === 0 && unexpected.length === 0) return;

  const detail = [
    missing.length > 0 ? `missing: ${missing.join(', ')}` : '',
    unexpected.length > 0 ? `unexpected: ${unexpected.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  throw new Error(`${label} fields are invalid (${detail}).`);
};

const assertCanonicalSourceName = (value: unknown): string => {
  if (typeof value !== 'string') {
    throw new Error('Verified project sourceName must be a string.');
  }
  const canonicalName = value.trim().normalize('NFC');
  if (canonicalName.length === 0) {
    throw new Error('Verified project sourceName must not be empty or whitespace-only.');
  }
  if (canonicalName !== value) {
    throw new Error('Verified project sourceName must already be trimmed and NFC-normalized.');
  }
  return value;
};

const copyEdits = (value: unknown, label: string): EditSettings => {
  if (!isRecord(value)) throw new Error(`${label} must be an edit-settings object.`);
  assertFields(value, EDIT_SETTING_KEYS, [], label);
  if (!isEditSettings(value)) {
    throw new Error(`${label} are missing or outside the supported ranges.`);
  }
  return {
    cropEnabled: value.cropEnabled,
    cropX: value.cropX,
    cropY: value.cropY,
    cropWidth: value.cropWidth,
    cropHeight: value.cropHeight,
    resizeEnabled: value.resizeEnabled,
    resizeWidth: value.resizeWidth,
    resizeHeight: value.resizeHeight,
    levelsEnabled: value.levelsEnabled,
    inputBlack: value.inputBlack,
    inputWhite: value.inputWhite,
    outputBlack: value.outputBlack,
    outputWhite: value.outputWhite,
    channelGainsEnabled: value.channelGainsEnabled,
    redGain: value.redGain,
    greenGain: value.greenGain,
    blueGain: value.blueGain,
    rotationQuarterTurns: value.rotationQuarterTurns,
    flipHorizontal: value.flipHorizontal,
    flipVertical: value.flipVertical,
    brightness: value.brightness,
    contrast: value.contrast,
    saturation: value.saturation,
    grayscale: value.grayscale,
    sepia: value.sepia,
    invert: value.invert,
    hue: value.hue,
  };
};

const editsEqual = (left: EditSettings, right: EditSettings): boolean =>
  EDIT_SETTING_KEYS.every((key) => left[key] === right[key]);

const copyDecodedSource = (source: DecodedSource): DecodedSource => ({
  bytes: Uint8Array.from(source.bytes),
  mimeType: source.mimeType,
});

const validateImageInfo = (value: unknown): ImageInfo => {
  if (!isRecord(value)) {
    throw new Error('The decoded image validator returned malformed image information.');
  }
  assertFields(value, IMAGE_INFO_FIELDS, [], 'Decoded image information');
  if (
    typeof value.originalWidth !== 'number' ||
    typeof value.originalHeight !== 'number' ||
    typeof value.workingWidth !== 'number' ||
    typeof value.workingHeight !== 'number'
  ) {
    throw new Error('Decoded image dimensions must be numeric.');
  }
  const original = validateDecodedImageDimensions(value.originalWidth, value.originalHeight);
  const working = validateDecodedImageDimensions(value.workingWidth, value.workingHeight);
  return {
    originalWidth: original.width,
    originalHeight: original.height,
    workingWidth: working.width,
    workingHeight: working.height,
  };
};

const validateSource = async (
  sourceDataUrl: unknown,
  sourceHashValue: unknown,
  dependencies: VerifiedProjectCodecDependencies,
): Promise<{
  sourceDataUrl: string;
  sourceHash: SourceHash;
  decodedSource: DecodedSource;
  imageInfo: ImageInfo;
}> => {
  if (typeof sourceDataUrl !== 'string') {
    throw new Error('Verified project sourceDataUrl must be a string.');
  }

  let decodedSource: DecodedSource;
  try {
    decodedSource = decodeSourceDataUrl(sourceDataUrl);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'source decoding failed';
    throw new Error(`The verified project source envelope is invalid: ${detail}`, { cause });
  }

  const sourceHash = await verifySourceHash(decodedSource.bytes, sourceHashValue);
  preflightSourceDimensions(decodedSource);
  const validateDimensions = dependencies.validateDimensions ?? validateImageSourceDimensions;
  let imageInfo: ImageInfo;
  try {
    imageInfo = validateImageInfo(
      await validateDimensions(sourceDataUrl, copyDecodedSource(decodedSource)),
    );
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'dimension validation failed';
    throw new Error(`The verified project decoded image dimensions are invalid: ${detail}`, {
      cause,
    });
  }

  return {
    sourceDataUrl,
    sourceHash,
    decodedSource: copyDecodedSource(decodedSource),
    imageInfo,
  };
};

const repositoryDependencies = (
  dependencies: VerifiedProjectCodecDependencies,
): VerifiedRepositoryDependencies => (dependencies.digest ? { digest: dependencies.digest } : {});

const assertProjectConstants = (value: Record<string, unknown>): void => {
  if (value.format !== VERIFIED_PROJECT_FORMAT) {
    throw new Error(`Unsupported verified project format: ${String(value.format)}.`);
  }
  if (value.version !== VERIFIED_PROJECT_VERSION) {
    throw new Error(`Unsupported verified project version: ${String(value.version)}.`);
  }
  if (value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION) {
    throw new Error(
      `Unsupported verified project repository version: ${String(value.repositoryVersion)}.`,
    );
  }
  if (value.identityVersion !== REVISION_IDENTITY_VERSION) {
    throw new Error(
      `Unsupported verified project identity version: ${String(value.identityVersion)}.`,
    );
  }
  if (value.editSchemaVersion !== EDIT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported verified project edit schema version: ${String(value.editSchemaVersion)}.`,
    );
  }
  if (value.rendererSemanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION) {
    throw new Error(
      `Unsupported verified project renderer semantics: ${String(value.rendererSemanticsVersion)}.`,
    );
  }
};

const assertRepositoryContractsMatch = (
  project: Pick<
    VerifiedImageProjectFile,
    | 'repositoryVersion'
    | 'identityVersion'
    | 'editSchemaVersion'
    | 'rendererSemanticsVersion'
    | 'sourceHash'
  >,
  repository: VerifiedImageRepositoryState,
): void => {
  const fields = [
    'repositoryVersion',
    'identityVersion',
    'editSchemaVersion',
    'rendererSemanticsVersion',
    'sourceHash',
  ] as const;
  for (const field of fields) {
    if (project[field] !== repository[field]) {
      throw new Error(`Verified project ${field} does not match the verified repository contract.`);
    }
  }
};

const copyResolution = (
  value: VerifiedPendingImageMerge['resolutions'][keyof VerifiedPendingImageMerge['resolutions']],
) => (value ? { choice: value.choice, value: value.value } : value);

const copyPendingMerge = (pendingMerge: VerifiedPendingImageMerge): VerifiedPendingImageMerge => ({
  currentBranch: pendingMerge.currentBranch,
  incomingBranch: pendingMerge.incomingBranch,
  expectedCurrentRevisionId: pendingMerge.expectedCurrentRevisionId,
  expectedIncomingRevisionId: pendingMerge.expectedIncomingRevisionId,
  expectedBaseRevisionId: pendingMerge.expectedBaseRevisionId,
  resolutions: Object.fromEntries(
    Object.entries(pendingMerge.resolutions).map(([key, resolution]) => [
      key,
      copyResolution(resolution),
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
});

const validateProjectCropContext = (
  repository: VerifiedImageRepositoryState,
  workingEdits: EditSettings,
  stashes: readonly VerifiedImageStash[],
  pendingMerge: VerifiedPendingImageMerge | undefined,
  pendingPatch: PendingImagePatchReview | undefined,
  imageInfo: Pick<ImageInfo, 'originalWidth' | 'originalHeight'>,
): void => {
  for (const snapshot of Object.values(repository.snapshots)) {
    validateEditSettingsForFrame(snapshot.edits, imageInfo.originalWidth, imageInfo.originalHeight);
  }
  validateEditSettingsForFrame(workingEdits, imageInfo.originalWidth, imageInfo.originalHeight);
  for (const stash of stashes) {
    validateEditSettingsForFrame(
      stash.baseEdits,
      imageInfo.originalWidth,
      imageInfo.originalHeight,
    );
    validateEditSettingsForFrame(
      stash.targetEdits,
      imageInfo.originalWidth,
      imageInfo.originalHeight,
    );
  }
  if (pendingMerge?.cropResolution) {
    validateEditSettingsForFrame(
      { ...workingEdits, ...pendingMerge.cropResolution.value },
      imageInfo.originalWidth,
      imageInfo.originalHeight,
    );
  }
  if (pendingMerge?.resizeResolution) {
    validateEditSettingsForFrame(
      { ...workingEdits, ...pendingMerge.resizeResolution.value },
      imageInfo.originalWidth,
      imageInfo.originalHeight,
    );
  }
  if (pendingPatch) {
    validateEditSettingsForFrame(
      pendingPatch.patch.baseEdits,
      imageInfo.originalWidth,
      imageInfo.originalHeight,
    );
    validateEditSettingsForFrame(
      pendingPatch.patch.targetEdits,
      imageInfo.originalWidth,
      imageInfo.originalHeight,
    );
    if (pendingPatch.cropResolution) {
      validateEditSettingsForFrame(
        { ...workingEdits, ...pendingPatch.cropResolution.value },
        imageInfo.originalWidth,
        imageInfo.originalHeight,
      );
    }
    if (pendingPatch.resizeResolution) {
      validateEditSettingsForFrame(
        { ...workingEdits, ...pendingPatch.resizeResolution.value },
        imageInfo.originalWidth,
        imageInfo.originalHeight,
      );
    }
  }
};

const restorePendingMerge = (
  repository: VerifiedImageRepositoryState,
  value: unknown,
  workingEdits: EditSettings,
): VerifiedRestoredPendingImageMerge | undefined => {
  if (value === undefined) return undefined;
  const restored = restoreVerifiedPendingImageMerge(repository, value);
  if (!editsEqual(restored.workingEdits, workingEdits)) {
    throw new Error(
      'Verified project working edits do not match its restored pending-merge decisions.',
    );
  }
  return restoreVerifiedPendingImageMerge(repository, copyPendingMerge(restored.pendingMerge));
};

const restorePendingPatch = async (
  repository: VerifiedImageRepositoryState,
  value: unknown,
  workingEdits: EditSettings,
  dependencies: VerifiedProjectCodecDependencies,
): Promise<RestoredPendingImagePatchReview | undefined> => {
  if (value === undefined) return undefined;
  return restorePendingImagePatchReview(repository, workingEdits, value, {
    ...(dependencies.digest ? { digest: dependencies.digest } : {}),
  });
};

const buildProject = (
  sourceName: string,
  sourceDataUrl: string,
  sourceHash: SourceHash,
  repository: VerifiedImageRepositoryState,
  workingEdits: EditSettings,
  stashes: VerifiedImageStash[],
  pendingMerge?: VerifiedPendingImageMerge,
  pendingPatch?: PendingImagePatchReview,
): VerifiedImageProjectFile => ({
  format: VERIFIED_PROJECT_FORMAT,
  version: VERIFIED_PROJECT_VERSION,
  repositoryVersion: VERIFIED_REPOSITORY_VERSION,
  identityVersion: REVISION_IDENTITY_VERSION,
  editSchemaVersion: EDIT_SCHEMA_VERSION,
  rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
  sourceName,
  sourceDataUrl,
  sourceHash,
  repository,
  workingEdits,
  stashes: stashes.map(snapshotVerifiedImageStash),
  ...(pendingMerge ? { pendingMerge: copyPendingMerge(pendingMerge) } : {}),
  ...(pendingPatch ? { pendingPatch: snapshotPendingImagePatchReview(pendingPatch) } : {}),
});

export const createVerifiedProjectFile = async (
  input: CreateVerifiedProjectFileInput,
  dependencies: VerifiedProjectCodecDependencies = {},
): Promise<VerifiedImageProjectFile> => {
  const sourceName = assertCanonicalSourceName(input.sourceName);
  const source = await validateSource(input.sourceDataUrl, input.sourceHash, dependencies);
  const repository = await verifyVerifiedImageRepositoryState(
    input.repository,
    repositoryDependencies(dependencies),
  );
  const stashes = await validateVerifiedImageStashCollection(
    input.stashes ?? [],
    repository,
    repositoryDependencies(dependencies),
  );
  if (input.pendingMerge && input.pendingPatch) {
    throw new Error(
      'Verified projects cannot contain both a pending branch merge and patch review.',
    );
  }
  const projectContract = buildProject(
    sourceName,
    source.sourceDataUrl,
    source.sourceHash,
    repository,
    copyEdits(input.workingEdits, 'Verified project working edit settings'),
    stashes,
  );
  assertRepositoryContractsMatch(projectContract, repository);
  const restored = restorePendingMerge(
    repository,
    input.pendingMerge,
    projectContract.workingEdits,
  );
  const restoredPatch = await restorePendingPatch(
    repository,
    input.pendingPatch,
    projectContract.workingEdits,
    dependencies,
  );
  validateProjectCropContext(
    repository,
    projectContract.workingEdits,
    stashes,
    restored?.pendingMerge,
    restoredPatch?.pendingPatch,
    source.imageInfo,
  );
  return buildProject(
    sourceName,
    source.sourceDataUrl,
    source.sourceHash,
    repository,
    projectContract.workingEdits,
    stashes,
    restored?.pendingMerge,
    restoredPatch?.pendingPatch,
  );
};

export const isVerifiedProjectFileVersion = (
  value: unknown,
): value is Pick<VerifiedImageProjectFile, 'format' | 'version'> =>
  isRecord(value) &&
  hasOwn(value, 'format') &&
  hasOwn(value, 'version') &&
  value.format === VERIFIED_PROJECT_FORMAT &&
  value.version === VERIFIED_PROJECT_VERSION;

const utf8ByteLength = (value: string): number => new TextEncoder().encode(value).byteLength;

export const parseVerifiedProjectFile = async (
  text: string,
  dependencies: VerifiedProjectCodecDependencies = {},
): Promise<ParsedVerifiedImageProjectFile> => {
  if (typeof text !== 'string') throw new Error('Verified project input must be text.');
  if (
    text.length > MAX_VERIFIED_PROJECT_BYTES ||
    utf8ByteLength(text) > MAX_VERIFIED_PROJECT_BYTES
  ) {
    throw new Error('The verified ImageVC project exceeds the supported 64 MiB limit.');
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('The verified ImageVC project is not valid JSON.', { cause });
  }
  if (!isRecord(value)) {
    throw new Error('The verified ImageVC project wrapper must be an object.');
  }
  if (value.format === VERIFIED_PROJECT_FORMAT && value.version === 1) {
    throw new Error(
      'This ImageVC version-1 project uses prototype history and requires explicit migration to project v7 before it can be opened as verified history.',
    );
  }
  if (value.format === VERIFIED_PROJECT_FORMAT && value.version === 2) {
    throw new Error(
      'This ImageVC version-2 project uses an older edit schema and requires explicit edit-semantics migration to project v7 before it can be opened.',
    );
  }
  if (value.format === VERIFIED_PROJECT_FORMAT && value.version === 3) {
    throw new Error(
      'This ImageVC version-3 project uses edit schema 2 and requires explicit crop migration to project v7 before it can be opened.',
    );
  }
  if (value.format === VERIFIED_PROJECT_FORMAT && value.version === 4) {
    throw new Error(
      'This ImageVC version-4 project uses edit schema 3 and requires explicit resize migration to project v7 before it can be opened.',
    );
  }
  if (value.format === VERIFIED_PROJECT_FORMAT && value.version === 5) {
    throw new Error(
      'This ImageVC version-5 project requires explicit stash, patch-review, and tone migration to project v7 before it can be opened.',
    );
  }
  if (value.format === VERIFIED_PROJECT_FORMAT && value.version === 6) {
    throw new Error(
      'This ImageVC version-6 project uses edit schema 4 and requires explicit tone migration to project v7 before it can be opened.',
    );
  }
  if (value.format !== VERIFIED_PROJECT_FORMAT) {
    throw new Error(`Unsupported verified project format: ${String(value.format)}.`);
  }
  if (value.version !== VERIFIED_PROJECT_VERSION) {
    throw new Error(`Unsupported verified project version: ${String(value.version)}.`);
  }
  assertFields(value, PROJECT_REQUIRED_FIELDS, PROJECT_OPTIONAL_FIELDS, 'Verified project');
  assertProjectConstants(value);

  const sourceName = assertCanonicalSourceName(value.sourceName);
  const source = await validateSource(value.sourceDataUrl, value.sourceHash, dependencies);
  const repository = await verifyVerifiedImageRepositoryState(
    value.repository,
    repositoryDependencies(dependencies),
  );
  const stashes = await validateVerifiedImageStashCollection(
    value.stashes,
    repository,
    repositoryDependencies(dependencies),
  );
  if (value.pendingMerge !== undefined && value.pendingPatch !== undefined) {
    throw new Error(
      'Verified projects cannot contain both a pending branch merge and patch review.',
    );
  }
  const projectContract = buildProject(
    sourceName,
    source.sourceDataUrl,
    source.sourceHash,
    repository,
    copyEdits(value.workingEdits, 'Verified project working edit settings'),
    stashes,
  );
  assertRepositoryContractsMatch(projectContract, repository);
  const restored = restorePendingMerge(
    repository,
    value.pendingMerge,
    projectContract.workingEdits,
  );
  const restoredPatch = await restorePendingPatch(
    repository,
    value.pendingPatch,
    projectContract.workingEdits,
    dependencies,
  );
  validateProjectCropContext(
    repository,
    projectContract.workingEdits,
    stashes,
    restored?.pendingMerge,
    restoredPatch?.pendingPatch,
    source.imageInfo,
  );
  const project = buildProject(
    sourceName,
    source.sourceDataUrl,
    source.sourceHash,
    repository,
    projectContract.workingEdits,
    stashes,
    restored?.pendingMerge,
    restoredPatch?.pendingPatch,
  );

  return {
    ...project,
    decodedSource: copyDecodedSource(source.decodedSource),
    imageInfo: { ...source.imageInfo },
    ...(restored ? { restoredPendingMerge: restored } : {}),
    ...(restoredPatch ? { restoredPendingPatch: restoredPatch } : {}),
  };
};

const copySnapshotForSerialization = (value: unknown, key: string): VerifiedImageSnapshot => {
  if (!isRecord(value)) throw new Error(`Verified snapshot ${key} is malformed.`);
  assertFields(value, SNAPSHOT_FIELDS, [], `Verified snapshot ${key}`);
  const id = parseSnapshotId(value.id);
  if (parseSnapshotId(key) !== id) {
    throw new Error(`Verified snapshot map key does not match embedded ID: ${key}.`);
  }
  return { id, edits: copyEdits(value.edits, `Verified snapshot ${id} edit settings`) };
};

const copyRevisionForSerialization = (value: unknown, key: string): VerifiedImageRevision => {
  if (!isRecord(value)) throw new Error(`Verified revision ${key} is malformed.`);
  assertFields(value, REVISION_FIELDS, [], `Verified revision ${key}`);
  const id = parseRevisionId(value.id);
  if (parseRevisionId(key) !== id) {
    throw new Error(`Verified revision map key does not match embedded ID: ${key}.`);
  }
  if (
    typeof value.snapshotId !== 'string' ||
    (value.parentId !== null && typeof value.parentId !== 'string') ||
    (value.mergeParentId !== null && typeof value.mergeParentId !== 'string') ||
    typeof value.message !== 'string' ||
    typeof value.createdAt !== 'string'
  ) {
    throw new Error(`Verified revision ${id} has malformed identity fields.`);
  }
  return {
    id,
    snapshotId: parseSnapshotId(value.snapshotId),
    parentId: value.parentId === null ? null : parseRevisionId(value.parentId),
    mergeParentId: value.mergeParentId === null ? null : parseRevisionId(value.mergeParentId),
    message: value.message,
    createdAt: value.createdAt,
  };
};

const copyRepositoryForSerialization = (value: unknown): VerifiedImageRepositoryState => {
  if (!isRecord(value)) throw new Error('Verified project repository must be an object.');
  assertFields(value, REPOSITORY_FIELDS, [], 'Verified project repository');
  if (
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION ||
    value.identityVersion !== REVISION_IDENTITY_VERSION ||
    value.editSchemaVersion !== EDIT_SCHEMA_VERSION ||
    value.rendererSemanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    throw new Error('Verified project repository contract versions are unsupported.');
  }
  if (
    typeof value.currentBranch !== 'string' ||
    !isRecord(value.branches) ||
    !isRecord(value.snapshots) ||
    !isRecord(value.revisions)
  ) {
    throw new Error('Verified project repository maps are malformed.');
  }
  const sourceHash = assertSourceHash(value.sourceHash);
  const branches = Object.fromEntries(
    Object.entries(value.branches).map(([branch, head]) => [branch, parseRevisionId(head)]),
  );
  const snapshots = Object.fromEntries(
    Object.entries(value.snapshots).map(([id, snapshot]) => [
      id,
      copySnapshotForSerialization(snapshot, id),
    ]),
  );
  const revisions = Object.fromEntries(
    Object.entries(value.revisions).map(([id, revision]) => [
      id,
      copyRevisionForSerialization(revision, id),
    ]),
  );
  return {
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash,
    currentBranch: value.currentBranch,
    branches,
    snapshots,
    revisions,
  };
};

const copySerializableProject = (
  value: VerifiedImageProjectFile | ParsedVerifiedImageProjectFile,
): VerifiedImageProjectFile => {
  if (!isRecord(value)) throw new Error('Verified project serialization requires an object.');
  assertFields(
    value,
    PROJECT_REQUIRED_FIELDS,
    [...PROJECT_OPTIONAL_FIELDS, ...PARSED_EVIDENCE_FIELDS],
    'Verified project serialization input',
  );
  assertProjectConstants(value);
  const sourceName = assertCanonicalSourceName(value.sourceName);
  if (typeof value.sourceDataUrl !== 'string') {
    throw new Error('Verified project sourceDataUrl must be a string.');
  }
  const decodedSource = decodeSourceDataUrl(value.sourceDataUrl);
  const sourceHash = assertSourceHash(value.sourceHash);
  const repository = copyRepositoryForSerialization(value.repository);
  const workingEdits = copyEdits(value.workingEdits, 'Verified project working edit settings');
  if (!Array.isArray(value.stashes)) {
    throw new Error('Verified project stashes must be an array.');
  }
  const stashes = value.stashes.map(snapshotVerifiedImageStash);
  if (value.pendingMerge && value.pendingPatch) {
    throw new Error(
      'Verified projects cannot contain both a pending branch merge and patch review.',
    );
  }
  const restored = restorePendingMerge(repository, value.pendingMerge, workingEdits);
  const pendingPatch = value.pendingPatch
    ? snapshotPendingImagePatchReview(value.pendingPatch)
    : undefined;
  if (pendingPatch) {
    const head = repository.branches[repository.currentBranch];
    if (
      pendingPatch.patch.sourceHash !== repository.sourceHash ||
      pendingPatch.expectedCurrentBranch !== repository.currentBranch ||
      pendingPatch.expectedCurrentRevisionId !== head ||
      !editsEqual(pendingPatch.capturedWorkingEdits, workingEdits)
    ) {
      throw new Error('Verified project pending patch review is stale or source-incompatible.');
    }
  }
  const preflightDimensions = preflightSourceDimensions(decodedSource);
  if (preflightDimensions) {
    validateProjectCropContext(
      repository,
      workingEdits,
      stashes,
      restored?.pendingMerge,
      pendingPatch,
      {
        originalWidth: preflightDimensions.width,
        originalHeight: preflightDimensions.height,
      },
    );
  }
  const project = buildProject(
    sourceName,
    value.sourceDataUrl,
    sourceHash,
    repository,
    workingEdits,
    stashes,
  );
  assertRepositoryContractsMatch(project, repository);
  return buildProject(
    sourceName,
    value.sourceDataUrl,
    sourceHash,
    repository,
    workingEdits,
    stashes,
    restored?.pendingMerge,
    pendingPatch,
  );
};

const projectCanonicalObject = (project: VerifiedImageProjectFile): CanonicalObject =>
  project as unknown as CanonicalObject;

/**
 * Serializes only projects returned by createVerifiedProjectFile() or
 * parseVerifiedProjectFile(). The synchronous boundary rebuilds the exact
 * wrapper and validates its mutable working/pending state; asynchronous source,
 * dimension, and repository verification belongs to those constructors.
 */
export const serializeVerifiedProjectFile = (
  project: VerifiedImageProjectFile | ParsedVerifiedImageProjectFile,
): string => {
  const serialized = canonical(projectCanonicalObject(copySerializableProject(project)));
  if (utf8ByteLength(serialized) > MAX_VERIFIED_PROJECT_BYTES) {
    throw new Error('The verified ImageVC project exceeds the supported 64 MiB limit.');
  }
  return serialized;
};

export const verifiedProjectFilename = (sourceName: string): string => {
  const canonicalName = assertCanonicalSourceName(sourceName);
  const stem = canonicalName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  return `${stem || 'image'}.imagevc.v7.json`;
};
