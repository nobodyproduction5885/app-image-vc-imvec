import { canonical, type CanonicalObject } from '@imagevc/shared';

import {
  EDIT_SETTING_KEYS,
  editsEqual,
  isEditSettings,
  type EditSettings,
} from './imageVersioning.js';
import {
  IMAGEVC_EDIT_PATCH_FORMAT,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
  IMAGEVC_EDIT_PATCH_VERSION,
  createImageVcEditPatch,
  type CreateImageVcEditPatchDependencies,
  type ImageVcEditPatch,
} from './editPatch.js';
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
  parseVerifiedBranchName,
  verifyVerifiedImageRepositoryState,
  type VerifiedImageRepositoryState,
  type VerifiedRepositoryDependencies,
} from './verifiedImageVersioning.js';

export const VERIFIED_IMAGE_STASH_IDENTITY_VERSION = 1 as const;
export const MAX_VERIFIED_IMAGE_STASH_NAME_CODE_POINTS = 120;
export const MAX_VERIFIED_IMAGE_STASHES = 128;

declare const verifiedImageStashIdBrand: unique symbol;
export type VerifiedImageStashId = `imagevc-stash-v1-sha256:${string}` & {
  readonly [verifiedImageStashIdBrand]: true;
};

export interface VerifiedImageStash {
  stashId: VerifiedImageStashId;
  name: string;
  createdAt: string;
  sourceHash: Hash;
  baseBranch: string;
  baseRevisionId: RevisionId;
  baseSnapshotId: SnapshotId;
  baseEdits: EditSettings;
  targetEdits: EditSettings;
}

export interface CreateVerifiedImageStashDependencies extends VerifiedRepositoryDependencies {
  now?: number;
}

const STASH_ID_PATTERN = /^imagevc-stash-v1-sha256:[0-9a-f]{64}$/;
const CANONICAL_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const STASH_FIELDS = [
  'stashId',
  'name',
  'createdAt',
  'sourceHash',
  'baseBranch',
  'baseRevisionId',
  'baseSnapshotId',
  'baseEdits',
  'targetEdits',
] as const;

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
  if (missing.length || unexpected.length) {
    throw new Error(
      `${label} fields are invalid (missing: ${missing.join(', ') || 'none'}; ` +
        `unexpected: ${unexpected.join(', ') || 'none'}).`,
    );
  }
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

export const canonicalVerifiedImageStashName = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Stash name must be a string.');
  const normalized = value.trim().normalize('NFC');
  if (normalized.length === 0) throw new Error('Stash name must not be empty or whitespace-only.');
  if (normalized !== value)
    throw new Error('Stash name must already be trimmed and NFC-normalized.');
  if (Array.from(value).length > MAX_VERIFIED_IMAGE_STASH_NAME_CODE_POINTS) {
    throw new Error(
      `Stash name exceeds the ${MAX_VERIFIED_IMAGE_STASH_NAME_CODE_POINTS.toString()}-code-point limit.`,
    );
  }
  return value;
};

const canonicalTimestamp = (value: unknown): string => {
  if (typeof value !== 'string' || !CANONICAL_TIMESTAMP_PATTERN.test(value)) {
    throw new Error('Stash timestamp must use canonical UTC format YYYY-MM-DDTHH:mm:ss.sssZ.');
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error('Stash timestamp must be a valid canonical UTC timestamp.');
  }
  return value;
};

const timestampFromNow = (now: number): string => {
  if (!Number.isFinite(now)) throw new Error('Stash creation time must be finite.');
  return new Date(now).toISOString();
};

export const isVerifiedImageStashId = (value: unknown): value is VerifiedImageStashId =>
  typeof value === 'string' && STASH_ID_PATTERN.test(value);

export const parseVerifiedImageStashId = (value: unknown): VerifiedImageStashId => {
  if (!isVerifiedImageStashId(value)) {
    throw new Error(
      'Expected a stash ID in the form imagevc-stash-v1-sha256:<64 lowercase hex characters>.',
    );
  }
  return value;
};

const stashIdentityObject = (
  stash: Omit<VerifiedImageStash, 'stashId' | 'name'>,
): CanonicalObject => ({
  identityVersion: VERIFIED_IMAGE_STASH_IDENTITY_VERSION,
  sourceHash: stash.sourceHash,
  baseBranch: stash.baseBranch,
  baseRevisionId: stash.baseRevisionId,
  baseSnapshotId: stash.baseSnapshotId,
  baseEdits: stash.baseEdits as unknown as CanonicalObject,
  targetEdits: stash.targetEdits as unknown as CanonicalObject,
  createdAt: stash.createdAt,
});

