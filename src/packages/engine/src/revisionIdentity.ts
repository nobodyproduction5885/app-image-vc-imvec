import { canonical, type CanonicalObject } from '@imagevc/shared';

import { isEditSettings, type EditSettings } from './imageVersioning.js';
import { IMAGE_EDIT_SEMANTICS_VERSION } from './rgbaEdits.js';
import { parseHash, type Hash } from './types.js';

export const REVISION_IDENTITY_VERSION = 1 as const;
export const EDIT_SCHEMA_VERSION = 5 as const;
export const VERIFIED_PROJECT_SCHEMA_VERSION = 7 as const;

declare const snapshotIdBrand: unique symbol;
declare const revisionIdBrand: unique symbol;

export type SnapshotId = `imagevc-snapshot-v1-sha256:${string}` & {
  readonly [snapshotIdBrand]: true;
};

export type RevisionId = `imagevc-revision-v1-sha256:${string}` & {
  readonly [revisionIdBrand]: true;
};

export interface SnapshotIdentityInput {
  identityVersion: number;
  sourceHash: string;
  editSchemaVersion: number;
  rendererSemanticsVersion: string;
  edits: EditSettings;
}

export interface SnapshotIdentityContent {
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  sourceHash: Hash;
  editSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  edits: EditSettings;
}

export interface RevisionIdentityInput {
  identityVersion: number;
  snapshotId: string;
  parentId: string | null;
  mergeParentId: string | null;
  message: string;
  createdAt: string;
}

export interface RevisionIdentityContent {
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  snapshotId: SnapshotId;
  parentId: RevisionId | null;
  mergeParentId: RevisionId | null;
  message: string;
  createdAt: string;
}

export type Sha256Digest = (bytes: Uint8Array) => Promise<Uint8Array>;

const SNAPSHOT_ID_PATTERN = /^imagevc-snapshot-v1-sha256:[0-9a-f]{64}$/;
const REVISION_ID_PATTERN = /^imagevc-revision-v1-sha256:[0-9a-f]{64}$/;
const CANONICAL_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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

const snapshotCanonicalObject = (content: SnapshotIdentityContent): CanonicalObject => ({
  identityVersion: content.identityVersion,
  sourceHash: content.sourceHash,
  editSchemaVersion: content.editSchemaVersion,
  rendererSemanticsVersion: content.rendererSemanticsVersion,
  edits: {
    brightness: content.edits.brightness,
    blueGain: content.edits.blueGain,
    channelGainsEnabled: content.edits.channelGainsEnabled,
    contrast: content.edits.contrast,
    cropEnabled: content.edits.cropEnabled,
    cropHeight: content.edits.cropHeight,
    cropWidth: content.edits.cropWidth,
    cropX: content.edits.cropX,
    cropY: content.edits.cropY,
    flipHorizontal: content.edits.flipHorizontal,
    flipVertical: content.edits.flipVertical,
    grayscale: content.edits.grayscale,
    greenGain: content.edits.greenGain,
    hue: content.edits.hue,
    inputBlack: content.edits.inputBlack,
    inputWhite: content.edits.inputWhite,
    invert: content.edits.invert,
    levelsEnabled: content.edits.levelsEnabled,
    outputBlack: content.edits.outputBlack,
    outputWhite: content.edits.outputWhite,
    redGain: content.edits.redGain,
    rotationQuarterTurns: content.edits.rotationQuarterTurns,
    resizeEnabled: content.edits.resizeEnabled,
    resizeHeight: content.edits.resizeHeight,
    resizeWidth: content.edits.resizeWidth,
    saturation: content.edits.saturation,
    sepia: content.edits.sepia,
  },
});

const revisionCanonicalObject = (content: RevisionIdentityContent): CanonicalObject => ({
  identityVersion: content.identityVersion,
  snapshotId: content.snapshotId,
  parentId: content.parentId,
  mergeParentId: content.mergeParentId,
  message: content.message,
  createdAt: content.createdAt,
});

const assertExactVersion = (actual: number, expected: number, label: string): void => {
  if (actual !== expected) {
    throw new Error(`${label} must be ${expected}; received ${String(actual)}.`);
  }
};

const assertCanonicalMessage = (message: string): string => {
  if (typeof message !== 'string') {
    throw new Error('Revision message must be a string.');
  }

  const normalized = message.trim().normalize('NFC');
  if (normalized.length === 0) {
    throw new Error('Revision message must not be empty or whitespace-only.');
  }
  if (message !== normalized) {
    throw new Error('Revision message must already be trimmed and NFC-normalized.');
  }
  return message;
};

