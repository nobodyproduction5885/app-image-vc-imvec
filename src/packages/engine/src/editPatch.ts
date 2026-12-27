import { canonical, type CanonicalObject } from '@imagevc/shared';

import {
  CHANNEL_GAIN_EDIT_SETTING_KEYS,
  CROP_EDIT_SETTING_KEYS,
  EDIT_SETTING_KEYS,
  LEVELS_EDIT_SETTING_KEYS,
  RESIZE_EDIT_SETTING_KEYS,
  SCALAR_EDIT_SETTING_KEYS,
  channelGainsEditSettingsEqual,
  copyChannelGainsEditSettings,
  copyCropEditSettings,
  copyLevelsEditSettings,
  copyResizeEditSettings,
  cropEditSettingsEqual,
  editsEqual,
  isChannelGainsEditSettings,
  isCropEditSettings,
  isEditSettingValue,
  isEditSettings,
  isLevelsEditSettings,
  isResizeEditSettings,
  levelsEditSettingsEqual,
  resizeEditSettingsEqual,
  type ChannelGainsEditSettings,
  type CropEditSettings,
  type EditSettings,
  type LevelsEditSettings,
  type ResizeEditSettings,
  type ScalarEditSettingKey,
} from './imageVersioning.js';
import {
  EDIT_SCHEMA_VERSION,
  REVISION_IDENTITY_VERSION,
  parseRevisionId,
  parseSnapshotId,
  type RevisionId,
  type Sha256Digest,
  type SnapshotId,
  webCryptoSha256,
} from './revisionIdentity.js';
import { IMAGE_EDIT_SEMANTICS_VERSION } from './rgbaEdits.js';
import { parseHash, type Hash } from './types.js';
import {
  VERIFIED_REPOSITORY_VERSION,
  verifyVerifiedImageRepositoryState,
  type VerifiedImageRepositoryState,
  type VerifiedRepositoryDependencies,
} from './verifiedImageVersioning.js';

export const IMAGEVC_EDIT_PATCH_FORMAT = 'imagevc-edit-patch' as const;
export const IMAGEVC_EDIT_PATCH_VERSION = 1 as const;
export const IMAGEVC_EDIT_PATCH_IDENTITY_VERSION = 1 as const;

declare const imageVcEditPatchIdBrand: unique symbol;
export type ImageVcEditPatchId = `imagevc-patch-v1-sha256:${string}` & {
  readonly [imageVcEditPatchIdBrand]: true;
};

export type ImageVcEditPatchOriginKind = 'revision' | 'stash' | 'imported' | 'inverted';

export interface ImageVcEditPatchOrigin {
  kind: ImageVcEditPatchOriginKind;
  revisionId: RevisionId | null;
  parentRevisionId: RevisionId | null;
  snapshotId: SnapshotId | null;
  message: string | null;
  createdAt: string | null;
  invertedFromPatchId: ImageVcEditPatchId | null;
}

export interface ImageVcEditPatchPayload {
  format: typeof IMAGEVC_EDIT_PATCH_FORMAT;
  version: typeof IMAGEVC_EDIT_PATCH_VERSION;
  identityVersion: typeof IMAGEVC_EDIT_PATCH_IDENTITY_VERSION;
  sourceHash: Hash;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  revisionIdentityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  baseEdits: EditSettings;
  targetEdits: EditSettings;
  origin: ImageVcEditPatchOrigin;
}

export interface ImageVcEditPatch extends ImageVcEditPatchPayload {
  patchId: ImageVcEditPatchId;
}

export interface ImageEditPatchScalarDifference {
  key: ScalarEditSettingKey;
  base: number;
  current: number;
  target: number;
}

export interface ImageEditPatchCropDifference {
  base: CropEditSettings;
  current: CropEditSettings;
  target: CropEditSettings;
}

export interface ImageEditPatchResizeDifference {
  base: ResizeEditSettings;
  current: ResizeEditSettings;
  target: ResizeEditSettings;
}

export interface ImageEditPatchLevelsDifference {
  base: LevelsEditSettings;
  current: LevelsEditSettings;
  target: LevelsEditSettings;
}

export interface ImageEditPatchChannelGainsDifference {
  base: ChannelGainsEditSettings;
  current: ChannelGainsEditSettings;
  target: ChannelGainsEditSettings;
}

export interface ImageVcEditPatchPreview {
  patch: ImageVcEditPatch;
  currentEdits: EditSettings;
  mergedEdits: EditSettings;
  scalarDifferences: ImageEditPatchScalarDifference[];
  scalarConflicts: ImageEditPatchScalarDifference[];
  cropDifference: ImageEditPatchCropDifference | null;
  cropConflict: ImageEditPatchCropDifference | null;
  resizeDifference: ImageEditPatchResizeDifference | null;
  resizeConflict: ImageEditPatchResizeDifference | null;
  levelsDifference: ImageEditPatchLevelsDifference | null;
  levelsConflict: ImageEditPatchLevelsDifference | null;
  channelGainsDifference: ImageEditPatchChannelGainsDifference | null;
  channelGainsConflict: ImageEditPatchChannelGainsDifference | null;
  changeCount: number;
  conflictCount: number;
  noOp: boolean;
  alreadyApplied: boolean;
  cleanlyApplicable: boolean;
}

export type ImagePatchResolutionChoice = 'current' | 'target' | 'custom';

export interface ImagePatchScalarResolution {
  choice: ImagePatchResolutionChoice;
  value: number;
}

export interface ImagePatchCropResolution {
  choice: ImagePatchResolutionChoice;
  value: CropEditSettings;
}

export interface ImagePatchResizeResolution {
  choice: ImagePatchResolutionChoice;
  value: ResizeEditSettings;
}

export interface ImagePatchLevelsResolution {
  choice: ImagePatchResolutionChoice;
  value: LevelsEditSettings;
}

export interface ImagePatchChannelGainsResolution {
  choice: ImagePatchResolutionChoice;
  value: ChannelGainsEditSettings;
}

