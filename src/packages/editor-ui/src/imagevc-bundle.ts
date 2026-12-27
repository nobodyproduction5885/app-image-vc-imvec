import { canonical, type CanonicalObject } from '../../../packages/shared/src/json/canonical';
import type { ImageInfo } from './image-canvas';
import {
  MAX_SOURCE_BYTES,
  assertSourceHash,
  decodeSourceDataUrl,
  verifySourceHash,
  type SourceHash,
  type SourceMimeType,
} from './source-integrity';
import {
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_PROJECT_SCHEMA_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  type EditSettings,
  type PendingImagePatchReview,
  type RestoredPendingImagePatchReview,
  type VerifiedImageStash,
  type VerifiedImageRepositoryState,
  type VerifiedPendingImageMerge,
  type VerifiedRestoredPendingImageMerge,
} from './verified-editor-model';
import {
  VERIFIED_PROJECT_FORMAT,
  VERIFIED_PROJECT_VERSION,
  createVerifiedProjectFile,
  parseVerifiedProjectFile,
  serializeVerifiedProjectFile,
  verifiedProjectFilename,
  type CreateVerifiedProjectFileInput,
  type ParsedVerifiedImageProjectFile,
  type VerifiedImageProjectFile,
  type VerifiedProjectCodecDependencies,
} from './verified-project-file';
import {
  VERIFIED_PROJECT_V2_MIGRATION_CONTRACT,
  migrateVerifiedProjectV2,
  type VerifiedProjectV2MigrationReport,
} from './verified-project-v2-migration';
import {
  VERIFIED_PROJECT_V3_MIGRATION_CONTRACT,
  migrateVerifiedProjectV3,
  type VerifiedProjectV3MigrationReport,
} from './verified-project-v3-migration';
import {
  VERIFIED_PROJECT_V4_MIGRATION_CONTRACT,
  migrateVerifiedProjectV4,
  type VerifiedProjectV4MigrationReport,
} from './verified-project-v4-migration';
import {
  VERIFIED_PROJECT_V5_MIGRATION_CONTRACT,
  migrateVerifiedProjectV5,
  type VerifiedProjectV5MigrationReport,
} from './verified-project-v5-migration';
import {
  VERIFIED_PROJECT_V6_MIGRATION_CONTRACT,
  migrateVerifiedProjectV6,
  type VerifiedProjectV6MigrationReport,
} from './verified-project-v6-migration';

export const IMAGEVC_BUNDLE_FORMAT = 'imagevc-bundle' as const;
export const IMAGEVC_BUNDLE_VERSION = 1 as const;
export const IMAGEVC_BUNDLE_ENTRY_COUNT = 1 as const;
export const MAX_IMAGEVC_BUNDLE_BYTES = 128 * 1024 * 1024;
export const MAX_IMAGEVC_BUNDLE_MANIFEST_BYTES = 64 * 1024 * 1024;

const IMAGEVC_BUNDLE_FLAGS = 0 as const;
const IMAGEVC_BUNDLE_SOURCE_ROLE = 'source' as const;
const IMAGEVC_BUNDLE_MAGIC_TEXT = 'IMAGEVCB';
const IMAGEVC_BUNDLE_HEADER_BYTES = 20;
const IMAGEVC_BUNDLE_ENTRY_HEADER_BYTES = 40;
const SHA256_DIGEST_BYTES = 32;
const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffff_ffff;

const textEncoder = new TextEncoder();
const fatalTextDecoder = new TextDecoder('utf-8', { fatal: true });
const fatalSvgTextDecoder = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
});
const bundleMagic = textEncoder.encode(IMAGEVC_BUNDLE_MAGIC_TEXT);

export interface ImageVcBundleManifest {
  format: typeof IMAGEVC_BUNDLE_FORMAT;
  version: typeof IMAGEVC_BUNDLE_VERSION;
  projectFormat: typeof VERIFIED_PROJECT_FORMAT;
  projectVersion: typeof VERIFIED_PROJECT_SCHEMA_VERSION;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: typeof EDIT_SCHEMA_VERSION;
  rendererSemanticsVersion: typeof IMAGE_EDIT_SEMANTICS_VERSION;
  sourceName: string;
  source: {
    role: typeof IMAGEVC_BUNDLE_SOURCE_ROLE;
    hash: SourceHash;
    mimeType: SourceMimeType;
    byteLength: number;
  };
  repository: VerifiedImageRepositoryState;
  workingEdits: EditSettings;
  stashes: VerifiedImageStash[];
  pendingMerge?: VerifiedPendingImageMerge;
  pendingPatch?: PendingImagePatchReview;
}

export interface ImageVcBundle {
  manifest: ImageVcBundleManifest;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
}

export interface ParsedImageVcBundle extends ImageVcBundle {
  parsedProject: ParsedVerifiedImageProjectFile;
  verifiedProject: VerifiedImageProjectFile;
  verifiedProjectText: string;
  imageInfo: ImageInfo;
  bundleBytes: Uint8Array;
}

export type CreateImageVcBundleInput =
  | CreateVerifiedProjectFileInput
  | VerifiedImageProjectFile
  | ParsedVerifiedImageProjectFile;

export type ImageVcBundleCodecDependencies = VerifiedProjectCodecDependencies;

const MANIFEST_REQUIRED_FIELDS = [
  'format',
  'version',
  'projectFormat',
  'projectVersion',
  'repositoryVersion',
  'identityVersion',
  'editSchemaVersion',
  'rendererSemanticsVersion',
  'sourceName',
  'source',
  'repository',
  'workingEdits',
  'stashes',
] as const;
const MANIFEST_OPTIONAL_FIELDS = ['pendingMerge', 'pendingPatch'] as const;
const LEGACY_MANIFEST_REQUIRED_FIELDS = MANIFEST_REQUIRED_FIELDS.filter(
  (field) => field !== 'stashes',
);
const LEGACY_MANIFEST_OPTIONAL_FIELDS = ['pendingMerge'] as const;
const MANIFEST_SOURCE_FIELDS = ['role', 'hash', 'mimeType', 'byteLength'] as const;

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

const assertSupportedMimeType = (value: unknown, label: string): SourceMimeType => {
  if (value !== 'image/png' && value !== 'image/jpeg' && value !== 'image/svg+xml') {
    throw new Error(
      `${label} must be image/png, image/jpeg, or image/svg+xml; received ${String(value)}.`,
    );
  }
  return value;
};

const assertSafeLength = (value: unknown, maximum: number, label: string, minimum = 1): number => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(
      `${label} must be a safe integer between ${minimum.toLocaleString(
        'en-US',
      )} and ${maximum.toLocaleString('en-US')} bytes.`,
    );
  }
  return value;
};

const safeAdd = (left: number, right: number, label: string): number => {
  if (
    !Number.isSafeInteger(left) ||
    !Number.isSafeInteger(right) ||
    left < 0 ||
    right < 0 ||
    left > Number.MAX_SAFE_INTEGER - right
  ) {
    throw new Error(`${label} exceeds the safe integer range.`);
  }
  return left + right;
};

const requireAvailable = (
  offset: number,
  length: number,
  totalLength: number,
  label: string,
): number => {
  const end = safeAdd(offset, length, label);
  if (end > totalLength) {
    throw new Error(`${label} is truncated or extends beyond the bundle boundary.`);
  }
  return end;
};

const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean => {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

const decodeUtf8 = (bytes: Uint8Array, label: string): string => {
  try {
    return fatalTextDecoder.decode(bytes);
  } catch (cause) {
    throw new Error(`${label} is not valid UTF-8.`, { cause });
  }
};

const sourceHashToDigest = (value: unknown): Uint8Array => {
  const sourceHash = assertSourceHash(value);
  const hexadecimal = sourceHash.slice('sha256:'.length);
  const digest = new Uint8Array(SHA256_DIGEST_BYTES);
  for (let index = 0; index < digest.byteLength; index += 1) {
    digest[index] = Number.parseInt(hexadecimal.slice(index * 2, index * 2 + 2), 16);
  }
  return digest;
};

const digestToSourceHash = (digest: Uint8Array): SourceHash => {
  if (digest.byteLength !== SHA256_DIGEST_BYTES) {
    throw new Error(`The bundle source digest must contain ${SHA256_DIGEST_BYTES} bytes.`);
  }
  const hexadecimal = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `sha256:${hexadecimal}`;
};

const canonicalBase64 = (bytes: Uint8Array): string => {
  if (typeof globalThis.btoa !== 'function') {
    throw new Error('Canonical source encoding requires the browser btoa() implementation.');
  }
  const chunkSize = 24 * 1024;
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.byteLength);
    let binary = '';
    for (let index = offset; index < end; index += 1) {
      binary += String.fromCharCode(bytes[index] ?? 0);
    }
    chunks.push(globalThis.btoa(binary));
  }
  return chunks.join('');
};

/**
 * Encode exact source bytes into the single canonical data-URL spelling used
 * when a bundle is reconstructed as a verified project wrapper.
 */
export const encodeCanonicalSourceDataUrl = (
  value: Uint8Array,
  mimeType: SourceMimeType,
): string => {
  if (!(value instanceof Uint8Array)) {
    throw new Error('Canonical source encoding requires Uint8Array bytes.');
  }
  const sourceBytes = Uint8Array.from(value);
  assertSafeLength(
    sourceBytes.byteLength,
    MAX_SOURCE_BYTES,
    'The ImageVC bundle source payload length',
  );
  const supportedMimeType = assertSupportedMimeType(
    mimeType,
    'The ImageVC bundle source media type',
  );

  let sourceDataUrl: string;
  if (supportedMimeType === 'image/svg+xml') {
    let svg: string;
    try {
      svg = fatalSvgTextDecoder.decode(sourceBytes);
    } catch (cause) {
      throw new Error('The ImageVC bundle SVG source payload is not valid UTF-8.', {
        cause,
      });
    }
    sourceDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } else {
    sourceDataUrl = `data:${supportedMimeType};base64,${canonicalBase64(sourceBytes)}`;
  }

  let decoded;
  try {
    decoded = decodeSourceDataUrl(sourceDataUrl);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : 'source validation failed';
    throw new Error(`The ImageVC bundle source payload is invalid: ${detail}`, { cause });
  }
  if (decoded.mimeType !== supportedMimeType || !bytesEqual(decoded.bytes, sourceBytes)) {
    throw new Error(
      'Canonical source data-URL encoding did not preserve the exact source media type and bytes.',
    );
  }
  return sourceDataUrl;
};