const digestBytes = async (bytes: Uint8Array, digest: Sha256Digest): Promise<Uint8Array> => {
  let result: Uint8Array;
  try {
    result = await digest(Uint8Array.from(bytes));
  } catch (cause) {
    const detail = cause instanceof Error ? ` ${cause.message}` : '';
    throw new Error(`Failed to compute stash SHA-256 digest.${detail}`, { cause });
  }
  if (!(result instanceof Uint8Array) || result.byteLength !== 32) {
    throw new Error('The stash SHA-256 digest implementation must return 32 bytes.');
  }
  return result;
};

const lowercaseHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export const computeVerifiedImageStashId = async (
  value: Omit<VerifiedImageStash, 'stashId' | 'name'>,
  digest: Sha256Digest = webCryptoSha256,
): Promise<VerifiedImageStashId> => {
  const bytes = new TextEncoder().encode(canonical(stashIdentityObject(value)));
  return parseVerifiedImageStashId(
    `imagevc-stash-v1-sha256:${lowercaseHex(await digestBytes(bytes, digest))}`,
  );
};

const copyStashFields = (value: unknown): VerifiedImageStash => {
  if (!isRecord(value)) throw new Error('Verified image stash must be an object.');
  assertExactFields(value, STASH_FIELDS, 'Verified image stash');
  return {
    stashId: parseVerifiedImageStashId(value.stashId),
    name: canonicalVerifiedImageStashName(value.name),
    createdAt: canonicalTimestamp(value.createdAt),
    sourceHash: parseHash(value.sourceHash),
    baseBranch: parseVerifiedBranchName(value.baseBranch),
    baseRevisionId: parseRevisionId(value.baseRevisionId),
    baseSnapshotId: parseSnapshotId(value.baseSnapshotId),
    baseEdits: copyExactEdits(value.baseEdits, 'Stash base edit settings'),
    targetEdits: copyExactEdits(value.targetEdits, 'Stash target edit settings'),
  };
};

const copyStash = (stash: VerifiedImageStash): VerifiedImageStash => ({
  ...stash,
  baseEdits: copyEdits(stash.baseEdits),
  targetEdits: copyEdits(stash.targetEdits),
});

/** Persisted input still requires asynchronous identity verification. */
export const snapshotVerifiedImageStash = (value: unknown): VerifiedImageStash =>
  copyStash(copyStashFields(value));