export interface PendingImagePatchReview {
  patch: ImageVcEditPatch;
  expectedCurrentBranch: string;
  expectedCurrentRevisionId: RevisionId;
  capturedWorkingEdits: EditSettings;
  scalarResolutions: Partial<Record<ScalarEditSettingKey, ImagePatchScalarResolution>>;
  cropResolution: ImagePatchCropResolution | null;
  resizeResolution: ImagePatchResizeResolution | null;
  levelsResolution: ImagePatchLevelsResolution | null;
  channelGainsResolution: ImagePatchChannelGainsResolution | null;
}

export interface RestoredPendingImagePatchReview {
  pendingPatch: PendingImagePatchReview;
  preview: ImageVcEditPatchPreview;
  resolvedWorkingEdits: EditSettings;
  unresolvedScalarConflicts: ImageEditPatchScalarDifference[];
  unresolvedCropConflict: ImageEditPatchCropDifference | null;
  unresolvedResizeConflict: ImageEditPatchResizeDifference | null;
  unresolvedLevelsConflict: ImageEditPatchLevelsDifference | null;
  unresolvedChannelGainsConflict: ImageEditPatchChannelGainsDifference | null;
  unresolvedCount: number;
}

export interface CreateImageVcEditPatchDependencies {
  digest?: Sha256Digest;
}