const inputToProjectCreation = (
  input: CreateImageVcBundleInput,
): CreateVerifiedProjectFileInput => ({
  sourceName: input.sourceName,
  sourceDataUrl: input.sourceDataUrl,
  sourceHash: input.sourceHash,
  repository: input.repository,
  workingEdits: input.workingEdits,
  stashes: input.stashes ?? [],
  ...(input.pendingMerge ? { pendingMerge: input.pendingMerge } : {}),
  ...(input.pendingPatch ? { pendingPatch: input.pendingPatch } : {}),
});

const snapshotProjectCreationInput = (
  input: CreateImageVcBundleInput,
): CreateVerifiedProjectFileInput => {
  const snapshotValue: unknown = JSON.parse(
    canonical(inputToProjectCreation(input) as unknown as CanonicalObject),
  );
  if (!isRecord(snapshotValue)) {
    throw new Error('ImageVC bundle creation requires a project input object.');
  }
  return snapshotValue as unknown as CreateVerifiedProjectFileInput;
};

const copyVerifiedProject = (
  project: VerifiedImageProjectFile | ParsedVerifiedImageProjectFile,
): VerifiedImageProjectFile => {
  const value: unknown = JSON.parse(serializeVerifiedProjectFile(project));
  if (!isRecord(value)) {
    throw new Error('The verified project serializer returned a malformed wrapper.');
  }
  return value as unknown as VerifiedImageProjectFile;
};

const copyRestoredPendingMerge = (
  restored: VerifiedRestoredPendingImageMerge,
): VerifiedRestoredPendingImageMerge => {
  const value: unknown = JSON.parse(canonical(restored as unknown as CanonicalObject));
  if (!isRecord(value)) {
    throw new Error('The restored verified pending merge evidence is malformed.');
  }
  return value as unknown as VerifiedRestoredPendingImageMerge;
};

const copyRestoredPendingPatch = (
  restored: RestoredPendingImagePatchReview,
): RestoredPendingImagePatchReview => {
  const value: unknown = JSON.parse(canonical(restored as unknown as CanonicalObject));
  if (!isRecord(value)) {
    throw new Error('The restored verified pending patch evidence is malformed.');
  }
  return value as unknown as RestoredPendingImagePatchReview;
};

const copyParsedVerifiedProject = (
  project: ParsedVerifiedImageProjectFile,
): ParsedVerifiedImageProjectFile => ({
  ...copyVerifiedProject(project),
  decodedSource: {
    bytes: Uint8Array.from(project.decodedSource.bytes),
    mimeType: project.decodedSource.mimeType,
  },
  imageInfo: { ...project.imageInfo },
  ...(project.restoredPendingMerge
    ? { restoredPendingMerge: copyRestoredPendingMerge(project.restoredPendingMerge) }
    : {}),
  ...(project.restoredPendingPatch
    ? { restoredPendingPatch: copyRestoredPendingPatch(project.restoredPendingPatch) }
    : {}),
});

const buildManifest = (
  project: VerifiedImageProjectFile | ParsedVerifiedImageProjectFile,
  sourceBytes: Uint8Array,
  sourceMimeType: SourceMimeType,
): ImageVcBundleManifest => {
  const projectCopy = copyVerifiedProject(project);
  return {
    format: IMAGEVC_BUNDLE_FORMAT,
    version: IMAGEVC_BUNDLE_VERSION,
    projectFormat: VERIFIED_PROJECT_FORMAT,
    projectVersion: VERIFIED_PROJECT_VERSION,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceName: projectCopy.sourceName,
    source: {
      role: IMAGEVC_BUNDLE_SOURCE_ROLE,
      hash: projectCopy.sourceHash,
      mimeType: sourceMimeType,
      byteLength: sourceBytes.byteLength,
    },
    repository: projectCopy.repository,
    workingEdits: projectCopy.workingEdits,
    stashes: projectCopy.stashes,
    ...(projectCopy.pendingMerge ? { pendingMerge: projectCopy.pendingMerge } : {}),
    ...(projectCopy.pendingPatch ? { pendingPatch: projectCopy.pendingPatch } : {}),
  };
};

const projectInputFromManifest = (
  manifest: ImageVcBundleManifest,
  sourceDataUrl: string,
): CreateVerifiedProjectFileInput => ({
  sourceName: manifest.sourceName,
  sourceDataUrl,
  sourceHash: manifest.source.hash,
  repository: manifest.repository,
  workingEdits: manifest.workingEdits,
  stashes: manifest.stashes,
  ...(manifest.pendingMerge ? { pendingMerge: manifest.pendingMerge } : {}),
  ...(manifest.pendingPatch ? { pendingPatch: manifest.pendingPatch } : {}),
});

const assertManifestConstants = (value: Record<string, unknown>): void => {
  const contracts = [
    ['format', IMAGEVC_BUNDLE_FORMAT],
    ['version', IMAGEVC_BUNDLE_VERSION],
    ['projectFormat', VERIFIED_PROJECT_FORMAT],
    ['projectVersion', VERIFIED_PROJECT_VERSION],
    ['repositoryVersion', VERIFIED_REPOSITORY_VERSION],
    ['identityVersion', REVISION_IDENTITY_VERSION],
    ['editSchemaVersion', EDIT_SCHEMA_VERSION],
    ['rendererSemanticsVersion', IMAGE_EDIT_SEMANTICS_VERSION],
  ] as const;
  for (const [field, expected] of contracts) {
    if (value[field] !== expected) {
      throw new Error(
        `Unsupported ImageVC bundle manifest ${field}: ${String(value[field])}; expected ${String(
          expected,
        )}.`,
      );
    }
  }
};

const copyManifestStructure = (value: unknown): ImageVcBundleManifest => {
  if (!isRecord(value)) {
    throw new Error('The ImageVC bundle manifest must be an object.');
  }
  if (
    value.projectVersion === 2 &&
    value.editSchemaVersion === 1 &&
    value.rendererSemanticsVersion === 'imagevc-rgba-v1'
  ) {
    throw new Error(
      'This ImageVC bundle carries a version-2 project and requires explicit edit-semantics migration before it can be opened.',
    );
  }
  if (
    value.projectVersion === 5 &&
    value.editSchemaVersion === 4 &&
    value.rendererSemanticsVersion === 'imagevc-rgba-v4'
  ) {
    throw new Error(
      'This ImageVC bundle carries a version-5 project and requires explicit stash and patch-review migration before it can be opened.',
    );
  }
  if (
    value.projectVersion === 6 &&
    value.editSchemaVersion === 4 &&
    value.rendererSemanticsVersion === 'imagevc-rgba-v4'
  ) {
    throw new Error(
      'This ImageVC bundle carries a version-6 project and requires explicit tone migration before it can be opened.',
    );
  }
  if (
    value.projectVersion === 3 &&
    value.editSchemaVersion === 2 &&
    value.rendererSemanticsVersion === 'imagevc-rgba-v2'
  ) {
    throw new Error(
      'This ImageVC bundle carries a version-3 project and requires explicit crop migration before it can be opened.',
    );
  }
  if (
    value.projectVersion === 4 &&
    value.editSchemaVersion === 3 &&
    value.rendererSemanticsVersion === 'imagevc-rgba-v3'
  ) {
    throw new Error(
      'This ImageVC bundle carries a version-4 project and requires explicit resize migration before it can be opened.',
    );
  }
  if ([2, 3, 4, 5, 6].includes(value.projectVersion as number)) {
    throw new Error(
      `This ImageVC bundle carries a version-${String(value.projectVersion)} project and requires explicit migration before it can be opened.`,
    );
  }
  assertFields(
    value,
    MANIFEST_REQUIRED_FIELDS,
    MANIFEST_OPTIONAL_FIELDS,
    'ImageVC bundle manifest',
  );
  assertManifestConstants(value);
  if (typeof value.sourceName !== 'string') {
    throw new Error('The ImageVC bundle manifest sourceName must be a string.');
  }
  if (!isRecord(value.source)) {
    throw new Error('The ImageVC bundle manifest source descriptor must be an object.');
  }
  assertFields(
    value.source,
    MANIFEST_SOURCE_FIELDS,
    [],
    'ImageVC bundle manifest source descriptor',
  );
  if (value.source.role !== IMAGEVC_BUNDLE_SOURCE_ROLE) {
    throw new Error(
      `Unsupported ImageVC bundle manifest source role: ${String(value.source.role)}.`,
    );
  }
  const sourceHash = assertSourceHash(value.source.hash);
  const sourceMimeType = assertSupportedMimeType(
    value.source.mimeType,
    'The ImageVC bundle manifest source media type',
  );
  const sourceByteLength = assertSafeLength(
    value.source.byteLength,
    MAX_SOURCE_BYTES,
    'The ImageVC bundle manifest source byte length',
  );
  if (!isRecord(value.repository)) {
    throw new Error('The ImageVC bundle manifest repository must be an object.');
  }
  if (!isRecord(value.workingEdits)) {
    throw new Error('The ImageVC bundle manifest working edits must be an object.');
  }
  if (!Array.isArray(value.stashes)) {
    throw new Error('The ImageVC bundle manifest stashes must be an array.');
  }
  if (hasOwn(value, 'pendingMerge') && !isRecord(value.pendingMerge)) {
    throw new Error('The ImageVC bundle manifest pending merge must be an object.');
  }
  if (hasOwn(value, 'pendingPatch') && !isRecord(value.pendingPatch)) {
    throw new Error('The ImageVC bundle manifest pending patch must be an object.');
  }
  if (hasOwn(value, 'pendingMerge') && hasOwn(value, 'pendingPatch')) {
    throw new Error('The ImageVC bundle cannot contain both pending merge and patch state.');
  }

  return {
    format: IMAGEVC_BUNDLE_FORMAT,
    version: IMAGEVC_BUNDLE_VERSION,
    projectFormat: VERIFIED_PROJECT_FORMAT,
    projectVersion: VERIFIED_PROJECT_VERSION,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceName: value.sourceName,
    source: {
      role: IMAGEVC_BUNDLE_SOURCE_ROLE,
      hash: sourceHash,
      mimeType: sourceMimeType,
      byteLength: sourceByteLength,
    },
    repository: value.repository as unknown as VerifiedImageRepositoryState,
    workingEdits: value.workingEdits as unknown as EditSettings,
    stashes: value.stashes as unknown as VerifiedImageStash[],
    ...(hasOwn(value, 'pendingMerge')
      ? {
          pendingMerge: value.pendingMerge as VerifiedPendingImageMerge,
        }
      : {}),
    ...(hasOwn(value, 'pendingPatch')
      ? { pendingPatch: value.pendingPatch as PendingImagePatchReview }
      : {}),
  };
};

