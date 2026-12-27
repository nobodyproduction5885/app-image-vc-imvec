import {
  IMAGEVC_EDIT_PATCH_FORMAT,
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  migrateImageVcEditPatchV4ToV5,
  serializeCanonicalImageVcEditPatch,
  snapshotImageVcEditPatch,
  verifyImageVcEditPatch,
  type ImageVcEditPatch,
  type ImageVcEditPatchMigrationV4ToV5Result,
  type VerifiedRepositoryDependencies,
} from './verified-editor-model';

export const IMAGEVC_EDIT_PATCH_FILE_EXTENSION = '.imagevc.patch.v1.json' as const;
export const MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES = 1024 * 1024;

export const validateImageVcEditPatchFileSize = (size: unknown): number => {
  if (
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES
  ) {
    throw new Error('The ImageVC edit patch file must be between 1 byte and 1 MiB.');
  }
  return size;
};

export interface ImageVcEditPatchBrowserFile {
  size: number;
  text(): Promise<string>;
}

export const readImageVcEditPatchBrowserFile = async (
  file: ImageVcEditPatchBrowserFile,
): Promise<string> => {
  validateImageVcEditPatchFileSize(file.size);
  return file.text();
};

const utf8ByteLength = (value: string): number => new TextEncoder().encode(value).byteLength;

export const parseImageVcEditPatchFile = async (
  text: string,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ImageVcEditPatch> => {
  if (typeof text !== 'string') throw new Error('ImageVC edit patch input must be text.');
  if (
    text.length > MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES ||
    utf8ByteLength(text) > MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES
  ) {
    throw new Error('The ImageVC edit patch exceeds the supported 1 MiB limit.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('The ImageVC edit patch is not valid JSON.', { cause });
  }
  return verifyImageVcEditPatch(value, dependencies);
};

export interface ParsedOrMigratedImageVcEditPatchFile {
  patch: ImageVcEditPatch;
  migration: ImageVcEditPatchMigrationV4ToV5Result | null;
}

const parseImageVcEditPatchJson = (text: string): unknown => {
  if (typeof text !== 'string') throw new Error('ImageVC edit patch input must be text.');
  if (
    text.length > MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES ||
    utf8ByteLength(text) > MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES
  ) {
    throw new Error('The ImageVC edit patch exceeds the supported 1 MiB limit.');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new Error('The ImageVC edit patch is not valid JSON.', { cause });
  }
};

export const parseOrMigrateImageVcEditPatchFile = async (
  text: string,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ParsedOrMigratedImageVcEditPatchFile> => {
  const value = parseImageVcEditPatchJson(text);
  if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Reflect.get(value, 'editSchemaVersion') === RESIZE_EDIT_SCHEMA_VERSION &&
    Reflect.get(value, 'rendererSemanticsVersion') === RESIZE_IMAGE_EDIT_SEMANTICS_VERSION
  ) {
    const migration = await migrateImageVcEditPatchV4ToV5(value, dependencies);
    return { patch: migration.patch, migration };
  }
  return { patch: await verifyImageVcEditPatch(value, dependencies), migration: null };
};

export const serializeImageVcEditPatchFile = (value: ImageVcEditPatch): string => {
  const text = serializeCanonicalImageVcEditPatch(value);
  if (utf8ByteLength(text) > MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES) {
    throw new Error('The ImageVC edit patch exceeds the supported 1 MiB limit.');
  }
  return text;
};

const safeStem = (value: string): string =>
  value
    .normalize('NFC')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

export const imageVcEditPatchFilename = (patch: ImageVcEditPatch): string => {
  const verifiedShape = snapshotImageVcEditPatch(patch);
  const originStem = verifiedShape.origin.message ? safeStem(verifiedShape.origin.message) : '';
  const digest = verifiedShape.patchId.slice('imagevc-patch-v1-sha256:'.length, -48);
  return `${originStem || 'edit-patch'}-${digest}${IMAGEVC_EDIT_PATCH_FILE_EXTENSION}`;
};

export const isImageVcEditPatchFilename = (filename: string): boolean =>
  filename.toLowerCase().endsWith(IMAGEVC_EDIT_PATCH_FILE_EXTENSION);

export const assertNotImageVcEditPatchForOrdinaryOpen = (filename: string): void => {
  if (isImageVcEditPatchFilename(filename)) {
    throw new Error(
      `Edit patches (${IMAGEVC_EDIT_PATCH_FORMAT}) must be opened with Import edit patch, not Open project or bundle.`,
    );
  }
};