export const verifyVerifiedImageStash = async (
  value: unknown,
  repositoryValue?: VerifiedImageRepositoryState,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageStash> => {
  const stash = copyStashFields(value);
  const computed = await computeVerifiedImageStashId(stash, dependencies.digest);
  if (computed !== stash.stashId) {
    throw new Error(
      `Verified stash identity mismatch: expected ${stash.stashId}, recomputed ${computed}.`,
    );
  }
  if (repositoryValue) {
    const repository = await verifyVerifiedImageRepositoryState(repositoryValue, dependencies);
    if (repository.sourceHash !== stash.sourceHash) {
      throw new Error('Verified stash source hash does not match the project repository.');
    }
    const revision = repository.revisions[stash.baseRevisionId];
    if (!revision)
      throw new Error(`Verified stash base revision is missing: ${stash.baseRevisionId}.`);
    if (revision.snapshotId !== stash.baseSnapshotId) {
      throw new Error('Verified stash base revision does not reference its base snapshot.');
    }
    const snapshot = repository.snapshots[stash.baseSnapshotId];
    if (!snapshot)
      throw new Error(`Verified stash base snapshot is missing: ${stash.baseSnapshotId}.`);
    if (!editsEqual(snapshot.edits, stash.baseEdits)) {
      throw new Error('Verified stash base edits do not match its repository snapshot.');
    }
  }
  return copyStash(stash);
};

export const createVerifiedImageStash = async (
  repositoryValue: VerifiedImageRepositoryState,
  workingEditsValue: EditSettings,
  nameValue: unknown,
  dependencies: CreateVerifiedImageStashDependencies = {},
): Promise<VerifiedImageStash> => {
  const repository = await verifyVerifiedImageRepositoryState(repositoryValue, dependencies);
  const workingEdits = copyExactEdits(workingEditsValue, 'Stash target edit settings');
  const baseRevisionId = repository.branches[repository.currentBranch];
  if (!baseRevisionId) throw new Error('Verified repository current branch has no head revision.');
  const revision = repository.revisions[baseRevisionId];
  const snapshot = revision && repository.snapshots[revision.snapshotId];
  if (!revision || !snapshot) throw new Error('Verified repository HEAD snapshot is missing.');
  if (editsEqual(snapshot.edits, workingEdits)) {
    throw new Error('Stash creation requires dirty working edits.');
  }
  const identity = {
    createdAt: timestampFromNow(dependencies.now ?? Date.now()),
    sourceHash: repository.sourceHash,
    baseBranch: repository.currentBranch,
    baseRevisionId,
    baseSnapshotId: snapshot.id,
    baseEdits: copyEdits(snapshot.edits),
    targetEdits: workingEdits,
  };
  return {
    stashId: await computeVerifiedImageStashId(identity, dependencies.digest),
    name: canonicalVerifiedImageStashName(nameValue),
    ...identity,
  };
};

export const validateVerifiedImageStashCollection = async (
  value: unknown,
  repository: VerifiedImageRepositoryState,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<VerifiedImageStash[]> => {
  if (!Array.isArray(value)) throw new Error('Verified project stashes must be an array.');
  if (value.length > MAX_VERIFIED_IMAGE_STASHES) {
    throw new Error(
      `Verified project exceeds the ${MAX_VERIFIED_IMAGE_STASHES.toString()}-stash limit.`,
    );
  }
  const result: VerifiedImageStash[] = [];
  const identifiers = new Set<VerifiedImageStashId>();
  for (const entry of value) {
    const stash = await verifyVerifiedImageStash(entry, repository, dependencies);
    if (identifiers.has(stash.stashId)) {
      throw new Error(`Duplicate verified stash ID: ${stash.stashId}.`);
    }
    identifiers.add(stash.stashId);
    result.push(stash);
  }
  return result;
};

export const appendVerifiedImageStash = (
  stashes: readonly VerifiedImageStash[],
  stash: VerifiedImageStash,
): VerifiedImageStash[] => {
  if (stashes.length >= MAX_VERIFIED_IMAGE_STASHES) {
    throw new Error(
      `Verified projects support at most ${MAX_VERIFIED_IMAGE_STASHES.toString()} stashes.`,
    );
  }
  if (stashes.some((entry) => entry.stashId === stash.stashId)) {
    throw new Error(`Duplicate verified stash ID: ${stash.stashId}.`);
  }
  return [...stashes.map(copyStash), copyStash(stash)];
};

export const renameVerifiedImageStash = (
  stashes: readonly VerifiedImageStash[],
  stashIdValue: unknown,
  nameValue: unknown,
): VerifiedImageStash[] => {
  const stashId = parseVerifiedImageStashId(stashIdValue);
  const name = canonicalVerifiedImageStashName(nameValue);
  let found = false;
  const result = stashes.map((stash) => {
    if (stash.stashId !== stashId) return copyStash(stash);
    found = true;
    return { ...copyStash(stash), name };
  });
  if (!found) throw new Error(`Verified stash does not exist: ${stashId}.`);
  return result;
};

export const dropVerifiedImageStash = (
  stashes: readonly VerifiedImageStash[],
  stashIdValue: unknown,
): VerifiedImageStash[] => {
  const stashId = parseVerifiedImageStashId(stashIdValue);
  if (!stashes.some((stash) => stash.stashId === stashId)) {
    throw new Error(`Verified stash does not exist: ${stashId}.`);
  }
  return stashes.filter((stash) => stash.stashId !== stashId).map(copyStash);
};

export const findVerifiedImageStash = (
  stashes: readonly VerifiedImageStash[],
  stashIdValue: unknown,
): VerifiedImageStash => {
  const stashId = parseVerifiedImageStashId(stashIdValue);
  const stash = stashes.find((entry) => entry.stashId === stashId);
  if (!stash) throw new Error(`Verified stash does not exist: ${stashId}.`);
  return copyStash(stash);
};

export const orderVerifiedImageStashesNewestFirst = (
  stashes: readonly VerifiedImageStash[],
): VerifiedImageStash[] =>
  stashes
    .map(copyStash)
    .sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) || left.stashId.localeCompare(right.stashId),
    );

export const verifiedImageStashToPatch = async (
  value: VerifiedImageStash,
  dependencies: CreateImageVcEditPatchDependencies = {},
): Promise<ImageVcEditPatch> => {
  const stash = await verifyVerifiedImageStash(value, undefined, dependencies);
  return createImageVcEditPatch(
    {
      format: IMAGEVC_EDIT_PATCH_FORMAT,
      version: IMAGEVC_EDIT_PATCH_VERSION,
      identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
      sourceHash: stash.sourceHash,
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      revisionIdentityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      baseEdits: stash.baseEdits,
      targetEdits: stash.targetEdits,
      origin: {
        kind: 'stash',
        revisionId: stash.baseRevisionId,
        parentRevisionId: null,
        snapshotId: stash.baseSnapshotId,
        message: stash.name,
        createdAt: stash.createdAt,
        invertedFromPatchId: null,
      },
    },
    dependencies,
  );
};