const copyManifestV2Structure = (value: unknown): ImageVcBundleManifestV2 => {
  if (!isRecord(value)) throw new Error('The project-v2 bundle manifest must be an object.');
  assertFields(
    value,
    LEGACY_MANIFEST_REQUIRED_FIELDS,
    LEGACY_MANIFEST_OPTIONAL_FIELDS,
    'Project-v2 bundle manifest',
  );
  const contracts = [
    ['format', IMAGEVC_BUNDLE_FORMAT],
    ['version', IMAGEVC_BUNDLE_VERSION],
    ['projectFormat', VERIFIED_PROJECT_FORMAT],
    ['projectVersion', 2],
    ['repositoryVersion', VERIFIED_REPOSITORY_VERSION],
    ['identityVersion', REVISION_IDENTITY_VERSION],
    ['editSchemaVersion', 1],
    ['rendererSemanticsVersion', 'imagevc-rgba-v1'],
  ] as const;
  for (const [field, expected] of contracts) {
    if (value[field] !== expected) {
      throw new Error(`Unsupported project-v2 bundle manifest ${field}: ${String(value[field])}.`);
    }
  }
  if (typeof value.sourceName !== 'string' || !isRecord(value.source)) {
    throw new Error('The project-v2 bundle source metadata is malformed.');
  }
  assertFields(value.source, MANIFEST_SOURCE_FIELDS, [], 'Project-v2 bundle source descriptor');
  if (value.source.role !== IMAGEVC_BUNDLE_SOURCE_ROLE) {
    throw new Error('The project-v2 bundle source role is unsupported.');
  }
  if (!isRecord(value.repository) || !isRecord(value.workingEdits)) {
    throw new Error('The project-v2 bundle repository or working edits are malformed.');
  }
  if (hasOwn(value, 'pendingMerge') && !isRecord(value.pendingMerge)) {
    throw new Error('The project-v2 bundle pending merge is malformed.');
  }
  return {
    format: IMAGEVC_BUNDLE_FORMAT,
    version: IMAGEVC_BUNDLE_VERSION,
    projectFormat: VERIFIED_PROJECT_FORMAT,
    projectVersion: 2,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 1,
    rendererSemanticsVersion: 'imagevc-rgba-v1',
    sourceName: value.sourceName,
    source: {
      role: IMAGEVC_BUNDLE_SOURCE_ROLE,
      hash: assertSourceHash(value.source.hash),
      mimeType: assertSupportedMimeType(
        value.source.mimeType,
        'The project-v2 bundle source media type',
      ),
      byteLength: assertSafeLength(
        value.source.byteLength,
        MAX_SOURCE_BYTES,
        'The project-v2 bundle source byte length',
      ),
    },
    repository: value.repository,
    workingEdits: value.workingEdits,
    ...(hasOwn(value, 'pendingMerge')
      ? { pendingMerge: value.pendingMerge as Record<string, unknown> }
      : {}),
  };
};

const copyManifestV3Structure = (value: unknown): ImageVcBundleManifestV3 => {
  if (!isRecord(value)) throw new Error('The project-v3 bundle manifest must be an object.');
  assertFields(
    value,
    LEGACY_MANIFEST_REQUIRED_FIELDS,
    LEGACY_MANIFEST_OPTIONAL_FIELDS,
    'Project-v3 bundle manifest',
  );
  const contracts = [
    ['format', IMAGEVC_BUNDLE_FORMAT],
    ['version', IMAGEVC_BUNDLE_VERSION],
    ['projectFormat', VERIFIED_PROJECT_FORMAT],
    ['projectVersion', 3],
    ['repositoryVersion', VERIFIED_REPOSITORY_VERSION],
    ['identityVersion', REVISION_IDENTITY_VERSION],
    ['editSchemaVersion', 2],
    ['rendererSemanticsVersion', 'imagevc-rgba-v2'],
  ] as const;
  for (const [field, expected] of contracts) {
    if (value[field] !== expected) {
      throw new Error(`Unsupported project-v3 bundle manifest ${field}: ${String(value[field])}.`);
    }
  }
  if (typeof value.sourceName !== 'string' || !isRecord(value.source)) {
    throw new Error('The project-v3 bundle source metadata is malformed.');
  }
  assertFields(value.source, MANIFEST_SOURCE_FIELDS, [], 'Project-v3 bundle source descriptor');
  if (value.source.role !== IMAGEVC_BUNDLE_SOURCE_ROLE) {
    throw new Error('The project-v3 bundle source role is unsupported.');
  }
  if (!isRecord(value.repository) || !isRecord(value.workingEdits)) {
    throw new Error('The project-v3 bundle repository or working edits are malformed.');
  }
  if (hasOwn(value, 'pendingMerge') && !isRecord(value.pendingMerge)) {
    throw new Error('The project-v3 bundle pending merge is malformed.');
  }
  return {
    format: IMAGEVC_BUNDLE_FORMAT,
    version: IMAGEVC_BUNDLE_VERSION,
    projectFormat: VERIFIED_PROJECT_FORMAT,
    projectVersion: 3,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 2,
    rendererSemanticsVersion: 'imagevc-rgba-v2',
    sourceName: value.sourceName,
    source: {
      role: IMAGEVC_BUNDLE_SOURCE_ROLE,
      hash: assertSourceHash(value.source.hash),
      mimeType: assertSupportedMimeType(
        value.source.mimeType,
        'The project-v3 bundle source media type',
      ),
      byteLength: assertSafeLength(
        value.source.byteLength,
        MAX_SOURCE_BYTES,
        'The project-v3 bundle source byte length',
      ),
    },
    repository: value.repository,
    workingEdits: value.workingEdits,
    ...(hasOwn(value, 'pendingMerge')
      ? { pendingMerge: value.pendingMerge as Record<string, unknown> }
      : {}),
  };
};

const copyManifestV4Structure = (value: unknown): ImageVcBundleManifestV4 => {
  if (!isRecord(value)) throw new Error('The project-v4 bundle manifest must be an object.');
  assertFields(
    value,
    LEGACY_MANIFEST_REQUIRED_FIELDS,
    LEGACY_MANIFEST_OPTIONAL_FIELDS,
    'Project-v4 bundle manifest',
  );
  const contracts = [
    ['format', IMAGEVC_BUNDLE_FORMAT],
    ['version', IMAGEVC_BUNDLE_VERSION],
    ['projectFormat', VERIFIED_PROJECT_FORMAT],
    ['projectVersion', 4],
    ['repositoryVersion', VERIFIED_REPOSITORY_VERSION],
    ['identityVersion', REVISION_IDENTITY_VERSION],
    ['editSchemaVersion', 3],
    ['rendererSemanticsVersion', 'imagevc-rgba-v3'],
  ] as const;
  for (const [field, expected] of contracts) {
    if (value[field] !== expected) {
      throw new Error(`Unsupported project-v4 bundle manifest ${field}: ${String(value[field])}.`);
    }
  }
  if (typeof value.sourceName !== 'string' || !isRecord(value.source)) {
    throw new Error('The project-v4 bundle source metadata is malformed.');
  }
  assertFields(value.source, MANIFEST_SOURCE_FIELDS, [], 'Project-v4 bundle source descriptor');
  if (value.source.role !== IMAGEVC_BUNDLE_SOURCE_ROLE) {
    throw new Error('The project-v4 bundle source role is unsupported.');
  }
  if (!isRecord(value.repository) || !isRecord(value.workingEdits)) {
    throw new Error('The project-v4 bundle repository or working edits are malformed.');
  }
  if (hasOwn(value, 'pendingMerge') && !isRecord(value.pendingMerge)) {
    throw new Error('The project-v4 bundle pending merge is malformed.');
  }
  return {
    format: IMAGEVC_BUNDLE_FORMAT,
    version: IMAGEVC_BUNDLE_VERSION,
    projectFormat: VERIFIED_PROJECT_FORMAT,
    projectVersion: 4,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 3,
    rendererSemanticsVersion: 'imagevc-rgba-v3',
    sourceName: value.sourceName,
    source: {
      role: IMAGEVC_BUNDLE_SOURCE_ROLE,
      hash: assertSourceHash(value.source.hash),
      mimeType: assertSupportedMimeType(
        value.source.mimeType,
        'The project-v4 bundle source media type',
      ),
      byteLength: assertSafeLength(
        value.source.byteLength,
        MAX_SOURCE_BYTES,
        'The project-v4 bundle source byte length',
      ),
    },
    repository: value.repository,
    workingEdits: value.workingEdits,
    ...(hasOwn(value, 'pendingMerge')
      ? { pendingMerge: value.pendingMerge as Record<string, unknown> }
      : {}),
  };
};