const assertCanonicalTimestamp = (createdAt: string): string => {
  if (typeof createdAt !== 'string' || !CANONICAL_TIMESTAMP_PATTERN.test(createdAt)) {
    throw new Error('Revision timestamp must use canonical UTC format YYYY-MM-DDTHH:mm:ss.sssZ.');
  }

  const parsed = new Date(createdAt);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== createdAt) {
    throw new Error(
      'Revision timestamp must be a valid canonical UTC timestamp produced by Date.toISOString().',
    );
  }
  return createdAt;
};

export const isSnapshotId = (value: unknown): value is SnapshotId =>
  typeof value === 'string' && SNAPSHOT_ID_PATTERN.test(value);

export const parseSnapshotId = (value: unknown): SnapshotId => {
  if (!isSnapshotId(value)) {
    throw new Error(
      'Expected a snapshot ID in the form imagevc-snapshot-v1-sha256:<64 lowercase hex characters>.',
    );
  }
  return value;
};

export const isRevisionId = (value: unknown): value is RevisionId =>
  typeof value === 'string' && REVISION_ID_PATTERN.test(value);

export const parseRevisionId = (value: unknown): RevisionId => {
  if (!isRevisionId(value)) {
    throw new Error(
      'Expected a revision ID in the form imagevc-revision-v1-sha256:<64 lowercase hex characters>.',
    );
  }
  return value;
};

export const buildSnapshotIdentityContent = (
  input: SnapshotIdentityInput,
): SnapshotIdentityContent => {
  assertExactVersion(input.identityVersion, REVISION_IDENTITY_VERSION, 'Snapshot identity version');
  assertExactVersion(input.editSchemaVersion, EDIT_SCHEMA_VERSION, 'Edit schema version');
  if (input.rendererSemanticsVersion !== IMAGE_EDIT_SEMANTICS_VERSION) {
    throw new Error(
      `Renderer semantics version must be ${IMAGE_EDIT_SEMANTICS_VERSION}; received ${String(
        input.rendererSemanticsVersion,
      )}.`,
    );
  }
  if (!isEditSettings(input.edits)) {
    throw new Error('Snapshot edit settings are outside the supported ranges.');
  }

  return {
    identityVersion: REVISION_IDENTITY_VERSION,
    sourceHash: parseHash(input.sourceHash),
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    edits: copyEdits(input.edits),
  };
};

export const buildRevisionIdentityContent = (
  input: RevisionIdentityInput,
): RevisionIdentityContent => {
  assertExactVersion(input.identityVersion, REVISION_IDENTITY_VERSION, 'Revision identity version');
  const parentId = input.parentId === null ? null : parseRevisionId(input.parentId);
  const mergeParentId = input.mergeParentId === null ? null : parseRevisionId(input.mergeParentId);
  if (parentId === null && mergeParentId !== null) {
    throw new Error('A merge parent requires an ordered primary parent.');
  }

  return {
    identityVersion: REVISION_IDENTITY_VERSION,
    snapshotId: parseSnapshotId(input.snapshotId),
    parentId,
    mergeParentId,
    message: assertCanonicalMessage(input.message),
    createdAt: assertCanonicalTimestamp(input.createdAt),
  };
};

export const canonicalSnapshotIdentity = (input: SnapshotIdentityInput): string =>
  canonical(snapshotCanonicalObject(buildSnapshotIdentityContent(input)));

export const canonicalRevisionIdentity = (input: RevisionIdentityInput): string =>
  canonical(revisionCanonicalObject(buildRevisionIdentityContent(input)));

const textEncoder = new TextEncoder();

export const snapshotIdentityBytes = (input: SnapshotIdentityInput): Uint8Array =>
  textEncoder.encode(canonicalSnapshotIdentity(input));

export const revisionIdentityBytes = (input: RevisionIdentityInput): Uint8Array =>
  textEncoder.encode(canonicalRevisionIdentity(input));

interface BrowserSafeSubtleCrypto {
  digest(algorithm: string, data: ArrayBuffer): Promise<ArrayBuffer>;
}

interface BrowserSafeCrypto {
  subtle?: BrowserSafeSubtleCrypto;
}

