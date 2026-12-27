import { canonical, type CanonicalObject } from '@imagevc/shared';

import {
  IMAGEVC_EDIT_PATCH_FORMAT,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
  IMAGEVC_EDIT_PATCH_VERSION,
  computeImageVcEditPatchId,
  createImageVcEditPatch,
  parseImageVcEditPatchId,
  type CreateImageVcEditPatchDependencies,
  type ImageVcEditPatch,
  type ImageVcEditPatchId,
  type ImageVcEditPatchOrigin,
  type ImageVcEditPatchOriginKind,
} from './editPatch.js';
import {
  REVISION_IDENTITY_VERSION,
  parseRevisionId,
  parseSnapshotId,
  webCryptoSha256,
  type RevisionId,
  type Sha256Digest,
  type SnapshotId,
} from './revisionIdentity.js';
import { parseHash, type Hash } from './types.js';
import {
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  TONE_EDIT_SCHEMA_VERSION,
  TONE_IMAGE_EDIT_SEMANTICS_VERSION,
  migrateEditSettingsV4ToV5,
  parseEditSettingsV4,
  type EditSettingsV4,
} from './verifiedRepositoryMigrationV4ToV5.js';
import { VERIFIED_REPOSITORY_VERSION } from './verifiedImageVersioning.js';

/** Pinned schema-4 patch framing, intentionally independent of current parsing. */
export const IMAGEVC_EDIT_PATCH_FORMAT_V4 = 'imagevc-edit-patch' as const;
export const IMAGEVC_EDIT_PATCH_VERSION_V4 = 1 as const;
export const IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4 = 1 as const;
export const VERIFIED_REPOSITORY_VERSION_V4 = 1 as const;
export const REVISION_IDENTITY_VERSION_V4 = 1 as const;

export interface ImageVcEditPatchPayloadV4 {
  format: typeof IMAGEVC_EDIT_PATCH_FORMAT_V4;
  version: typeof IMAGEVC_EDIT_PATCH_VERSION_V4;
  identityVersion: typeof IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4;
  sourceHash: Hash;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION_V4;
  revisionIdentityVersion: typeof REVISION_IDENTITY_VERSION_V4;
  editSchemaVersion: typeof RESIZE_EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof RESIZE_IMAGE_EDIT_SEMANTICS_VERSION;
  baseEdits: EditSettingsV4;
  targetEdits: EditSettingsV4;
  origin: ImageVcEditPatchOrigin;
}

export interface ImageVcEditPatchV4 extends ImageVcEditPatchPayloadV4 {
  patchId: ImageVcEditPatchId;
}

export interface ImageVcEditPatchMigrationV4ToV5Dependencies
  extends CreateImageVcEditPatchDependencies {
  /** Optional project migration maps. When present, every referenced identifier must be mapped. */
  revisionIdMap?: Readonly<Record<string, RevisionId>>;
  snapshotIdMap?: Readonly<Record<string, SnapshotId>>;
  /**
   * Explicit origin handling for repository-aware callers. Standalone migration preserves
   * historical IDs when no maps are supplied; supplying either map retains strict remapping.
   */
  originProvenancePolicy?: 'preserve' | 'remap-strict';
}

export interface ImageVcEditPatchMigrationV4ToV5Result {
  patch: ImageVcEditPatch;
  oldPatchId: ImageVcEditPatchId;
  newPatchId: ImageVcEditPatchId;
  /** Includes the migrated patch and, for inverted patches, its proven source-patch identity. */
  patchIdMap: Record<string, ImageVcEditPatchId>;
  /** Empty for ordinary patches; old inverted-from ID to recomputed schema-5 ID otherwise. */
  invertedPatchIdMap: Record<string, ImageVcEditPatchId>;
  originProvenanceDisposition: 'preserved' | 'remapped';
}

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
const CANONICAL_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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

const canonicalMessage = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Schema-4 patch origin message must be a string.');
  const normalized = value.trim().normalize('NFC');
  if (normalized.length === 0 || normalized !== value) {
    throw new Error(
      'Schema-4 patch origin message must be non-empty, trimmed, and NFC-normalized.',
    );
  }
  return value;
};