const copyManifestV5Structure = (value: unknown): ImageVcBundleManifestV5 => {
  if (!isRecord(value)) throw new Error('The project-v5 bundle manifest must be an object.');
  assertFields(
    value,
    LEGACY_MANIFEST_REQUIRED_FIELDS,
    LEGACY_MANIFEST_OPTIONAL_FIELDS,
    'Project-v5 bundle manifest',
  );
  const contracts = [
    ['format', IMAGEVC_BUNDLE_FORMAT],
    ['version', IMAGEVC_BUNDLE_VERSION],
    ['projectFormat', VERIFIED_PROJECT_FORMAT],
    ['projectVersion', 5],
    ['repositoryVersion', VERIFIED_REPOSITORY_VERSION],
    ['identityVersion', REVISION_IDENTITY_VERSION],
    ['editSchemaVersion', 4],
    ['rendererSemanticsVersion', 'imagevc-rgba-v4'],
  ] as const;
  for (const [field, expected] of contracts) {
    if (value[field] !== expected) {
      throw new Error(`Unsupported project-v5 bundle manifest ${field}: ${String(value[field])}.`);
    }
  }
  if (typeof value.sourceName !== 'string' || !isRecord(value.source)) {
    throw new Error('The project-v5 bundle source metadata is malformed.');
  }
  assertFields(value.source, MANIFEST_SOURCE_FIELDS, [], 'Project-v5 bundle source descriptor');
  if (value.source.role !== IMAGEVC_BUNDLE_SOURCE_ROLE) {
    throw new Error('The project-v5 bundle source role is unsupported.');
  }
  if (!isRecord(value.repository) || !isRecord(value.workingEdits)) {
    throw new Error('The project-v5 bundle repository or working edits are malformed.');
  }
  if (hasOwn(value, 'pendingMerge') && !isRecord(value.pendingMerge)) {
    throw new Error('The project-v5 bundle pending merge is malformed.');
  }
  return {
    format: IMAGEVC_BUNDLE_FORMAT,
    version: IMAGEVC_BUNDLE_VERSION,
    projectFormat: VERIFIED_PROJECT_FORMAT,
    projectVersion: 5,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 4,
    rendererSemanticsVersion: 'imagevc-rgba-v4',
    sourceName: value.sourceName,
    source: {
      role: IMAGEVC_BUNDLE_SOURCE_ROLE,
      hash: assertSourceHash(value.source.hash),
      mimeType: assertSupportedMimeType(
        value.source.mimeType,
        'The project-v5 bundle source media type',
      ),
      byteLength: assertSafeLength(
        value.source.byteLength,
        MAX_SOURCE_BYTES,
        'The project-v5 bundle source byte length',
      ),
    },
    repository: value.repository,
    workingEdits: value.workingEdits,
    ...(hasOwn(value, 'pendingMerge')
      ? { pendingMerge: value.pendingMerge as Record<string, unknown> }
      : {}),
  };
};

const copyManifestV6Structure = (value: unknown): ImageVcBundleManifestV6 => {
  if (!isRecord(value)) throw new Error('The project-v6 bundle manifest must be an object.');
  assertFields(
    value,
    MANIFEST_REQUIRED_FIELDS,
    MANIFEST_OPTIONAL_FIELDS,
    'Project-v6 bundle manifest',
  );
  const contracts = [
    ['format', IMAGEVC_BUNDLE_FORMAT],
    ['version', IMAGEVC_BUNDLE_VERSION],
    ['projectFormat', VERIFIED_PROJECT_FORMAT],
    ['projectVersion', 6],
    ['repositoryVersion', VERIFIED_REPOSITORY_VERSION],
    ['identityVersion', REVISION_IDENTITY_VERSION],
    ['editSchemaVersion', 4],
    ['rendererSemanticsVersion', 'imagevc-rgba-v4'],
  ] as const;
  for (const [field, expected] of contracts) {
    if (value[field] !== expected) {
      throw new Error(`Unsupported project-v6 bundle manifest ${field}: ${String(value[field])}.`);
    }
  }
  if (typeof value.sourceName !== 'string' || !isRecord(value.source)) {
    throw new Error('The project-v6 bundle source metadata is malformed.');
  }
  assertFields(value.source, MANIFEST_SOURCE_FIELDS, [], 'Project-v6 bundle source descriptor');
  if (value.source.role !== IMAGEVC_BUNDLE_SOURCE_ROLE) {
    throw new Error('The project-v6 bundle source role is unsupported.');
  }
  if (
    !isRecord(value.repository) ||
    !isRecord(value.workingEdits) ||
    !Array.isArray(value.stashes)
  ) {
    throw new Error('The project-v6 bundle repository, working edits, or stashes are malformed.');
  }
  if (hasOwn(value, 'pendingMerge') && !isRecord(value.pendingMerge)) {
    throw new Error('The project-v6 bundle pending merge is malformed.');
  }
  if (hasOwn(value, 'pendingPatch') && !isRecord(value.pendingPatch)) {
    throw new Error('The project-v6 bundle pending patch review is malformed.');
  }
  if (hasOwn(value, 'pendingMerge') && hasOwn(value, 'pendingPatch')) {
    throw new Error('The project-v6 bundle cannot carry both pending merge and patch state.');
  }
  return {
    format: IMAGEVC_BUNDLE_FORMAT,
    version: IMAGEVC_BUNDLE_VERSION,
    projectFormat: VERIFIED_PROJECT_FORMAT,
    projectVersion: 6,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 4,
    rendererSemanticsVersion: 'imagevc-rgba-v4',
    sourceName: value.sourceName,
    source: {
      role: IMAGEVC_BUNDLE_SOURCE_ROLE,
      hash: assertSourceHash(value.source.hash),
      mimeType: assertSupportedMimeType(
        value.source.mimeType,
        'The project-v6 bundle source media type',
      ),
      byteLength: assertSafeLength(
        value.source.byteLength,
        MAX_SOURCE_BYTES,
        'The project-v6 bundle source byte length',
      ),
    },
    repository: value.repository,
    workingEdits: value.workingEdits,
    stashes: value.stashes.map((stash) => stash),
    ...(hasOwn(value, 'pendingMerge')
      ? { pendingMerge: value.pendingMerge as Record<string, unknown> }
      : {}),
    ...(hasOwn(value, 'pendingPatch')
      ? { pendingPatch: value.pendingPatch as Record<string, unknown> }
      : {}),
  };
};

const snapshotManifestStructure = (value: unknown): ImageVcBundleManifest => {
  const manifest = copyManifestStructure(value);
  const snapshotValue: unknown = JSON.parse(canonical(manifest as unknown as CanonicalObject));
  return copyManifestStructure(snapshotValue);
};

const canonicalManifest = (manifest: ImageVcBundleManifest): string =>
  canonical(manifest as unknown as CanonicalObject);

const validateBundleObject = async (
  value: ImageVcBundle,
  dependencies: ImageVcBundleCodecDependencies,
): Promise<{
  manifest: ImageVcBundleManifest;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
  verifiedProject: VerifiedImageProjectFile;
}> => {
  if (!isRecord(value)) {
    throw new Error('ImageVC bundle serialization requires a validated bundle object.');
  }
  const allowedFields = ['manifest', 'sourceBytes', 'sourceMimeType'] as const;
  const optionalEvidence = [
    'parsedProject',
    'verifiedProject',
    'verifiedProjectText',
    'imageInfo',
    'bundleBytes',
  ];
  assertFields(value, allowedFields, optionalEvidence, 'ImageVC bundle serialization input');
  const manifest = snapshotManifestStructure(value.manifest);
  if (!(value.sourceBytes instanceof Uint8Array)) {
    throw new Error('The ImageVC bundle source payload must be Uint8Array bytes.');
  }
  const sourceBytes = Uint8Array.from(value.sourceBytes);
  const sourceMimeType = assertSupportedMimeType(
    value.sourceMimeType,
    'The ImageVC bundle source media type',
  );
  if (manifest.source.mimeType !== sourceMimeType) {
    throw new Error(
      'The ImageVC bundle source media type does not match its manifest source descriptor.',
    );
  }
  if (manifest.source.byteLength !== sourceBytes.byteLength) {
    throw new Error(
      'The ImageVC bundle source payload length does not match its manifest source descriptor.',
    );
  }
  await verifySourceHash(sourceBytes, manifest.source.hash);
  const sourceDataUrl = encodeCanonicalSourceDataUrl(sourceBytes, sourceMimeType);
  const verifiedProject = await createVerifiedProjectFile(
    projectInputFromManifest(manifest, sourceDataUrl),
    dependencies,
  );
  const normalizedManifest = buildManifest(verifiedProject, sourceBytes, sourceMimeType);
  if (canonicalManifest(normalizedManifest) !== canonicalManifest(manifest)) {
    throw new Error(
      'The ImageVC bundle manifest does not match the fully validated project and source contracts.',
    );
  }
  return {
    manifest: normalizedManifest,
    sourceBytes: Uint8Array.from(sourceBytes),
    sourceMimeType,
    verifiedProject: copyVerifiedProject(verifiedProject),
  };
};