const requireDigestLength = (bytes: Uint8Array, context: string): Uint8Array => {
  if (bytes.byteLength !== 32) {
    throw new Error(
      `${context} must return exactly 32 bytes; received ${bytes.byteLength.toString()}.`,
    );
  }
  return bytes;
};

export const webCryptoSha256: Sha256Digest = async (bytes) => {
  const cryptoApi = (globalThis as typeof globalThis & { crypto?: BrowserSafeCrypto }).crypto;
  if (!cryptoApi?.subtle) {
    throw new Error('Web Crypto SHA-256 is unavailable in this runtime.');
  }

  const input = Uint8Array.from(bytes);
  const digest = new Uint8Array(await cryptoApi.subtle.digest('SHA-256', input.buffer));
  return requireDigestLength(digest, 'Web Crypto SHA-256');
};

const bytesToLowercaseHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

const digestIdentity = async (
  label: 'snapshot' | 'revision',
  bytes: Uint8Array,
  digest: Sha256Digest,
): Promise<string> => {
  let result: Uint8Array;
  try {
    result = await digest(Uint8Array.from(bytes));
  } catch (cause) {
    const detail = cause instanceof Error ? ` ${cause.message}` : '';
    throw new Error(`Failed to compute ${label} SHA-256 digest.${detail}`, { cause });
  }

  if (!(result instanceof Uint8Array)) {
    throw new Error(`The ${label} SHA-256 digest must return a Uint8Array.`);
  }
  return bytesToLowercaseHex(
    requireDigestLength(result, `The ${label} SHA-256 digest implementation`),
  );
};

export const computeSnapshotId = async (
  content: SnapshotIdentityInput,
  digest: Sha256Digest = webCryptoSha256,
): Promise<SnapshotId> => {
  const hexadecimal = await digestIdentity('snapshot', snapshotIdentityBytes(content), digest);
  return parseSnapshotId(`imagevc-snapshot-v1-sha256:${hexadecimal}`);
};

export const computeRevisionId = async (
  content: RevisionIdentityInput,
  digest: Sha256Digest = webCryptoSha256,
): Promise<RevisionId> => {
  const hexadecimal = await digestIdentity('revision', revisionIdentityBytes(content), digest);
  return parseRevisionId(`imagevc-revision-v1-sha256:${hexadecimal}`);
};

export const verifySnapshotId = async (
  expected: unknown,
  content: SnapshotIdentityInput,
  digest: Sha256Digest = webCryptoSha256,
): Promise<SnapshotId> => {
  const parsed = parseSnapshotId(expected);
  const computed = await computeSnapshotId(content, digest);
  if (parsed !== computed) {
    throw new Error(`Snapshot identity mismatch: expected ${parsed}, recomputed ${computed}.`);
  }
  return parsed;
};

export const verifyRevisionId = async (
  expected: unknown,
  content: RevisionIdentityInput,
  digest: Sha256Digest = webCryptoSha256,
): Promise<RevisionId> => {
  const parsed = parseRevisionId(expected);
  const computed = await computeRevisionId(content, digest);
  if (parsed !== computed) {
    throw new Error(`Revision identity mismatch: expected ${parsed}, recomputed ${computed}.`);
  }
  return parsed;
};

const recordIdentity = <TIdentifier extends string>(
  entries: Map<TIdentifier, string>,
  identifier: TIdentifier,
  canonicalIdentity: string,
  label: string,
): TIdentifier => {
  const existing = entries.get(identifier);
  if (existing === undefined) {
    entries.set(identifier, canonicalIdentity);
    return identifier;
  }
  if (existing !== canonicalIdentity) {
    throw new Error(
      `${label} identity collision/content mismatch for ${identifier}: one identifier maps to different canonical content.`,
    );
  }
  return identifier;
};

export class SnapshotIdentityCollisionGuard {
  readonly #entries = new Map<SnapshotId, string>();

  record(identifier: unknown, canonicalIdentity: string): SnapshotId {
    return recordIdentity(
      this.#entries,
      parseSnapshotId(identifier),
      canonicalIdentity,
      'Snapshot',
    );
  }
}

export class RevisionIdentityCollisionGuard {
  readonly #entries = new Map<RevisionId, string>();

  record(identifier: unknown, canonicalIdentity: string): RevisionId {
    return recordIdentity(
      this.#entries,
      parseRevisionId(identifier),
      canonicalIdentity,
      'Revision',
    );
  }
}