const canonicalTimestamp = (value: unknown): string => {
  if (typeof value !== 'string' || !CANONICAL_TIMESTAMP_PATTERN.test(value)) {
    throw new Error(
      'Schema-4 patch origin timestamp must use canonical UTC format YYYY-MM-DDTHH:mm:ss.sssZ.',
    );
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error('Schema-4 patch origin timestamp must be a valid canonical UTC timestamp.');
  }
  return value;
};

const parseOriginV4 = (value: unknown): ImageVcEditPatchOrigin => {
  if (!isRecord(value)) throw new Error('Schema-4 patch origin must be an object.');
  assertExactFields(value, ORIGIN_FIELDS, 'Schema-4 patch origin');
  if (!['revision', 'stash', 'imported', 'inverted'].includes(String(value.kind))) {
    throw new Error(`Unsupported schema-4 patch origin kind: ${String(value.kind)}.`);
  }
  const kind = value.kind as ImageVcEditPatchOriginKind;
  const revisionId = value.revisionId === null ? null : parseRevisionId(value.revisionId);
  const parentRevisionId =
    value.parentRevisionId === null ? null : parseRevisionId(value.parentRevisionId);
  const snapshotId = value.snapshotId === null ? null : parseSnapshotId(value.snapshotId);
  const message = value.message === null ? null : canonicalMessage(value.message);
  const createdAt = value.createdAt === null ? null : canonicalTimestamp(value.createdAt);
  const invertedFromPatchId =
    value.invertedFromPatchId === null ? null : parseImageVcEditPatchId(value.invertedFromPatchId);

  if ((message === null) !== (createdAt === null)) {
    throw new Error('Schema-4 patch origin message and timestamp must both be present or null.');
  }
  if (parentRevisionId !== null && revisionId === null) {
    throw new Error('Schema-4 patch origin parent revision requires an origin revision.');
  }
  if (revisionId !== null && snapshotId === null) {
    throw new Error('Schema-4 patch origin revision requires an origin snapshot.');
  }
  if (
    (kind === 'revision' || kind === 'stash') &&
    (revisionId === null || snapshotId === null || message === null || createdAt === null)
  ) {
    throw new Error(`${kind === 'revision' ? 'Revision' : 'Stash'} patch origin is incomplete.`);
  }
  if (kind === 'stash' && parentRevisionId !== null) {
    throw new Error('Schema-4 stash patch origins do not carry a parent revision.');
  }
  if (kind === 'inverted' && invertedFromPatchId === null) {
    throw new Error('Schema-4 inverted patch origins require invertedFromPatchId.');
  }
  if (kind !== 'inverted' && invertedFromPatchId !== null) {
    throw new Error('Only schema-4 inverted patch origins may carry invertedFromPatchId.');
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

const copyPayloadV4 = (value: unknown): ImageVcEditPatchPayloadV4 => {
  if (!isRecord(value)) throw new Error('Schema-4 edit patch payload must be an object.');
  assertExactFields(value, PAYLOAD_FIELDS, 'Schema-4 edit patch payload');
  if (
    value.format !== IMAGEVC_EDIT_PATCH_FORMAT_V4 ||
    value.version !== IMAGEVC_EDIT_PATCH_VERSION_V4 ||
    value.identityVersion !== IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4 ||
    value.repositoryVersion !== VERIFIED_REPOSITORY_VERSION_V4 ||
    value.revisionIdentityVersion !== REVISION_IDENTITY_VERSION_V4 ||
    value.editSchemaVersion !== RESIZE_EDIT_SCHEMA_VERSION ||
    value.rendererSemanticsVersion !== RESIZE_IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    throw new Error('Schema-4 edit patch contract versions are unsupported.');
  }
  return {
    format: IMAGEVC_EDIT_PATCH_FORMAT_V4,
    version: IMAGEVC_EDIT_PATCH_VERSION_V4,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4,
    sourceHash: parseHash(value.sourceHash),
    repositoryVersion: VERIFIED_REPOSITORY_VERSION_V4,
    revisionIdentityVersion: REVISION_IDENTITY_VERSION_V4,
    editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits: parseEditSettingsV4(value.baseEdits),
    targetEdits: parseEditSettingsV4(value.targetEdits),
    origin: parseOriginV4(value.origin),
  };
};

const semanticIdentityObjectV4 = (payload: ImageVcEditPatchPayloadV4): CanonicalObject => ({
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

export const canonicalImageVcEditPatchIdentityV4 = (value: unknown): string =>
  canonical(semanticIdentityObjectV4(copyPayloadV4(value)));

const digestCanonical = async (
  value: string,
  digest: Sha256Digest,
): Promise<ImageVcEditPatchId> => {
  let bytes: Uint8Array;
  try {
    bytes = await digest(new TextEncoder().encode(value));
  } catch (cause) {
    const detail = cause instanceof Error ? ` ${cause.message}` : '';
    throw new Error(`Failed to compute schema-4 edit patch SHA-256 digest.${detail}`, { cause });
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
    throw new Error('Schema-4 edit patch SHA-256 digest must return exactly 32 bytes.');
  }
  const hexadecimal = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return parseImageVcEditPatchId(`imagevc-patch-v1-sha256:${hexadecimal}`);
};

export const computeImageVcEditPatchIdV4 = async (
  value: unknown,
  digest: Sha256Digest = webCryptoSha256,
): Promise<ImageVcEditPatchId> =>
  digestCanonical(canonicalImageVcEditPatchIdentityV4(value), digest);

export const verifyImageVcEditPatchV4 = async (
  value: unknown,
  dependencies: CreateImageVcEditPatchDependencies = {},
): Promise<ImageVcEditPatchV4> => {
  if (!isRecord(value)) throw new Error('Schema-4 edit patch must be an object.');
  assertExactFields(value, PATCH_FIELDS, 'Schema-4 edit patch');
  const patchId = parseImageVcEditPatchId(value.patchId);
  const payload = copyPayloadV4(
    Object.fromEntries(PAYLOAD_FIELDS.map((field) => [field, value[field]])),
  );
  const recomputed = await computeImageVcEditPatchIdV4(payload, dependencies.digest);
  if (recomputed !== patchId) {
    throw new Error(
      `Schema-4 edit patch identity mismatch: expected ${patchId}, recomputed ${recomputed}.`,
    );
  }
  return { ...payload, patchId };
};

const mappedRevisionId = (
  id: RevisionId | null,
  map: Readonly<Record<string, RevisionId>> | undefined,
  label: string,
  policy: 'preserve' | 'remap-strict',
): RevisionId | null => {
  if (id === null || policy === 'preserve') return id;
  if (map === undefined) {
    throw new Error(`${label} requires a revision migration map under strict remapping.`);
  }
  if (!hasOwn(map, id)) {
    throw new Error(`${label} is absent from the revision migration map: ${id}.`);
  }
  return parseRevisionId(map[id]);
};

const mappedSnapshotId = (
  id: SnapshotId | null,
  map: Readonly<Record<string, SnapshotId>> | undefined,
  policy: 'preserve' | 'remap-strict',
): SnapshotId | null => {
  if (id === null || policy === 'preserve') return id;
  if (map === undefined) {
    throw new Error(
      'Patch origin snapshot requires a snapshot migration map under strict remapping.',
    );
  }
  if (!hasOwn(map, id)) {
    throw new Error(`Patch origin snapshot is absent from the snapshot migration map: ${id}.`);
  }
  return parseSnapshotId(map[id]);
};

const sortedMap = <TValue>(
  entries: ReadonlyArray<readonly [string, TValue]>,
): Record<string, TValue> =>
  Object.fromEntries([...entries].sort(([left], [right]) => left.localeCompare(right))) as Record<
    string,
    TValue
  >;

export const migrateImageVcEditPatchV4ToV5 = async (
  value: unknown,
  dependencies: ImageVcEditPatchMigrationV4ToV5Dependencies = {},
): Promise<ImageVcEditPatchMigrationV4ToV5Result> => {
  const legacy = await verifyImageVcEditPatchV4(value, dependencies);
  const digest = dependencies.digest ?? webCryptoSha256;
  const baseEdits = migrateEditSettingsV4ToV5(legacy.baseEdits);
  const targetEdits = migrateEditSettingsV4ToV5(legacy.targetEdits);
  const mapsSupplied =
    dependencies.revisionIdMap !== undefined || dependencies.snapshotIdMap !== undefined;
  const originProvenancePolicy =
    dependencies.originProvenancePolicy ?? (mapsSupplied ? 'remap-strict' : 'preserve');
  if (originProvenancePolicy === 'preserve' && mapsSupplied) {
    throw new Error(
      'Preserved patch origin provenance cannot also receive repository migration maps.',
    );
  }

  const migratedOrigin: ImageVcEditPatchOrigin = {
    kind: legacy.origin.kind,
    revisionId: mappedRevisionId(
      legacy.origin.revisionId,
      dependencies.revisionIdMap,
      'Patch origin revision',
      originProvenancePolicy,
    ),
    parentRevisionId: mappedRevisionId(
      legacy.origin.parentRevisionId,
      dependencies.revisionIdMap,
      'Patch origin parent revision',
      originProvenancePolicy,
    ),
    snapshotId: mappedSnapshotId(
      legacy.origin.snapshotId,
      dependencies.snapshotIdMap,
      originProvenancePolicy,
    ),
    message: legacy.origin.message,
    createdAt: legacy.origin.createdAt,
    invertedFromPatchId: legacy.origin.invertedFromPatchId,
  };

  const currentPayload = {
    format: IMAGEVC_EDIT_PATCH_FORMAT,
    version: IMAGEVC_EDIT_PATCH_VERSION,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
    sourceHash: legacy.sourceHash,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    revisionIdentityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: TONE_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: TONE_IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits,
    targetEdits,
    origin: migratedOrigin,
  };

  const patchMapEntries: Array<readonly [string, ImageVcEditPatchId]> = [];
  const invertedMapEntries: Array<readonly [string, ImageVcEditPatchId]> = [];
  if (legacy.origin.kind === 'inverted') {
    const oldInvertedFromPatchId = legacy.origin.invertedFromPatchId!;
    const { patchId: _legacyPatchId, ...legacyPayload } = legacy;
    const provenOldSourcePatchId = await computeImageVcEditPatchIdV4(
      {
        ...legacyPayload,
        baseEdits: legacy.targetEdits,
        targetEdits: legacy.baseEdits,
      },
      digest,
    );
    if (provenOldSourcePatchId !== oldInvertedFromPatchId) {
      throw new Error(
        'Schema-4 inverted patch provenance is invalid: invertedFromPatchId does not identify ' +
          'the exact base/target-swapped semantic payload.',
      );
    }

    const newInvertedFromPatchId = await computeImageVcEditPatchId(
      {
        ...currentPayload,
        baseEdits: targetEdits,
        targetEdits: baseEdits,
      },
      digest,
    );
    currentPayload.origin = {
      ...migratedOrigin,
      invertedFromPatchId: newInvertedFromPatchId,
    };
    patchMapEntries.push([oldInvertedFromPatchId, newInvertedFromPatchId]);
    invertedMapEntries.push([oldInvertedFromPatchId, newInvertedFromPatchId]);
  }

  const patch = await createImageVcEditPatch(currentPayload, { digest });
  patchMapEntries.push([legacy.patchId, patch.patchId]);

  return {
    patch,
    oldPatchId: legacy.patchId,
    newPatchId: patch.patchId,
    patchIdMap: sortedMap(patchMapEntries),
    invertedPatchIdMap: sortedMap(invertedMapEntries),
    originProvenanceDisposition: originProvenancePolicy === 'preserve' ? 'preserved' : 'remapped',
  };
};