const encodeValidatedBundle = (
  manifest: ImageVcBundleManifest,
  sourceBytes: Uint8Array,
): Uint8Array => {
  const manifestBytes = textEncoder.encode(canonicalManifest(manifest));
  assertSafeLength(
    manifestBytes.byteLength,
    MAX_IMAGEVC_BUNDLE_MANIFEST_BYTES,
    'The ImageVC bundle manifest length',
  );
  const roleBytes = textEncoder.encode(IMAGEVC_BUNDLE_SOURCE_ROLE);
  const mediaTypeBytes = textEncoder.encode(manifest.source.mimeType);
  if (roleBytes.byteLength > UINT16_MAX || mediaTypeBytes.byteLength > UINT16_MAX) {
    throw new Error('The ImageVC bundle entry role or media type exceeds uint16 framing.');
  }
  if (sourceBytes.byteLength > UINT32_MAX) {
    throw new Error('The ImageVC bundle source payload exceeds uint32 framing.');
  }

  let totalLength = safeAdd(
    IMAGEVC_BUNDLE_HEADER_BYTES,
    manifestBytes.byteLength,
    'The ImageVC bundle length',
  );
  totalLength = safeAdd(
    totalLength,
    IMAGEVC_BUNDLE_ENTRY_HEADER_BYTES,
    'The ImageVC bundle length',
  );
  totalLength = safeAdd(totalLength, roleBytes.byteLength, 'The ImageVC bundle length');
  totalLength = safeAdd(totalLength, mediaTypeBytes.byteLength, 'The ImageVC bundle length');
  totalLength = safeAdd(totalLength, sourceBytes.byteLength, 'The ImageVC bundle length');
  if (totalLength > MAX_IMAGEVC_BUNDLE_BYTES) {
    throw new Error('The ImageVC bundle exceeds the supported 128 MiB total limit.');
  }

  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  output.set(bundleMagic, 0);
  view.setUint16(8, IMAGEVC_BUNDLE_VERSION, false);
  view.setUint16(10, IMAGEVC_BUNDLE_FLAGS, false);
  view.setUint32(12, manifestBytes.byteLength, false);
  view.setUint32(16, IMAGEVC_BUNDLE_ENTRY_COUNT, false);
  let offset = IMAGEVC_BUNDLE_HEADER_BYTES;
  output.set(manifestBytes, offset);
  offset += manifestBytes.byteLength;
  view.setUint16(offset, roleBytes.byteLength, false);
  view.setUint16(offset + 2, mediaTypeBytes.byteLength, false);
  view.setUint32(offset + 4, sourceBytes.byteLength, false);
  output.set(sourceHashToDigest(manifest.source.hash), offset + 8);
  offset += IMAGEVC_BUNDLE_ENTRY_HEADER_BYTES;
  output.set(roleBytes, offset);
  offset += roleBytes.byteLength;
  output.set(mediaTypeBytes, offset);
  offset += mediaTypeBytes.byteLength;
  output.set(sourceBytes, offset);
  return output;
};