const PATCH_ID_PATTERN = /^imagevc-patch-v1-sha256:[0-9a-f]{64}$/;
const CANONICAL_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const PATCH_FIELDS = [
  'format',
  'version',
  'identityVersion',
  'sourceHash',
  'repositoryVersion',
  'revisionIdentityVersion',
  'editSchemaVersion',
  'rendererSemanticsVersion',
  'baseEdits',
  'targetEdits',
  'origin',
  'patchId',
] as const;
const PAYLOAD_FIELDS = PATCH_FIELDS.filter((field) => field !== 'patchId');
const ORIGIN_FIELDS = [
  'kind',
  'revisionId',
  'parentRevisionId',
  'snapshotId',
  'message',
  'createdAt',
  'invertedFromPatchId',
] as const;
const PENDING_PATCH_FIELDS = [
  'patch',
  'expectedCurrentBranch',
  'expectedCurrentRevisionId',
  'capturedWorkingEdits',
  'scalarResolutions',
  'cropResolution',
  'resizeResolution',
  'levelsResolution',
  'channelGainsResolution',
] as const;
const RESOLUTION_FIELDS = ['choice', 'value'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOwn = (value: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const assertExactFields = (
  value: Record<string, unknown>,
  fields: readonly string[],
  label: string,
): void => {
  const expected = new Set(fields);
  const missing = fields.filter((field) => !hasOwn(value, field));
  const unexpected = Object.keys(value).filter((field) => !expected.has(field));
  if (missing.length === 0 && unexpected.length === 0) return;
  throw new Error(
    `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; ` +
      `unexpected: ${unexpected.join(', ') || 'none'}).`,
  );
};

const copyEdits = (edits: EditSettings): EditSettings => ({
  cropEnabled: edits.cropEnabled,
  cropX: edits.cropX,
  cropY: edits.cropY,
  cropWidth: edits.cropWidth,
  cropHeight: edits.cropHeight,
  resizeEnabled: edits.resizeEnabled,
  resizeWidth: edits.resizeWidth,
  resizeHeight: edits.resizeHeight,
  levelsEnabled: edits.levelsEnabled,
  inputBlack: edits.inputBlack,
  inputWhite: edits.inputWhite,
  outputBlack: edits.outputBlack,
  outputWhite: edits.outputWhite,
  channelGainsEnabled: edits.channelGainsEnabled,
  redGain: edits.redGain,
  greenGain: edits.greenGain,
  blueGain: edits.blueGain,
  rotationQuarterTurns: edits.rotationQuarterTurns,
  flipHorizontal: edits.flipHorizontal,
  flipVertical: edits.flipVertical,
  brightness: edits.brightness,
  contrast: edits.contrast,
  saturation: edits.saturation,
  grayscale: edits.grayscale,
  sepia: edits.sepia,
  invert: edits.invert,
  hue: edits.hue,
});

const copyExactEdits = (value: unknown, label: string): EditSettings => {
  if (!isRecord(value)) throw new Error(`${label} must be an edit-settings object.`);
  assertExactFields(value, EDIT_SETTING_KEYS, label);
  if (!isEditSettings(value)) throw new Error(`${label} are outside the supported ranges.`);
  return copyEdits(value);
};

const canonicalMessage = (value: unknown, label: string): string => {
  if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
  const normalized = value.trim().normalize('NFC');
  if (normalized.length === 0 || normalized !== value) {
    throw new Error(`${label} must be non-empty, trimmed, and NFC-normalized.`);
  }
  return value;
};

const canonicalTimestamp = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !CANONICAL_TIMESTAMP_PATTERN.test(value)) {
    throw new Error(`${label} must use canonical UTC format YYYY-MM-DDTHH:mm:ss.sssZ.`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error(`${label} must be a valid canonical UTC timestamp.`);
  }
  return value;
};

export const isImageVcEditPatchId = (value: unknown): value is ImageVcEditPatchId =>
  typeof value === 'string' && PATCH_ID_PATTERN.test(value);

export const parseImageVcEditPatchId = (value: unknown): ImageVcEditPatchId => {
  if (!isImageVcEditPatchId(value)) {
    throw new Error(
      'Expected a patch ID in the form imagevc-patch-v1-sha256:<64 lowercase hex characters>.',
    );
  }
  return value;
};

const copyOrigin = (value: unknown): ImageVcEditPatchOrigin => {
  if (!isRecord(value)) throw new Error('Patch origin must be an object.');
  assertExactFields(value, ORIGIN_FIELDS, 'Patch origin');
  if (!['revision', 'stash', 'imported', 'inverted'].includes(String(value.kind))) {
    throw new Error(`Unsupported patch origin kind: ${String(value.kind)}.`);
  }
  const kind = value.kind as ImageVcEditPatchOriginKind;
  const revisionId = value.revisionId === null ? null : parseRevisionId(value.revisionId);
  const parentRevisionId =
    value.parentRevisionId === null ? null : parseRevisionId(value.parentRevisionId);
  const snapshotId = value.snapshotId === null ? null : parseSnapshotId(value.snapshotId);
  const message =
    value.message === null ? null : canonicalMessage(value.message, 'Patch origin message');
  const createdAt =
    value.createdAt === null ? null : canonicalTimestamp(value.createdAt, 'Patch origin timestamp');
  const invertedFromPatchId =
    value.invertedFromPatchId === null ? null : parseImageVcEditPatchId(value.invertedFromPatchId);

  if ((message === null) !== (createdAt === null)) {
    throw new Error('Patch origin message and timestamp must both be present or both be null.');
  }
  if (parentRevisionId !== null && revisionId === null) {
    throw new Error('Patch origin parent revision requires an origin revision.');
  }
  if (revisionId !== null && snapshotId === null) {
    throw new Error('Patch origin revision requires an origin snapshot.');
  }
  if (
    (kind === 'revision' || kind === 'stash') &&
    (revisionId === null || snapshotId === null || message === null || createdAt === null)
  ) {
    throw new Error(
      `${kind === 'revision' ? 'Revision' : 'Stash'} patch origin metadata is incomplete.`,
    );
  }
  if (kind === 'stash' && parentRevisionId !== null) {
    throw new Error('Stash patch origins do not carry a parent revision.');
  }
  if (kind === 'inverted' && invertedFromPatchId === null) {
    throw new Error('Inverted patch origins require invertedFromPatchId.');
  }
  if (kind !== 'inverted' && invertedFromPatchId !== null) {
    throw new Error('Only inverted patch origins may carry invertedFromPatchId.');
  }
  return {
    kind,
    revisionId,
    parentRevisionId,
    snapshotId,
    message,
    createdAt,
    invertedFromPatchId,
  };
};

const copyPayload = (value: unknown): ImageVcEditPatchPayload => {
  if (!isRecord(value)) throw new Error('Edit patch payload must be an object.');
  assertExactFields(value, PAYLOAD_FIELDS, 'Edit patch payload');
  if (value.format !== IMAGEVC_EDIT_PATCH_FORMAT) {
    throw new Error(`Unsupported edit patch format: ${String(value.format)}.`);
  }
  if (value.version !== IMAGEVC_EDIT_PATCH_VERSION) {
    throw new Error(`Unsupported edit patch version: ${String(value.version)}.`);
  }
  if (value.identityVersion !== IMAGEVC_EDIT_PATCH_IDENTITY_VERSION) {
    throw new Error(`Unsupported edit patch identity version: ${String(value.identityVersion)}.`);
  }
  if (value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION) {
    throw new Error(`Unsupported patch repository version: ${String(value.repositoryVersion)}.`);
  }
  if (value.revisionIdentityVersion !== REVISION_IDENTITY_VERSION) {
    throw new Error(
      `Unsupported patch revision identity version: ${String(value.revisionIdentityVersion)}.`,
    );
  }
  if (value.editSchemaVersion !== EDIT_SCHEMA_VERSION) {
    throw new Error(`Unsupported patch edit schema version: ${String(value.editSchemaVersion)}.`);
  }
  if (value.rendererSemanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION) {
    throw new Error(
      `Unsupported patch renderer semantics: ${String(value.rendererSemanticsVersion)}.`,
    );
  }
  return {
    format: IMAGEVC_EDIT_PATCH_FORMAT,
    version: IMAGEVC_EDIT_PATCH_VERSION,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
    sourceHash: parseHash(value.sourceHash),
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    revisionIdentityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits: copyExactEdits(value.baseEdits, 'Patch base edit settings'),
    targetEdits: copyExactEdits(value.targetEdits, 'Patch target edit settings'),
    origin: copyOrigin(value.origin),
  };
};

const semanticIdentityObject = (payload: ImageVcEditPatchPayload): CanonicalObject => ({
  format: payload.format,
  version: payload.version,
  identityVersion: payload.identityVersion,
  sourceHash: payload.sourceHash,
  repositoryVersion: payload.repositoryVersion,
  revisionIdentityVersion: payload.revisionIdentityVersion,
  editSchemaVersion: payload.editSchemaVersion,
  rendererSemanticsVersion: payload.rendererSemanticsVersion,
  baseEdits: payload.baseEdits as unknown as CanonicalObject,
  targetEdits: payload.targetEdits as unknown as CanonicalObject,
});

export const canonicalImageVcEditPatchIdentity = (value: unknown): string =>
  canonical(semanticIdentityObject(copyPayload(value)));

const requireDigest = async (bytes: Uint8Array, digest: Sha256Digest): Promise<Uint8Array> => {
  let result: Uint8Array;
  try {
    result = await digest(Uint8Array.from(bytes));
  } catch (cause) {
    const detail = cause instanceof Error ? ` ${cause.message}` : '';
    throw new Error(`Failed to compute edit patch SHA-256 digest.${detail}`, { cause });
  }
  if (!(result instanceof Uint8Array) || result.byteLength !== 32) {
    throw new Error('The edit patch SHA-256 digest implementation must return 32 bytes.');
  }
  return result;
};

const lowercaseHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export const computeImageVcEditPatchId = async (
  value: unknown,
  digest: Sha256Digest = webCryptoSha256,
): Promise<ImageVcEditPatchId> => {
  const bytes = new TextEncoder().encode(canonicalImageVcEditPatchIdentity(value));
  return parseImageVcEditPatchId(
    `imagevc-patch-v1-sha256:${lowercaseHex(await requireDigest(bytes, digest))}`,
  );
};

export const createImageVcEditPatch = async (
  value: unknown,
  dependencies: CreateImageVcEditPatchDependencies = {},
): Promise<ImageVcEditPatch> => {
  const payload = copyPayload(value);
  const patchId = await computeImageVcEditPatchId(payload, dependencies.digest);
  return { ...payload, patchId };
};

export const verifyImageVcEditPatch = async (
  value: unknown,
  dependencies: CreateImageVcEditPatchDependencies = {},
): Promise<ImageVcEditPatch> => {
  if (!isRecord(value)) throw new Error('Edit patch must be an object.');
  assertExactFields(value, PATCH_FIELDS, 'Edit patch');
  const patchId = parseImageVcEditPatchId(value.patchId);
  const payloadRecord = Object.fromEntries(PAYLOAD_FIELDS.map((field) => [field, value[field]]));
  const payload = copyPayload(payloadRecord);
  const computed = await computeImageVcEditPatchId(payload, dependencies.digest);
  if (patchId !== computed) {
    throw new Error(`Edit patch identity mismatch: expected ${patchId}, recomputed ${computed}.`);
  }
  return { ...payload, patchId };
};

const copyPatch = (patch: ImageVcEditPatch): ImageVcEditPatch => ({
  ...patch,
  baseEdits: copyEdits(patch.baseEdits),
  targetEdits: copyEdits(patch.targetEdits),
  origin: { ...patch.origin },
});

/**
 * Rebuilds the exact in-memory patch shape without performing asynchronous ID verification.
 * Persisted or imported input must pass verifyImageVcEditPatch() before this snapshot helper is used.
 */
export const snapshotImageVcEditPatch = (value: unknown): ImageVcEditPatch => {
  if (!isRecord(value)) throw new Error('Edit patch must be an object.');
  assertExactFields(value, PATCH_FIELDS, 'Edit patch');
  const payloadRecord = Object.fromEntries(PAYLOAD_FIELDS.map((field) => [field, value[field]]));
  return {
    ...copyPayload(payloadRecord),
    patchId: parseImageVcEditPatchId(value.patchId),
  };
};

export const serializeCanonicalImageVcEditPatch = (value: ImageVcEditPatch): string =>
  canonical(snapshotImageVcEditPatch(value) as unknown as CanonicalObject);

export const snapshotPendingImagePatchReview = (
  pendingPatch: PendingImagePatchReview,
): PendingImagePatchReview => ({
  patch: copyPatch(pendingPatch.patch),
  expectedCurrentBranch: pendingPatch.expectedCurrentBranch,
  expectedCurrentRevisionId: pendingPatch.expectedCurrentRevisionId,
  capturedWorkingEdits: copyEdits(pendingPatch.capturedWorkingEdits),
  scalarResolutions: Object.fromEntries(
    Object.entries(pendingPatch.scalarResolutions).map(([key, resolution]) => [
      key,
      resolution ? { ...resolution } : resolution,
    ]),
  ) as PendingImagePatchReview['scalarResolutions'],
  cropResolution: pendingPatch.cropResolution
    ? {
        choice: pendingPatch.cropResolution.choice,
        value: { ...pendingPatch.cropResolution.value },
      }
    : null,
  resizeResolution: pendingPatch.resizeResolution
    ? {
        choice: pendingPatch.resizeResolution.choice,
        value: { ...pendingPatch.resizeResolution.value },
      }
    : null,
  levelsResolution: pendingPatch.levelsResolution
    ? {
        choice: pendingPatch.levelsResolution.choice,
        value: copyLevelsEditSettings(pendingPatch.levelsResolution.value),
      }
    : null,
  channelGainsResolution: pendingPatch.channelGainsResolution
    ? {
        choice: pendingPatch.channelGainsResolution.choice,
        value: copyChannelGainsEditSettings(pendingPatch.channelGainsResolution.value),
      }
    : null,
});

const assignScalar = (edits: EditSettings, key: ScalarEditSettingKey, value: number): void => {
  (edits as unknown as Record<ScalarEditSettingKey, number>)[key] = value;
};

const assignCrop = (edits: EditSettings, crop: CropEditSettings): void => {
  const target = edits as unknown as Record<(typeof CROP_EDIT_SETTING_KEYS)[number], number>;
  for (const key of CROP_EDIT_SETTING_KEYS) target[key] = crop[key];
};

const assignResize = (edits: EditSettings, resize: ResizeEditSettings): void => {
  const target = edits as unknown as Record<(typeof RESIZE_EDIT_SETTING_KEYS)[number], number>;
  for (const key of RESIZE_EDIT_SETTING_KEYS) target[key] = resize[key];
};

const assignLevels = (edits: EditSettings, levels: LevelsEditSettings): void => {
  const target = edits as unknown as Record<(typeof LEVELS_EDIT_SETTING_KEYS)[number], number>;
  for (const key of LEVELS_EDIT_SETTING_KEYS) target[key] = levels[key];
};

const assignChannelGains = (edits: EditSettings, gains: ChannelGainsEditSettings): void => {
  const target = edits as unknown as Record<
    (typeof CHANNEL_GAIN_EDIT_SETTING_KEYS)[number],
    number
  >;
  for (const key of CHANNEL_GAIN_EDIT_SETTING_KEYS) target[key] = gains[key];
};

export const previewImageVcEditPatch = (
  patchValue: ImageVcEditPatch,
  currentValue: EditSettings,
): ImageVcEditPatchPreview => {
  const patch = copyPatch(patchValue);
  const currentEdits = copyExactEdits(currentValue, 'Current patch-review edit settings');
  const mergedEdits = copyEdits(currentEdits);
  const scalarDifferences: ImageEditPatchScalarDifference[] = [];
  const scalarConflicts: ImageEditPatchScalarDifference[] = [];
  let targetGroups = 0;

  for (const key of SCALAR_EDIT_SETTING_KEYS) {
    const base = patch.baseEdits[key];
    const target = patch.targetEdits[key];
    if (base === target) continue;
    const difference = { key, base, current: currentEdits[key], target };
    scalarDifferences.push(difference);
    if (difference.current === base) {
      assignScalar(mergedEdits, key, target);
    } else if (difference.current === target) {
      targetGroups += 1;
    } else {
      scalarConflicts.push({ ...difference });
    }
  }

  let cropDifference: ImageEditPatchCropDifference | null = null;
  let cropConflict: ImageEditPatchCropDifference | null = null;
  const baseCrop = copyCropEditSettings(patch.baseEdits);
  const targetCrop = copyCropEditSettings(patch.targetEdits);
  const currentCrop = copyCropEditSettings(currentEdits);
  if (!cropEditSettingsEqual(baseCrop, targetCrop)) {
    cropDifference = { base: baseCrop, current: currentCrop, target: targetCrop };
    if (cropEditSettingsEqual(currentCrop, baseCrop)) {
      assignCrop(mergedEdits, targetCrop);
    } else if (cropEditSettingsEqual(currentCrop, targetCrop)) {
      targetGroups += 1;
    } else {
      cropConflict = {
        base: copyCropEditSettings(baseCrop),
        current: copyCropEditSettings(currentCrop),
        target: copyCropEditSettings(targetCrop),
      };
    }
  }

  let resizeDifference: ImageEditPatchResizeDifference | null = null;
  let resizeConflict: ImageEditPatchResizeDifference | null = null;
  const baseResize = copyResizeEditSettings(patch.baseEdits);
  const targetResize = copyResizeEditSettings(patch.targetEdits);
  const currentResize = copyResizeEditSettings(currentEdits);
  if (!resizeEditSettingsEqual(baseResize, targetResize)) {
    resizeDifference = { base: baseResize, current: currentResize, target: targetResize };
    if (resizeEditSettingsEqual(currentResize, baseResize)) {
      assignResize(mergedEdits, targetResize);
    } else if (resizeEditSettingsEqual(currentResize, targetResize)) {
      targetGroups += 1;
    } else {
      resizeConflict = {
        base: copyResizeEditSettings(baseResize),
        current: copyResizeEditSettings(currentResize),
        target: copyResizeEditSettings(targetResize),
      };
    }
  }

  let levelsDifference: ImageEditPatchLevelsDifference | null = null;
  let levelsConflict: ImageEditPatchLevelsDifference | null = null;
  const baseLevels = copyLevelsEditSettings(patch.baseEdits);
  const targetLevels = copyLevelsEditSettings(patch.targetEdits);
  const currentLevels = copyLevelsEditSettings(currentEdits);
  if (!levelsEditSettingsEqual(baseLevels, targetLevels)) {
    levelsDifference = { base: baseLevels, current: currentLevels, target: targetLevels };
    if (levelsEditSettingsEqual(currentLevels, baseLevels)) {
      assignLevels(mergedEdits, targetLevels);
    } else if (levelsEditSettingsEqual(currentLevels, targetLevels)) {
      targetGroups += 1;
    } else {
      levelsConflict = {
        base: copyLevelsEditSettings(baseLevels),
        current: copyLevelsEditSettings(currentLevels),
        target: copyLevelsEditSettings(targetLevels),
      };
    }
  }

  let channelGainsDifference: ImageEditPatchChannelGainsDifference | null = null;
  let channelGainsConflict: ImageEditPatchChannelGainsDifference | null = null;
  const baseChannelGains = copyChannelGainsEditSettings(patch.baseEdits);
  const targetChannelGains = copyChannelGainsEditSettings(patch.targetEdits);
  const currentChannelGains = copyChannelGainsEditSettings(currentEdits);
  if (!channelGainsEditSettingsEqual(baseChannelGains, targetChannelGains)) {
    channelGainsDifference = {
      base: baseChannelGains,
      current: currentChannelGains,
      target: targetChannelGains,
    };
    if (channelGainsEditSettingsEqual(currentChannelGains, baseChannelGains)) {
      assignChannelGains(mergedEdits, targetChannelGains);
    } else if (channelGainsEditSettingsEqual(currentChannelGains, targetChannelGains)) {
      targetGroups += 1;
    } else {
      channelGainsConflict = {
        base: copyChannelGainsEditSettings(baseChannelGains),
        current: copyChannelGainsEditSettings(currentChannelGains),
        target: copyChannelGainsEditSettings(targetChannelGains),
      };
    }
  }

  const changeCount =
    scalarDifferences.length +
    Number(cropDifference !== null) +
    Number(resizeDifference !== null) +
    Number(levelsDifference !== null) +
    Number(channelGainsDifference !== null);
  const conflictCount =
    scalarConflicts.length +
    Number(cropConflict !== null) +
    Number(resizeConflict !== null) +
    Number(levelsConflict !== null) +
    Number(channelGainsConflict !== null);
  return {
    patch,
    currentEdits,
    mergedEdits,
    scalarDifferences: scalarDifferences.map((difference) => ({ ...difference })),
    scalarConflicts: scalarConflicts.map((difference) => ({ ...difference })),
    cropDifference,
    cropConflict,
    resizeDifference,
    resizeConflict,
    levelsDifference,
    levelsConflict,
    channelGainsDifference,
    channelGainsConflict,
    changeCount,
    conflictCount,
    noOp: changeCount === 0,
    alreadyApplied: changeCount > 0 && targetGroups === changeCount,
    cleanlyApplicable: changeCount > 0 && conflictCount === 0 && targetGroups !== changeCount,
  };
};

const requireRepositoryPatchCompatibility = (
  repository: VerifiedImageRepositoryState,
  patch: ImageVcEditPatch,
): void => {
  if (repository.sourceHash !== patch.sourceHash) {
    throw new Error('Edit patch source hash does not match the verified repository source.');
  }
  if (
    repository.repositoryVersion !== patch.repositoryVersion ||
    repository.identityVersion !== patch.revisionIdentityVersion ||
    repository.editSchemaVersion !== patch.editSchemaVersion ||
    repository.rendererSemanticsVersion !== patch.rendererSemanticsVersion
  ) {
    throw new Error('Edit patch contracts do not match the verified repository contracts.');
  }
};

const currentRevisionId = (repository: VerifiedImageRepositoryState): RevisionId => {
  const head = repository.branches[repository.currentBranch];
  if (!head) throw new Error('Verified repository current branch has no head revision.');
  return head;
};

export const createPendingImagePatchReview = async (
  repositoryValue: VerifiedImageRepositoryState,
  currentEditsValue: EditSettings,
  patchValue: ImageVcEditPatch,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<PendingImagePatchReview> => {
  const repository = await verifyVerifiedImageRepositoryState(repositoryValue, dependencies);
  const patch = await verifyImageVcEditPatch(patchValue, dependencies);
  requireRepositoryPatchCompatibility(repository, patch);
  const currentEdits = copyExactEdits(currentEditsValue, 'Captured patch-review edit settings');
  previewImageVcEditPatch(patch, currentEdits);
  return {
    patch,
    expectedCurrentBranch: repository.currentBranch,
    expectedCurrentRevisionId: currentRevisionId(repository),
    capturedWorkingEdits: currentEdits,
    scalarResolutions: {},
    cropResolution: null,
    resizeResolution: null,
    levelsResolution: null,
    channelGainsResolution: null,
  };
};

const copyScalarResolution = (
  value: unknown,
  key: ScalarEditSettingKey,
  conflict: ImageEditPatchScalarDifference,
): ImagePatchScalarResolution => {
  if (!isRecord(value)) throw new Error(`Patch resolution for ${key} must be an object.`);
  assertExactFields(value, RESOLUTION_FIELDS, `Patch resolution for ${key}`);
  if (value.choice !== 'current' && value.choice !== 'target' && value.choice !== 'custom') {
    throw new Error(`Patch resolution for ${key} has an unsupported choice.`);
  }
  if (!isEditSettingValue(key, value.value)) {
    throw new Error(`Patch resolution for ${key} has an invalid value.`);
  }
  if (value.choice === 'current' && value.value !== conflict.current) {
    throw new Error(`Current patch resolution for ${key} must select the complete current value.`);
  }
  if (value.choice === 'target' && value.value !== conflict.target) {
    throw new Error(`Target patch resolution for ${key} must select the complete target value.`);
  }
  return { choice: value.choice, value: value.value };
};

const copyCropResolution = (
  value: unknown,
  conflict: ImageEditPatchCropDifference,
): ImagePatchCropResolution => {
  if (!isRecord(value)) throw new Error('Patch crop resolution must be an object.');
  assertExactFields(value, RESOLUTION_FIELDS, 'Patch crop resolution');
  if (value.choice !== 'current' && value.choice !== 'target' && value.choice !== 'custom') {
    throw new Error('Patch crop resolution has an unsupported choice.');
  }
  if (!isRecord(value.value)) throw new Error('Patch crop resolution requires a complete tuple.');
  assertExactFields(value.value, CROP_EDIT_SETTING_KEYS, 'Patch crop resolution value');
  if (!isCropEditSettings(value.value)) throw new Error('Patch crop resolution is invalid.');
  const copied = copyCropEditSettings(value.value);
  if (value.choice === 'current' && !cropEditSettingsEqual(copied, conflict.current)) {
    throw new Error('Current patch crop resolution must select the complete current tuple.');
  }
  if (value.choice === 'target' && !cropEditSettingsEqual(copied, conflict.target)) {
    throw new Error('Target patch crop resolution must select the complete target tuple.');
  }
  return { choice: value.choice, value: copied };
};

const copyResizeResolution = (
  value: unknown,
  conflict: ImageEditPatchResizeDifference,
): ImagePatchResizeResolution => {
  if (!isRecord(value)) throw new Error('Patch resize resolution must be an object.');
  assertExactFields(value, RESOLUTION_FIELDS, 'Patch resize resolution');
  if (value.choice !== 'current' && value.choice !== 'target' && value.choice !== 'custom') {
    throw new Error('Patch resize resolution has an unsupported choice.');
  }
  if (!isRecord(value.value)) throw new Error('Patch resize resolution requires a complete tuple.');
  assertExactFields(value.value, RESIZE_EDIT_SETTING_KEYS, 'Patch resize resolution value');
  if (!isResizeEditSettings(value.value)) throw new Error('Patch resize resolution is invalid.');
  const copied = copyResizeEditSettings(value.value);
  if (value.choice === 'current' && !resizeEditSettingsEqual(copied, conflict.current)) {
    throw new Error('Current patch resize resolution must select the complete current tuple.');
  }
  if (value.choice === 'target' && !resizeEditSettingsEqual(copied, conflict.target)) {
    throw new Error('Target patch resize resolution must select the complete target tuple.');
  }
  return { choice: value.choice, value: copied };
};

const copyLevelsResolution = (
  value: unknown,
  conflict: ImageEditPatchLevelsDifference,
): ImagePatchLevelsResolution => {
  if (!isRecord(value)) throw new Error('Patch levels resolution must be an object.');
  assertExactFields(value, RESOLUTION_FIELDS, 'Patch levels resolution');
  if (value.choice !== 'current' && value.choice !== 'target' && value.choice !== 'custom') {
    throw new Error('Patch levels resolution has an unsupported choice.');
  }
  if (!isRecord(value.value)) throw new Error('Patch levels resolution requires a complete tuple.');
  assertExactFields(value.value, LEVELS_EDIT_SETTING_KEYS, 'Patch levels resolution value');
  if (!isLevelsEditSettings(value.value)) throw new Error('Patch levels resolution is invalid.');
  const copied = copyLevelsEditSettings(value.value);
  if (value.choice === 'current' && !levelsEditSettingsEqual(copied, conflict.current)) {
    throw new Error('Current patch levels resolution must select the complete current tuple.');
  }
  if (value.choice === 'target' && !levelsEditSettingsEqual(copied, conflict.target)) {
    throw new Error('Target patch levels resolution must select the complete target tuple.');
  }
  return { choice: value.choice, value: copied };
};

const copyChannelGainsResolution = (
  value: unknown,
  conflict: ImageEditPatchChannelGainsDifference,
): ImagePatchChannelGainsResolution => {
  if (!isRecord(value)) throw new Error('Patch channel-gains resolution must be an object.');
  assertExactFields(value, RESOLUTION_FIELDS, 'Patch channel-gains resolution');
  if (value.choice !== 'current' && value.choice !== 'target' && value.choice !== 'custom') {
    throw new Error('Patch channel-gains resolution has an unsupported choice.');
  }
  if (!isRecord(value.value)) {
    throw new Error('Patch channel-gains resolution requires a complete tuple.');
  }
  assertExactFields(
    value.value,
    CHANNEL_GAIN_EDIT_SETTING_KEYS,
    'Patch channel-gains resolution value',
  );
  if (!isChannelGainsEditSettings(value.value)) {
    throw new Error('Patch channel-gains resolution is invalid.');
  }
  const copied = copyChannelGainsEditSettings(value.value);
  if (value.choice === 'current' && !channelGainsEditSettingsEqual(copied, conflict.current)) {
    throw new Error(
      'Current patch channel-gains resolution must select the complete current tuple.',
    );
  }
  if (value.choice === 'target' && !channelGainsEditSettingsEqual(copied, conflict.target)) {
    throw new Error('Target patch channel-gains resolution must select the complete target tuple.');
  }
  return { choice: value.choice, value: copied };
};

export const restorePendingImagePatchReview = async (
  repositoryValue: VerifiedImageRepositoryState,
  currentEditsValue: EditSettings,
  value: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<RestoredPendingImagePatchReview> => {
  const repository = await verifyVerifiedImageRepositoryState(repositoryValue, dependencies);
  if (!isRecord(value)) throw new Error('Pending patch review must be an object.');
  assertExactFields(value, PENDING_PATCH_FIELDS, 'Pending patch review');
  const patch = await verifyImageVcEditPatch(value.patch, dependencies);
  requireRepositoryPatchCompatibility(repository, patch);
  if (typeof value.expectedCurrentBranch !== 'string') {
    throw new Error('Pending patch review expected branch must be a string.');
  }
  const expectedCurrentRevisionId = parseRevisionId(value.expectedCurrentRevisionId);
  const capturedWorkingEdits = copyExactEdits(
    value.capturedWorkingEdits,
    'Pending patch captured working edit settings',
  );
  const currentEdits = copyExactEdits(currentEditsValue, 'Current patch-review edit settings');
  if (repository.currentBranch !== value.expectedCurrentBranch) {
    throw new Error('Pending patch review is stale because the current branch changed.');
  }
  if (currentRevisionId(repository) !== expectedCurrentRevisionId) {
    throw new Error('Pending patch review is stale because the current revision changed.');
  }
  if (!editsEqual(currentEdits, capturedWorkingEdits)) {
    throw new Error('Pending patch review is stale because the working edits changed.');
  }
  const preview = previewImageVcEditPatch(patch, capturedWorkingEdits);
  if (!isRecord(value.scalarResolutions)) {
    throw new Error('Pending patch scalar resolutions must be a record object.');
  }
  const conflicts = new Map(preview.scalarConflicts.map((conflict) => [conflict.key, conflict]));
  const scalarResolutions: PendingImagePatchReview['scalarResolutions'] = {};
  for (const [rawKey, rawResolution] of Object.entries(value.scalarResolutions)) {
    if (!SCALAR_EDIT_SETTING_KEYS.includes(rawKey as ScalarEditSettingKey)) {
      throw new Error(`Pending patch resolution key is unsupported: ${rawKey}.`);
    }
    const key = rawKey as ScalarEditSettingKey;
    const conflict = conflicts.get(key);
    if (!conflict)
      throw new Error(`Patch resolution for ${key} does not correspond to a conflict.`);
    scalarResolutions[key] = copyScalarResolution(rawResolution, key, conflict);
  }
  if (value.cropResolution !== null && preview.cropConflict === null) {
    throw new Error('Patch crop resolution does not correspond to a conflict.');
  }
  if (value.resizeResolution !== null && preview.resizeConflict === null) {
    throw new Error('Patch resize resolution does not correspond to a conflict.');
  }
  if (value.levelsResolution !== null && preview.levelsConflict === null) {
    throw new Error('Patch levels resolution does not correspond to a conflict.');
  }
  if (value.channelGainsResolution !== null && preview.channelGainsConflict === null) {
    throw new Error('Patch channel-gains resolution does not correspond to a conflict.');
  }
  const cropResolution =
    value.cropResolution === null
      ? null
      : copyCropResolution(value.cropResolution, preview.cropConflict!);
  const resizeResolution =
    value.resizeResolution === null
      ? null
      : copyResizeResolution(value.resizeResolution, preview.resizeConflict!);
  const levelsResolution =
    value.levelsResolution === null
      ? null
      : copyLevelsResolution(value.levelsResolution, preview.levelsConflict!);
  const channelGainsResolution =
    value.channelGainsResolution === null
      ? null
      : copyChannelGainsResolution(value.channelGainsResolution, preview.channelGainsConflict!);
  const resolvedWorkingEdits = copyEdits(preview.mergedEdits);
  for (const [key, resolution] of Object.entries(scalarResolutions)) {
    assignScalar(resolvedWorkingEdits, key as ScalarEditSettingKey, resolution!.value);
  }
  if (cropResolution) assignCrop(resolvedWorkingEdits, cropResolution.value);
  if (resizeResolution) assignResize(resolvedWorkingEdits, resizeResolution.value);
  if (levelsResolution) assignLevels(resolvedWorkingEdits, levelsResolution.value);
  if (channelGainsResolution) {
    assignChannelGains(resolvedWorkingEdits, channelGainsResolution.value);
  }
  const unresolvedScalarConflicts = preview.scalarConflicts
    .filter((conflict) => !hasOwn(scalarResolutions, conflict.key))
    .map((conflict) => ({ ...conflict }));
  const unresolvedCropConflict = cropResolution ? null : preview.cropConflict;
  const unresolvedResizeConflict = resizeResolution ? null : preview.resizeConflict;
  const unresolvedLevelsConflict = levelsResolution ? null : preview.levelsConflict;
  const unresolvedChannelGainsConflict = channelGainsResolution
    ? null
    : preview.channelGainsConflict;
  const unresolvedCount =
    unresolvedScalarConflicts.length +
    Number(unresolvedCropConflict !== null) +
    Number(unresolvedResizeConflict !== null) +
    Number(unresolvedLevelsConflict !== null) +
    Number(unresolvedChannelGainsConflict !== null);
  const pendingPatch: PendingImagePatchReview = {
    patch,
    expectedCurrentBranch: value.expectedCurrentBranch,
    expectedCurrentRevisionId,
    capturedWorkingEdits,
    scalarResolutions,
    cropResolution,
    resizeResolution,
    levelsResolution,
    channelGainsResolution,
  };
  return {
    pendingPatch,
    preview,
    resolvedWorkingEdits,
    unresolvedScalarConflicts,
    unresolvedCropConflict,
    unresolvedResizeConflict,
    unresolvedLevelsConflict,
    unresolvedChannelGainsConflict,
    unresolvedCount,
  };
};

export const applyPendingImagePatchReview = async (
  repository: VerifiedImageRepositoryState,
  currentEdits: EditSettings,
  pendingPatch: PendingImagePatchReview,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<EditSettings> => {
  const restored = await restorePendingImagePatchReview(
    repository,
    currentEdits,
    pendingPatch,
    dependencies,
  );
  if (restored.unresolvedCount > 0) {
    throw new Error(
      `Pending patch review has ${restored.unresolvedCount.toString()} unresolved conflict(s).`,
    );
  }
  return copyEdits(restored.resolvedWorkingEdits);
};

const revisionPatchPayload = (
  repository: VerifiedImageRepositoryState,
  revisionId: RevisionId,
  baseEdits: EditSettings,
  targetEdits: EditSettings,
): ImageVcEditPatchPayload => {
  const revision = repository.revisions[revisionId]!;
  return {
    format: IMAGEVC_EDIT_PATCH_FORMAT,
    version: IMAGEVC_EDIT_PATCH_VERSION,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
    sourceHash: repository.sourceHash,
    repositoryVersion: repository.repositoryVersion,
    revisionIdentityVersion: repository.identityVersion,
    editSchemaVersion: repository.editSchemaVersion,
    rendererSemanticsVersion: repository.rendererSemanticsVersion,
    baseEdits: copyEdits(baseEdits),
    targetEdits: copyEdits(targetEdits),
    origin: {
      kind: 'revision',
      revisionId: revision.id,
      parentRevisionId: revision.parentId,
      snapshotId: revision.snapshotId,
      message: revision.message,
      createdAt: revision.createdAt,
      invertedFromPatchId: null,
    },
  };
};

const verifiedRevisionPatchParts = async (
  repositoryValue: VerifiedImageRepositoryState,
  revisionIdValue: unknown,
  dependencies: VerifiedRepositoryDependencies,
) => {
  const repository = await verifyVerifiedImageRepositoryState(repositoryValue, dependencies);
  const revisionId = parseRevisionId(revisionIdValue);
  const revision = repository.revisions[revisionId];
  if (!revision) throw new Error(`Verified revision does not exist: ${revisionId}.`);
  if (revision.parentId === null) {
    throw new Error('Root revisions have no primary-parent patch baseline.');
  }
  const parent = repository.revisions[revision.parentId];
  if (!parent)
    throw new Error(`Verified revision primary parent is missing: ${revision.parentId}.`);
  const base = repository.snapshots[parent.snapshotId];
  const target = repository.snapshots[revision.snapshotId];
  if (!base || !target) throw new Error('Verified revision patch snapshots are missing.');
  return { repository, revisionId, base: base.edits, target: target.edits };
};

export const createRevisionCherryPickPatch = async (
  repositoryValue: VerifiedImageRepositoryState,
  revisionIdValue: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ImageVcEditPatch> => {
  const parts = await verifiedRevisionPatchParts(repositoryValue, revisionIdValue, dependencies);
  return createImageVcEditPatch(
    revisionPatchPayload(parts.repository, parts.revisionId, parts.base, parts.target),
    dependencies,
  );
};

export const createRevisionRevertPatch = async (
  repositoryValue: VerifiedImageRepositoryState,
  revisionIdValue: unknown,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ImageVcEditPatch> => {
  const cherryPickPatch = await createRevisionCherryPickPatch(
    repositoryValue,
    revisionIdValue,
    dependencies,
  );
  return invertImageVcEditPatch(cherryPickPatch, dependencies);
};

export const invertImageVcEditPatch = async (
  value: ImageVcEditPatch,
  dependencies: CreateImageVcEditPatchDependencies = {},
): Promise<ImageVcEditPatch> => {
  const patch = await verifyImageVcEditPatch(value, dependencies);
  return createImageVcEditPatch(
    {
      format: patch.format,
      version: patch.version,
      identityVersion: patch.identityVersion,
      sourceHash: patch.sourceHash,
      repositoryVersion: patch.repositoryVersion,
      revisionIdentityVersion: patch.revisionIdentityVersion,
      editSchemaVersion: patch.editSchemaVersion,
      rendererSemanticsVersion: patch.rendererSemanticsVersion,
      baseEdits: patch.targetEdits,
      targetEdits: patch.baseEdits,
      origin: {
        ...patch.origin,
        kind: 'inverted',
        invertedFromPatchId: patch.patchId,
      },
    },
    dependencies,
  );
};

export const suggestedCherryPickMessage = (patch: ImageVcEditPatch): string =>
  `Cherry-pick ${patch.origin.message ?? patch.patchId}`;

export const suggestedRevertMessage = (patch: ImageVcEditPatch): string =>
  `Revert ${patch.origin.message ?? patch.patchId}`;
