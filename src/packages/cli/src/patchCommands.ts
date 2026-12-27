import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  invertImageVcEditPatch,
  previewImageVcEditPatch,
  serializeCanonicalImageVcEditPatch,
  verifyImageVcEditPatch,
  verifyImageVcEditPatchV4,
  type ImageVcEditPatch,
} from '@imagevc/engine';

export const CLI_MAX_EDIT_PATCH_BYTES = 1024 * 1024;

const readBoundedPatchText = async (inputPath: string): Promise<string> => {
  const info = await stat(inputPath);
  if (!info.isFile()) throw new Error('The patch input must be a regular file.');
  if (info.size > CLI_MAX_EDIT_PATCH_BYTES) {
    throw new Error('The ImageVC edit patch exceeds the supported 1 MiB limit.');
  }
  const bytes = await readFile(inputPath);
  if (bytes.byteLength > CLI_MAX_EDIT_PATCH_BYTES) {
    throw new Error('The ImageVC edit patch exceeds the supported 1 MiB limit.');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
};

export const readVerifiedPatchFile = async (inputPath: string): Promise<ImageVcEditPatch> => {
  const text = await readBoundedPatchText(inputPath);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error('The ImageVC edit patch is not valid JSON.', { cause });
  }
  try {
    return await verifyImageVcEditPatch(value);
  } catch (currentError) {
    try {
      await verifyImageVcEditPatchV4(value);
    } catch {
      throw currentError;
    }
    throw new Error(
      'This is a valid schema-4 ImageVC edit patch. Use the editor `Import edit patch` action, ' +
        'or call the explicit engine migrateImageVcEditPatchV4ToV5() boundary before CLI verify or invert.',
    );
  }
};

export const describeVerifiedPatch = (patch: ImageVcEditPatch) => {
  const preview = previewImageVcEditPatch(patch, patch.baseEdits);
  return {
    patchId: patch.patchId,
    sourceHash: patch.sourceHash,
    contracts: {
      patchVersion: patch.version,
      patchIdentityVersion: patch.identityVersion,
      repositoryVersion: patch.repositoryVersion,
      revisionIdentityVersion: patch.revisionIdentityVersion,
      editSchemaVersion: patch.editSchemaVersion,
      rendererSemanticsVersion: patch.rendererSemanticsVersion,
    },
    origin: { ...patch.origin },
    changedGroups: {
      scalars: preview.scalarDifferences.map((difference) => difference.key),
      crop: preview.cropDifference !== null,
      resize: preview.resizeDifference !== null,
      levels: preview.levelsDifference !== null,
      channelGains: preview.channelGainsDifference !== null,
      count: preview.changeCount,
    },
  };
};

export const verifyPatchCommand = async (inputPath: string): Promise<Record<string, unknown>> => {
  const patch = await readVerifiedPatchFile(inputPath);
  return { input: inputPath, valid: true, ...describeVerifiedPatch(patch) };
};

export const invertPatchCommand = async (
  inputPath: string,
  outputPath: string,
): Promise<Record<string, unknown>> => {
  const original = await readVerifiedPatchFile(inputPath);
  const inverted = await invertImageVcEditPatch(original);
  const changedGroups = describeVerifiedPatch(inverted).changedGroups;
  const text = serializeCanonicalImageVcEditPatch(inverted);
  if (new TextEncoder().encode(text).byteLength > CLI_MAX_EDIT_PATCH_BYTES) {
    throw new Error('The inverted ImageVC edit patch exceeds the supported 1 MiB limit.');
  }
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, text, 'utf8');
  return {
    input: inputPath,
    output: outputPath,
    originalPatchId: original.patchId,
    invertedPatchId: inverted.patchId,
    sourceHash: inverted.sourceHash,
    changedGroups,
  };
};