export const createImageVcBundle = async (
  input: CreateImageVcBundleInput,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ImageVcBundle> => {
  const verifiedProject = await createVerifiedProjectFile(
    snapshotProjectCreationInput(input),
    dependencies,
  );
  const decodedSource = decodeSourceDataUrl(verifiedProject.sourceDataUrl);
  await verifySourceHash(decodedSource.bytes, verifiedProject.sourceHash);
  const sourceBytes = Uint8Array.from(decodedSource.bytes);
  return {
    manifest: buildManifest(verifiedProject, sourceBytes, decodedSource.mimeType),
    sourceBytes,
    sourceMimeType: decodedSource.mimeType,
  };
};

export const serializeImageVcBundle = async (
  bundle: ImageVcBundle,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<Uint8Array> => {
  const validated = await validateBundleObject(bundle, dependencies);
  return encodeValidatedBundle(validated.manifest, validated.sourceBytes);
};

export const createImageVcBundleBytes = async (
  input: CreateImageVcBundleInput,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<Uint8Array> => {
  const bundle = await createImageVcBundle(input, dependencies);
  return encodeValidatedBundle(bundle.manifest, bundle.sourceBytes);
};

interface ParsedBinaryBundle {
  manifest: ImageVcBundleManifest;
  manifestText: string;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
  bundleBytes: Uint8Array;
}

interface ImageVcBundleManifestV2 {
  format: typeof IMAGEVC_BUNDLE_FORMAT;
  version: typeof IMAGEVC_BUNDLE_VERSION;
  projectFormat: typeof VERIFIED_PROJECT_FORMAT;
  projectVersion: 2;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: 1;
  rendererSemanticsVersion: 'imagevc-rgba-v1';
  sourceName: string;
  source: ImageVcBundleManifest['source'];
  repository: Record<string, unknown>;
  workingEdits: Record<string, unknown>;
  pendingMerge?: Record<string, unknown>;
}

interface ParsedBinaryBundleV2 {
  manifest: ImageVcBundleManifestV2;
  manifestText: string;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
  bundleBytes: Uint8Array;
}

interface ImageVcBundleManifestV3 {
  format: typeof IMAGEVC_BUNDLE_FORMAT;
  version: typeof IMAGEVC_BUNDLE_VERSION;
  projectFormat: typeof VERIFIED_PROJECT_FORMAT;
  projectVersion: 3;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: 2;
  rendererSemanticsVersion: 'imagevc-rgba-v2';
  sourceName: string;
  source: ImageVcBundleManifest['source'];
  repository: Record<string, unknown>;
  workingEdits: Record<string, unknown>;
  pendingMerge?: Record<string, unknown>;
}

interface ParsedBinaryBundleV3 {
  manifest: ImageVcBundleManifestV3;
  manifestText: string;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
  bundleBytes: Uint8Array;
}

interface ImageVcBundleManifestV4 {
  format: typeof IMAGEVC_BUNDLE_FORMAT;
  version: typeof IMAGEVC_BUNDLE_VERSION;
  projectFormat: typeof VERIFIED_PROJECT_FORMAT;
  projectVersion: 4;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: 3;
  rendererSemanticsVersion: 'imagevc-rgba-v3';
  sourceName: string;
  source: ImageVcBundleManifest['source'];
  repository: Record<string, unknown>;
  workingEdits: Record<string, unknown>;
  pendingMerge?: Record<string, unknown>;
}

interface ParsedBinaryBundleV4 {
  manifest: ImageVcBundleManifestV4;
  manifestText: string;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
  bundleBytes: Uint8Array;
}

interface ImageVcBundleManifestV5 {
  format: typeof IMAGEVC_BUNDLE_FORMAT;
  version: typeof IMAGEVC_BUNDLE_VERSION;
  projectFormat: typeof VERIFIED_PROJECT_FORMAT;
  projectVersion: 5;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: 4;
  rendererSemanticsVersion: 'imagevc-rgba-v4';
  sourceName: string;
  source: ImageVcBundleManifest['source'];
  repository: Record<string, unknown>;
  workingEdits: Record<string, unknown>;
  pendingMerge?: Record<string, unknown>;
}

interface ParsedBinaryBundleV5 {
  manifest: ImageVcBundleManifestV5;
  manifestText: string;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
  bundleBytes: Uint8Array;
}

interface ImageVcBundleManifestV6 {
  format: typeof IMAGEVC_BUNDLE_FORMAT;
  version: typeof IMAGEVC_BUNDLE_VERSION;
  projectFormat: typeof VERIFIED_PROJECT_FORMAT;
  projectVersion: 6;
  repositoryVersion: typeof VERIFIED_REPOSITORY_VERSION;
  identityVersion: typeof REVISION_IDENTITY_VERSION;
  editSchemaVersion: 4;
  rendererSemanticsVersion: 'imagevc-rgba-v4';
  sourceName: string;
  source: ImageVcBundleManifest['source'];
  repository: Record<string, unknown>;
  workingEdits: Record<string, unknown>;
  stashes: unknown[];
  pendingMerge?: Record<string, unknown>;
  pendingPatch?: Record<string, unknown>;
}

interface ParsedBinaryBundleV6 {
  manifest: ImageVcBundleManifestV6;
  manifestText: string;
  sourceBytes: Uint8Array;
  sourceMimeType: SourceMimeType;
  bundleBytes: Uint8Array;
}

const readBinaryBundleWithManifest = (
  value: Uint8Array,
  parseManifest: (
    manifestValue: unknown,
  ) =>
    | ImageVcBundleManifest
    | ImageVcBundleManifestV2
    | ImageVcBundleManifestV3
    | ImageVcBundleManifestV4
    | ImageVcBundleManifestV5
    | ImageVcBundleManifestV6,
):
  | ParsedBinaryBundle
  | ParsedBinaryBundleV2
  | ParsedBinaryBundleV3
  | ParsedBinaryBundleV4
  | ParsedBinaryBundleV5
  | ParsedBinaryBundleV6 => {
  if (!(value instanceof Uint8Array)) {
    throw new Error('ImageVC bundle input must be Uint8Array bytes.');
  }
  if (value.byteLength > MAX_IMAGEVC_BUNDLE_BYTES) {
    throw new Error('The ImageVC bundle exceeds the supported 128 MiB total limit.');
  }
  if (value.byteLength < bundleMagic.byteLength) {
    throw new Error('The ImageVC bundle magic is truncated.');
  }
  for (let index = 0; index < bundleMagic.byteLength; index += 1) {
    if (value[index] !== bundleMagic[index]) {
      throw new Error('The ImageVC bundle magic must be ASCII IMAGEVCB.');
    }
  }
  requireAvailable(0, IMAGEVC_BUNDLE_HEADER_BYTES, value.byteLength, 'The ImageVC bundle header');

  const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
  const version = view.getUint16(8, false);
  const flags = view.getUint16(10, false);
  const manifestLength = view.getUint32(12, false);
  const entryCount = view.getUint32(16, false);
  if (version !== IMAGEVC_BUNDLE_VERSION) {
    throw new Error(`Unsupported ImageVC bundle container version: ${version}.`);
  }
  if (flags !== IMAGEVC_BUNDLE_FLAGS) {
    throw new Error(`Unsupported ImageVC bundle flags: ${flags}; version 1 requires zero.`);
  }
  if (entryCount !== IMAGEVC_BUNDLE_ENTRY_COUNT) {
    throw new Error(
      `Unsupported ImageVC bundle entry count: ${entryCount}; version 1 requires exactly one.`,
    );
  }
  assertSafeLength(
    manifestLength,
    MAX_IMAGEVC_BUNDLE_MANIFEST_BYTES,
    'The ImageVC bundle manifest length',
  );

  let offset = IMAGEVC_BUNDLE_HEADER_BYTES;
  const manifestEnd = requireAvailable(
    offset,
    manifestLength,
    value.byteLength,
    'The ImageVC bundle manifest',
  );
  const manifestBytes = value.subarray(offset, manifestEnd);
  const manifestText = decodeUtf8(manifestBytes, 'The ImageVC bundle manifest');
  let manifestValue: unknown;
  try {
    manifestValue = JSON.parse(manifestText);
  } catch (cause) {
    throw new Error('The ImageVC bundle manifest is not valid JSON.', { cause });
  }
  let canonicalText: string;
  try {
    canonicalText = canonical(manifestValue as CanonicalObject);
  } catch (cause) {
    throw new Error('The ImageVC bundle manifest is not valid canonical JSON.', { cause });
  }
  if (!bytesEqual(textEncoder.encode(canonicalText), manifestBytes)) {
    throw new Error(
      'The ImageVC bundle manifest bytes must equal the ADR 001 canonical JSON encoding.',
    );
  }
  const manifest = parseManifest(manifestValue);
  offset = manifestEnd;

  const entryHeaderEnd = requireAvailable(
    offset,
    IMAGEVC_BUNDLE_ENTRY_HEADER_BYTES,
    value.byteLength,
    'The ImageVC bundle entry header',
  );
  const roleLength = view.getUint16(offset, false);
  const mediaTypeLength = view.getUint16(offset + 2, false);
  const payloadLength = view.getUint32(offset + 4, false);
  assertSafeLength(payloadLength, MAX_SOURCE_BYTES, 'The ImageVC bundle source payload length');
  const rawDigest = Uint8Array.from(value.subarray(offset + 8, entryHeaderEnd));
  offset = entryHeaderEnd;

  const roleEnd = requireAvailable(
    offset,
    roleLength,
    value.byteLength,
    'The ImageVC bundle entry role',
  );
  const role = decodeUtf8(value.subarray(offset, roleEnd), 'The ImageVC bundle entry role');
  offset = roleEnd;
  const mediaTypeEnd = requireAvailable(
    offset,
    mediaTypeLength,
    value.byteLength,
    'The ImageVC bundle entry media type',
  );
  const mediaType = decodeUtf8(
    value.subarray(offset, mediaTypeEnd),
    'The ImageVC bundle entry media type',
  );
  offset = mediaTypeEnd;
  const payloadEnd = requireAvailable(
    offset,
    payloadLength,
    value.byteLength,
    'The ImageVC bundle source payload',
  );
  if (payloadEnd !== value.byteLength) {
    throw new Error('The ImageVC bundle contains trailing bytes after its source payload.');
  }
  if (role !== IMAGEVC_BUNDLE_SOURCE_ROLE) {
    throw new Error(`Unsupported ImageVC bundle entry role: ${role || '<empty>'}.`);
  }
  const sourceMimeType = assertSupportedMimeType(mediaType, 'The ImageVC bundle entry media type');
  if (sourceMimeType !== manifest.source.mimeType) {
    throw new Error(
      'The ImageVC bundle entry media type does not match its manifest source descriptor.',
    );
  }
  if (role !== manifest.source.role) {
    throw new Error('The ImageVC bundle entry role does not match its manifest source descriptor.');
  }
  if (payloadLength !== manifest.source.byteLength) {
    throw new Error(
      'The ImageVC bundle entry payload length does not match its manifest source descriptor.',
    );
  }
  const rawDigestHash = digestToSourceHash(rawDigest);
  if (rawDigestHash !== manifest.source.hash) {
    throw new Error('The ImageVC bundle entry digest does not match its manifest source hash.');
  }

  return {
    manifest,
    manifestText,
    sourceBytes: Uint8Array.from(value.subarray(offset, payloadEnd)),
    sourceMimeType,
    bundleBytes: Uint8Array.from(value),
  } as unknown as
    | ParsedBinaryBundle
    | ParsedBinaryBundleV2
    | ParsedBinaryBundleV3
    | ParsedBinaryBundleV4
    | ParsedBinaryBundleV5
    | ParsedBinaryBundleV6;
};

const readBinaryBundle = (value: Uint8Array): ParsedBinaryBundle =>
  readBinaryBundleWithManifest(value, copyManifestStructure) as ParsedBinaryBundle;

const readBinaryBundleV2 = (value: Uint8Array): ParsedBinaryBundleV2 =>
  readBinaryBundleWithManifest(value, copyManifestV2Structure) as ParsedBinaryBundleV2;

const readBinaryBundleV3 = (value: Uint8Array): ParsedBinaryBundleV3 =>
  readBinaryBundleWithManifest(value, copyManifestV3Structure) as ParsedBinaryBundleV3;

const readBinaryBundleV4 = (value: Uint8Array): ParsedBinaryBundleV4 =>
  readBinaryBundleWithManifest(value, copyManifestV4Structure) as ParsedBinaryBundleV4;

const readBinaryBundleV5 = (value: Uint8Array): ParsedBinaryBundleV5 =>
  readBinaryBundleWithManifest(value, copyManifestV5Structure) as ParsedBinaryBundleV5;

const readBinaryBundleV6 = (value: Uint8Array): ParsedBinaryBundleV6 =>
  readBinaryBundleWithManifest(value, copyManifestV6Structure) as ParsedBinaryBundleV6;

export const isImageVcBundleBytes = (value: Uint8Array): boolean =>
  value.byteLength >= bundleMagic.byteLength &&
  bundleMagic.every((byte, index) => value[index] === byte);

export const identifyMigratableImageVcBundleProjectVersion = (
  value: Uint8Array,
): 2 | 3 | 4 | 5 | 6 => {
  if (!isImageVcBundleBytes(value)) {
    throw new Error('Migration input is not an IMAGEVCB bundle.');
  }
  try {
    readBinaryBundleV2(value);
    return 2;
  } catch (v2Error) {
    try {
      readBinaryBundleV3(value);
      return 3;
    } catch (v3Error) {
      try {
        readBinaryBundleV4(value);
        return 4;
      } catch (v4Error) {
        try {
          readBinaryBundleV5(value);
          return 5;
        } catch (v5Error) {
          try {
            readBinaryBundleV6(value);
            return 6;
          } catch (v6Error) {
            throw new Error(
              'The ImageVC bundle is not a supported project-v2, project-v3, project-v4, project-v5, or project-v6 bundle.',
              { cause: { v2Error, v3Error, v4Error, v5Error, v6Error } },
            );
          }
        }
      }
    }
  }
};

export const parseImageVcBundleBytes = async (
  bytes: Uint8Array,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ParsedImageVcBundle> => {
  const parsedBinary = readBinaryBundle(bytes);
  await verifySourceHash(parsedBinary.sourceBytes, parsedBinary.manifest.source.hash);
  const sourceDataUrl = encodeCanonicalSourceDataUrl(
    parsedBinary.sourceBytes,
    parsedBinary.sourceMimeType,
  );
  const verifiedProject = await createVerifiedProjectFile(
    projectInputFromManifest(parsedBinary.manifest, sourceDataUrl),
    dependencies,
  );
  const normalizedManifest = buildManifest(
    verifiedProject,
    parsedBinary.sourceBytes,
    parsedBinary.sourceMimeType,
  );
  if (canonicalManifest(normalizedManifest) !== parsedBinary.manifestText) {
    throw new Error(
      'The ImageVC bundle manifest does not match the fully validated project and source contracts.',
    );
  }
  const verifiedProjectText = serializeVerifiedProjectFile(verifiedProject);
  const parsedProject = await parseVerifiedProjectFile(verifiedProjectText, dependencies);
  if (serializeVerifiedProjectFile(parsedProject) !== verifiedProjectText) {
    throw new Error('The reconstructed verified project is not byte-stable after validation.');
  }
  const canonicalBundleBytes = encodeValidatedBundle(normalizedManifest, parsedBinary.sourceBytes);
  if (!bytesEqual(canonicalBundleBytes, parsedBinary.bundleBytes)) {
    throw new Error('The ImageVC bundle bytes are not in the deterministic version-1 encoding.');
  }

  const manifestProjectCopy = copyVerifiedProject(parsedProject);
  const returnedManifest = buildManifest(
    manifestProjectCopy,
    parsedBinary.sourceBytes,
    parsedBinary.sourceMimeType,
  );
  return {
    manifest: returnedManifest,
    sourceBytes: Uint8Array.from(parsedBinary.sourceBytes),
    sourceMimeType: parsedBinary.sourceMimeType,
    parsedProject: copyParsedVerifiedProject(parsedProject),
    verifiedProject: copyVerifiedProject(parsedProject),
    verifiedProjectText,
    imageInfo: { ...parsedProject.imageInfo },
    bundleBytes: Uint8Array.from(parsedBinary.bundleBytes),
  };
};

export const parseImageVcBundle = (
  bytes: Uint8Array,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ParsedImageVcBundle> => parseImageVcBundleBytes(bytes, dependencies);

export const IMAGEVC_BUNDLE_V2_MIGRATION_REPORT_FORMAT = 'imagevc-bundle-migration-report' as const;
export const IMAGEVC_BUNDLE_V2_MIGRATION_REPORT_VERSION = 1 as const;
export const IMAGEVC_BUNDLE_V2_MIGRATION_CONTRACT = 'imagevc-bundle-project-v2-to-v7' as const;

export interface ImageVcBundleV2MigrationReport {
  format: typeof IMAGEVC_BUNDLE_V2_MIGRATION_REPORT_FORMAT;
  version: typeof IMAGEVC_BUNDLE_V2_MIGRATION_REPORT_VERSION;
  contract: typeof IMAGEVC_BUNDLE_V2_MIGRATION_CONTRACT;
  containerVersion: typeof IMAGEVC_BUNDLE_VERSION;
  sourceHash: SourceHash;
  sourceByteLength: number;
  sourceMimeType: SourceMimeType;
  projectMigrationContract: typeof VERIFIED_PROJECT_V2_MIGRATION_CONTRACT;
  projectMigration: VerifiedProjectV2MigrationReport;
}

export interface ImageVcBundleV2MigrationResult {
  bundleBytes: Uint8Array;
  verifiedProjectText: string;
  parsedProject: ParsedVerifiedImageProjectFile;
  imageInfo: ImageInfo;
  report: ImageVcBundleV2MigrationReport;
  reportText: string;
}

export const migrateImageVcBundleV2 = async (
  bytes: Uint8Array,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ImageVcBundleV2MigrationResult> => {
  const legacy = readBinaryBundleV2(bytes);
  await verifySourceHash(legacy.sourceBytes, legacy.manifest.source.hash);
  const sourceDataUrl = encodeCanonicalSourceDataUrl(legacy.sourceBytes, legacy.sourceMimeType);
  const projectV2Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 2,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 1,
    rendererSemanticsVersion: 'imagevc-rgba-v1',
    sourceName: legacy.manifest.sourceName,
    sourceDataUrl,
    sourceHash: legacy.manifest.source.hash,
    repository: legacy.manifest.repository,
    workingEdits: legacy.manifest.workingEdits,
    ...(legacy.manifest.pendingMerge ? { pendingMerge: legacy.manifest.pendingMerge } : {}),
  } as CanonicalObject);
  const projectMigration = await migrateVerifiedProjectV2(projectV2Text, dependencies);
  const bundleBytes = await createImageVcBundleBytes(projectMigration.parsedProject, dependencies);
  const parsed = await parseImageVcBundleBytes(bundleBytes, dependencies);
  const reserialized = await createImageVcBundleBytes(parsed.parsedProject, dependencies);
  if (!bytesEqual(bundleBytes, reserialized)) {
    throw new Error('Migrated project-v2 bundle is not byte-stable after parse validation.');
  }
  const report: ImageVcBundleV2MigrationReport = {
    format: IMAGEVC_BUNDLE_V2_MIGRATION_REPORT_FORMAT,
    version: IMAGEVC_BUNDLE_V2_MIGRATION_REPORT_VERSION,
    contract: IMAGEVC_BUNDLE_V2_MIGRATION_CONTRACT,
    containerVersion: IMAGEVC_BUNDLE_VERSION,
    sourceHash: legacy.manifest.source.hash,
    sourceByteLength: legacy.sourceBytes.byteLength,
    sourceMimeType: legacy.sourceMimeType,
    projectMigrationContract: VERIFIED_PROJECT_V2_MIGRATION_CONTRACT,
    projectMigration: projectMigration.report,
  };
  return {
    bundleBytes: Uint8Array.from(parsed.bundleBytes),
    verifiedProjectText: parsed.verifiedProjectText,
    parsedProject: copyParsedVerifiedProject(parsed.parsedProject),
    imageInfo: { ...parsed.imageInfo },
    report,
    reportText: canonical(report as unknown as CanonicalObject),
  };
};

export const IMAGEVC_BUNDLE_V3_MIGRATION_REPORT_FORMAT = 'imagevc-bundle-migration-report' as const;
export const IMAGEVC_BUNDLE_V3_MIGRATION_REPORT_VERSION = 1 as const;
export const IMAGEVC_BUNDLE_V3_MIGRATION_CONTRACT = 'imagevc-bundle-project-v3-to-v7' as const;

export interface ImageVcBundleV3MigrationReport {
  format: typeof IMAGEVC_BUNDLE_V3_MIGRATION_REPORT_FORMAT;
  version: typeof IMAGEVC_BUNDLE_V3_MIGRATION_REPORT_VERSION;
  contract: typeof IMAGEVC_BUNDLE_V3_MIGRATION_CONTRACT;
  containerVersion: typeof IMAGEVC_BUNDLE_VERSION;
  sourceHash: SourceHash;
  sourceByteLength: number;
  sourceMimeType: SourceMimeType;
  projectMigrationContract: typeof VERIFIED_PROJECT_V3_MIGRATION_CONTRACT;
  projectMigration: VerifiedProjectV3MigrationReport;
}

export interface ImageVcBundleV3MigrationResult {
  bundleBytes: Uint8Array;
  verifiedProjectText: string;
  parsedProject: ParsedVerifiedImageProjectFile;
  imageInfo: ImageInfo;
  report: ImageVcBundleV3MigrationReport;
  reportText: string;
}

export const migrateImageVcBundleV3 = async (
  bytes: Uint8Array,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ImageVcBundleV3MigrationResult> => {
  const legacy = readBinaryBundleV3(bytes);
  await verifySourceHash(legacy.sourceBytes, legacy.manifest.source.hash);
  const sourceDataUrl = encodeCanonicalSourceDataUrl(legacy.sourceBytes, legacy.sourceMimeType);
  const projectV3Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 3,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 2,
    rendererSemanticsVersion: 'imagevc-rgba-v2',
    sourceName: legacy.manifest.sourceName,
    sourceDataUrl,
    sourceHash: legacy.manifest.source.hash,
    repository: legacy.manifest.repository,
    workingEdits: legacy.manifest.workingEdits,
    ...(legacy.manifest.pendingMerge ? { pendingMerge: legacy.manifest.pendingMerge } : {}),
  } as CanonicalObject);
  const projectMigration = await migrateVerifiedProjectV3(projectV3Text, dependencies);
  const bundleBytes = await createImageVcBundleBytes(projectMigration.parsedProject, dependencies);
  const parsed = await parseImageVcBundleBytes(bundleBytes, dependencies);
  const reserialized = await createImageVcBundleBytes(parsed.parsedProject, dependencies);
  if (!bytesEqual(bundleBytes, reserialized)) {
    throw new Error('Migrated project-v3 bundle is not byte-stable after parse validation.');
  }
  const report: ImageVcBundleV3MigrationReport = {
    format: IMAGEVC_BUNDLE_V3_MIGRATION_REPORT_FORMAT,
    version: IMAGEVC_BUNDLE_V3_MIGRATION_REPORT_VERSION,
    contract: IMAGEVC_BUNDLE_V3_MIGRATION_CONTRACT,
    containerVersion: IMAGEVC_BUNDLE_VERSION,
    sourceHash: legacy.manifest.source.hash,
    sourceByteLength: legacy.sourceBytes.byteLength,
    sourceMimeType: legacy.sourceMimeType,
    projectMigrationContract: VERIFIED_PROJECT_V3_MIGRATION_CONTRACT,
    projectMigration: projectMigration.report,
  };
  return {
    bundleBytes: Uint8Array.from(parsed.bundleBytes),
    verifiedProjectText: parsed.verifiedProjectText,
    parsedProject: copyParsedVerifiedProject(parsed.parsedProject),
    imageInfo: { ...parsed.imageInfo },
    report,
    reportText: canonical(report as unknown as CanonicalObject),
  };
};

export const IMAGEVC_BUNDLE_V4_MIGRATION_REPORT_FORMAT = 'imagevc-bundle-migration-report' as const;
export const IMAGEVC_BUNDLE_V4_MIGRATION_REPORT_VERSION = 1 as const;
export const IMAGEVC_BUNDLE_V4_MIGRATION_CONTRACT = 'imagevc-bundle-project-v4-to-v7' as const;

export interface ImageVcBundleV4MigrationReport {
  format: typeof IMAGEVC_BUNDLE_V4_MIGRATION_REPORT_FORMAT;
  version: typeof IMAGEVC_BUNDLE_V4_MIGRATION_REPORT_VERSION;
  contract: typeof IMAGEVC_BUNDLE_V4_MIGRATION_CONTRACT;
  containerVersion: typeof IMAGEVC_BUNDLE_VERSION;
  sourceHash: SourceHash;
  sourceByteLength: number;
  sourceMimeType: SourceMimeType;
  projectMigrationContract: typeof VERIFIED_PROJECT_V4_MIGRATION_CONTRACT;
  projectMigration: VerifiedProjectV4MigrationReport;
}

export interface ImageVcBundleV4MigrationResult {
  bundleBytes: Uint8Array;
  verifiedProjectText: string;
  parsedProject: ParsedVerifiedImageProjectFile;
  imageInfo: ImageInfo;
  report: ImageVcBundleV4MigrationReport;
  reportText: string;
}

export const migrateImageVcBundleV4 = async (
  bytes: Uint8Array,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ImageVcBundleV4MigrationResult> => {
  const legacy = readBinaryBundleV4(bytes);
  await verifySourceHash(legacy.sourceBytes, legacy.manifest.source.hash);
  const sourceDataUrl = encodeCanonicalSourceDataUrl(legacy.sourceBytes, legacy.sourceMimeType);
  const projectV4Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 4,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 3,
    rendererSemanticsVersion: 'imagevc-rgba-v3',
    sourceName: legacy.manifest.sourceName,
    sourceDataUrl,
    sourceHash: legacy.manifest.source.hash,
    repository: legacy.manifest.repository,
    workingEdits: legacy.manifest.workingEdits,
    ...(legacy.manifest.pendingMerge ? { pendingMerge: legacy.manifest.pendingMerge } : {}),
  } as CanonicalObject);
  const projectMigration = await migrateVerifiedProjectV4(projectV4Text, dependencies);
  const bundleBytes = await createImageVcBundleBytes(projectMigration.parsedProject, dependencies);
  const parsed = await parseImageVcBundleBytes(bundleBytes, dependencies);
  const reserialized = await createImageVcBundleBytes(parsed.parsedProject, dependencies);
  if (!bytesEqual(bundleBytes, reserialized)) {
    throw new Error('Migrated project-v4 bundle is not byte-stable after parse validation.');
  }
  const report: ImageVcBundleV4MigrationReport = {
    format: IMAGEVC_BUNDLE_V4_MIGRATION_REPORT_FORMAT,
    version: IMAGEVC_BUNDLE_V4_MIGRATION_REPORT_VERSION,
    contract: IMAGEVC_BUNDLE_V4_MIGRATION_CONTRACT,
    containerVersion: IMAGEVC_BUNDLE_VERSION,
    sourceHash: legacy.manifest.source.hash,
    sourceByteLength: legacy.sourceBytes.byteLength,
    sourceMimeType: legacy.sourceMimeType,
    projectMigrationContract: VERIFIED_PROJECT_V4_MIGRATION_CONTRACT,
    projectMigration: projectMigration.report,
  };
  return {
    bundleBytes: Uint8Array.from(parsed.bundleBytes),
    verifiedProjectText: parsed.verifiedProjectText,
    parsedProject: copyParsedVerifiedProject(parsed.parsedProject),
    imageInfo: { ...parsed.imageInfo },
    report,
    reportText: canonical(report as unknown as CanonicalObject),
  };
};

export const IMAGEVC_BUNDLE_V5_MIGRATION_REPORT_FORMAT = 'imagevc-bundle-migration-report' as const;
export const IMAGEVC_BUNDLE_V5_MIGRATION_REPORT_VERSION = 1 as const;
export const IMAGEVC_BUNDLE_V5_MIGRATION_CONTRACT = 'imagevc-bundle-project-v5-to-v7' as const;

export interface ImageVcBundleV5MigrationReport {
  format: typeof IMAGEVC_BUNDLE_V5_MIGRATION_REPORT_FORMAT;
  version: typeof IMAGEVC_BUNDLE_V5_MIGRATION_REPORT_VERSION;
  contract: typeof IMAGEVC_BUNDLE_V5_MIGRATION_CONTRACT;
  containerVersion: typeof IMAGEVC_BUNDLE_VERSION;
  sourceHash: SourceHash;
  sourceByteLength: number;
  sourceMimeType: SourceMimeType;
  projectMigrationContract: typeof VERIFIED_PROJECT_V5_MIGRATION_CONTRACT;
  projectMigration: VerifiedProjectV5MigrationReport;
}

export interface ImageVcBundleV5MigrationResult {
  bundleBytes: Uint8Array;
  verifiedProjectText: string;
  parsedProject: ParsedVerifiedImageProjectFile;
  imageInfo: ImageInfo;
  report: ImageVcBundleV5MigrationReport;
  reportText: string;
}

export const migrateImageVcBundleV5 = async (
  bytes: Uint8Array,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ImageVcBundleV5MigrationResult> => {
  const legacy = readBinaryBundleV5(bytes);
  await verifySourceHash(legacy.sourceBytes, legacy.manifest.source.hash);
  const sourceDataUrl = encodeCanonicalSourceDataUrl(legacy.sourceBytes, legacy.sourceMimeType);
  const projectV5Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 5,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 4,
    rendererSemanticsVersion: 'imagevc-rgba-v4',
    sourceName: legacy.manifest.sourceName,
    sourceDataUrl,
    sourceHash: legacy.manifest.source.hash,
    repository: legacy.manifest.repository,
    workingEdits: legacy.manifest.workingEdits,
    ...(legacy.manifest.pendingMerge ? { pendingMerge: legacy.manifest.pendingMerge } : {}),
  } as CanonicalObject);
  const projectMigration = await migrateVerifiedProjectV5(projectV5Text, dependencies);
  const bundleBytes = await createImageVcBundleBytes(projectMigration.parsedProject, dependencies);
  const parsed = await parseImageVcBundleBytes(bundleBytes, dependencies);
  const reserialized = await createImageVcBundleBytes(parsed.parsedProject, dependencies);
  if (!bytesEqual(bundleBytes, reserialized)) {
    throw new Error('Migrated project-v5 bundle is not byte-stable after parse validation.');
  }
  const report: ImageVcBundleV5MigrationReport = {
    format: IMAGEVC_BUNDLE_V5_MIGRATION_REPORT_FORMAT,
    version: IMAGEVC_BUNDLE_V5_MIGRATION_REPORT_VERSION,
    contract: IMAGEVC_BUNDLE_V5_MIGRATION_CONTRACT,
    containerVersion: IMAGEVC_BUNDLE_VERSION,
    sourceHash: legacy.manifest.source.hash,
    sourceByteLength: legacy.sourceBytes.byteLength,
    sourceMimeType: legacy.sourceMimeType,
    projectMigrationContract: VERIFIED_PROJECT_V5_MIGRATION_CONTRACT,
    projectMigration: projectMigration.report,
  };
  return {
    bundleBytes: Uint8Array.from(parsed.bundleBytes),
    verifiedProjectText: parsed.verifiedProjectText,
    parsedProject: copyParsedVerifiedProject(parsed.parsedProject),
    imageInfo: { ...parsed.imageInfo },
    report,
    reportText: canonical(report as unknown as CanonicalObject),
  };
};

export const IMAGEVC_BUNDLE_V6_MIGRATION_REPORT_FORMAT = 'imagevc-bundle-migration-report' as const;
export const IMAGEVC_BUNDLE_V6_MIGRATION_REPORT_VERSION = 1 as const;
export const IMAGEVC_BUNDLE_V6_MIGRATION_CONTRACT = 'imagevc-bundle-project-v6-to-v7' as const;

export interface ImageVcBundleV6MigrationReport {
  format: typeof IMAGEVC_BUNDLE_V6_MIGRATION_REPORT_FORMAT;
  version: typeof IMAGEVC_BUNDLE_V6_MIGRATION_REPORT_VERSION;
  contract: typeof IMAGEVC_BUNDLE_V6_MIGRATION_CONTRACT;
  containerVersion: typeof IMAGEVC_BUNDLE_VERSION;
  sourceHash: SourceHash;
  sourceByteLength: number;
  sourceMimeType: SourceMimeType;
  projectMigrationContract: typeof VERIFIED_PROJECT_V6_MIGRATION_CONTRACT;
  projectMigration: VerifiedProjectV6MigrationReport;
}

export interface ImageVcBundleV6MigrationResult {
  bundleBytes: Uint8Array;
  verifiedProjectText: string;
  parsedProject: ParsedVerifiedImageProjectFile;
  imageInfo: ImageInfo;
  report: ImageVcBundleV6MigrationReport;
  reportText: string;
}

export const migrateImageVcBundleV6 = async (
  bytes: Uint8Array,
  dependencies: ImageVcBundleCodecDependencies = {},
): Promise<ImageVcBundleV6MigrationResult> => {
  const legacy = readBinaryBundleV6(bytes);
  await verifySourceHash(legacy.sourceBytes, legacy.manifest.source.hash);
  const sourceDataUrl = encodeCanonicalSourceDataUrl(legacy.sourceBytes, legacy.sourceMimeType);
  const projectV6Text = canonical({
    format: VERIFIED_PROJECT_FORMAT,
    version: 6,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: 4,
    rendererSemanticsVersion: 'imagevc-rgba-v4',
    sourceName: legacy.manifest.sourceName,
    sourceDataUrl,
    sourceHash: legacy.manifest.source.hash,
    repository: legacy.manifest.repository,
    workingEdits: legacy.manifest.workingEdits,
    stashes: legacy.manifest.stashes,
    ...(legacy.manifest.pendingMerge ? { pendingMerge: legacy.manifest.pendingMerge } : {}),
    ...(legacy.manifest.pendingPatch ? { pendingPatch: legacy.manifest.pendingPatch } : {}),
  } as CanonicalObject);
  const projectMigration = await migrateVerifiedProjectV6(projectV6Text, dependencies);
  const bundleBytes = await createImageVcBundleBytes(projectMigration.parsedProject, dependencies);
  const parsed = await parseImageVcBundleBytes(bundleBytes, dependencies);
  const reserialized = await createImageVcBundleBytes(parsed.parsedProject, dependencies);
  if (!bytesEqual(bundleBytes, reserialized)) {
    throw new Error('Migrated project-v6 bundle is not byte-stable after parse validation.');
  }
  const report: ImageVcBundleV6MigrationReport = {
    format: IMAGEVC_BUNDLE_V6_MIGRATION_REPORT_FORMAT,
    version: IMAGEVC_BUNDLE_V6_MIGRATION_REPORT_VERSION,
    contract: IMAGEVC_BUNDLE_V6_MIGRATION_CONTRACT,
    containerVersion: IMAGEVC_BUNDLE_VERSION,
    sourceHash: legacy.manifest.source.hash,
    sourceByteLength: legacy.sourceBytes.byteLength,
    sourceMimeType: legacy.sourceMimeType,
    projectMigrationContract: VERIFIED_PROJECT_V6_MIGRATION_CONTRACT,
    projectMigration: projectMigration.report,
  };
  return {
    bundleBytes: Uint8Array.from(parsed.bundleBytes),
    verifiedProjectText: parsed.verifiedProjectText,
    parsedProject: copyParsedVerifiedProject(parsed.parsedProject),
    imageInfo: { ...parsed.imageInfo },
    report,
    reportText: canonical(report as unknown as CanonicalObject),
  };
};

export const imageVcBundleFilename = (sourceName: string): string =>
  verifiedProjectFilename(sourceName).replace(/\.imagevc\.v7\.json$/, '.imagevc');

export const imageVcBundleV2MigrationReportFilename = (sourceName: string): string =>
  imageVcBundleFilename(sourceName).replace(/\.imagevc$/, '.v2-to-v7.migration.json');

export const imageVcBundleV3MigrationReportFilename = (sourceName: string): string =>
  imageVcBundleFilename(sourceName).replace(/\.imagevc$/, '.v3-to-v7.migration.json');

export const imageVcBundleV4MigrationReportFilename = (sourceName: string): string =>
  imageVcBundleFilename(sourceName).replace(/\.imagevc$/, '.v4-to-v7.migration.json');

export const imageVcBundleV5MigrationReportFilename = (sourceName: string): string =>
  imageVcBundleFilename(sourceName).replace(/\.imagevc$/, '.v5-to-v7.migration.json');

export const imageVcBundleV6MigrationReportFilename = (sourceName: string): string =>
  imageVcBundleFilename(sourceName).replace(/\.imagevc$/, '.v6-to-v7.migration.json');
