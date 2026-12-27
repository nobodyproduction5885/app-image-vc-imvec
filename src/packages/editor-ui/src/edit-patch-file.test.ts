import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_EDITS,
  EDIT_SCHEMA_VERSION,
  IMAGEVC_EDIT_PATCH_FORMAT,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
  IMAGEVC_EDIT_PATCH_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  createImageVcEditPatch,
  computeImageVcEditPatchIdV4,
  IMAGEVC_EDIT_PATCH_FORMAT_V4,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4,
  IMAGEVC_EDIT_PATCH_VERSION_V4,
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION_V4,
  VERIFIED_REPOSITORY_VERSION_V4,
} from './verified-editor-model';
import {
  MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES,
  imageVcEditPatchFilename,
  parseImageVcEditPatchFile,
  parseOrMigrateImageVcEditPatchFile,
  readImageVcEditPatchBrowserFile,
  serializeImageVcEditPatchFile,
  validateImageVcEditPatchFileSize,
} from './edit-patch-file';

const patch = () =>
  createImageVcEditPatch({
    format: IMAGEVC_EDIT_PATCH_FORMAT,
    version: IMAGEVC_EDIT_PATCH_VERSION,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
    sourceHash: `sha256:${'5'.repeat(64)}`,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    revisionIdentityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits: { ...DEFAULT_EDITS },
    targetEdits: { ...DEFAULT_EDITS, brightness: 120 },
    origin: {
      kind: 'imported',
      revisionId: null,
      parentRevisionId: null,
      snapshotId: null,
      message: 'Portable brightness',
      createdAt: '2026-08-11T15:00:00.000Z',
      invertedFromPatchId: null,
    },
  });

describe('browser edit patch file envelope', () => {
  it('validates browser file envelopes before text decoding', () => {
    expect(validateImageVcEditPatchFileSize(1)).toBe(1);
    expect(validateImageVcEditPatchFileSize(MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES)).toBe(
      MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES,
    );
    for (const size of [
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
      MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES + 1,
    ]) {
      expect(() => validateImageVcEditPatchFileSize(size)).toThrow(/between 1 byte and 1 MiB/i);
    }
  });

  it('rejects an oversized browser file without reading it', async () => {
    const text = vi.fn(async () => '{}');

    await expect(
      readImageVcEditPatchBrowserFile({
        size: MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES + 1,
        text,
      }),
    ).rejects.toThrow(/between 1 byte and 1 MiB/i);
    expect(text).not.toHaveBeenCalled();
  });

  it('rejects a zero-byte browser file without reading it', async () => {
    const text = vi.fn(async () => 'x');
    const file = { size: 0, text };

    await expect(readImageVcEditPatchBrowserFile(file)).rejects.toThrow(
      /between 1 byte and 1 MiB/i,
    );
    expect(text).not.toHaveBeenCalled();
    expect(file.size).toBe(0);
  });

  it('accepts exact 1-byte and 1 MiB browser envelopes', async () => {
    const oneByteText = vi.fn(async () => 'x');
    const maximumText = vi.fn(async () => 'x'.repeat(MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES));

    await expect(readImageVcEditPatchBrowserFile({ size: 1, text: oneByteText })).resolves.toBe(
      'x',
    );
    await expect(
      readImageVcEditPatchBrowserFile({
        size: MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES,
        text: maximumText,
      }),
    ).resolves.toHaveLength(MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES);
    expect(oneByteText).toHaveBeenCalledOnce();
    expect(maximumText).toHaveBeenCalledOnce();
  });

  it('reads a browser file after accepting its envelope', async () => {
    const text = vi.fn(async () => '{}');

    await expect(readImageVcEditPatchBrowserFile({ size: 2, text })).resolves.toBe('{}');
    expect(text).toHaveBeenCalledOnce();
  });
});

describe('portable edit patch codec', () => {
  it('migrates a verified schema-4 patch into non-applied schema-5 review input', async () => {
    const {
      levelsEnabled: _levels,
      inputBlack: _inputBlack,
      inputWhite: _inputWhite,
      outputBlack: _outputBlack,
      outputWhite: _outputWhite,
      channelGainsEnabled: _gains,
      redGain: _red,
      greenGain: _green,
      blueGain: _blue,
      ...baseEdits
    } = DEFAULT_EDITS;
    const payload = {
      format: IMAGEVC_EDIT_PATCH_FORMAT_V4,
      version: IMAGEVC_EDIT_PATCH_VERSION_V4,
      identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4,
      sourceHash: `sha256:${'5'.repeat(64)}`,
      repositoryVersion: VERIFIED_REPOSITORY_VERSION_V4,
      revisionIdentityVersion: REVISION_IDENTITY_VERSION_V4,
      editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
      baseEdits,
      targetEdits: { ...baseEdits, brightness: 120 },
      origin: {
        kind: 'imported' as const,
        revisionId: null,
        parentRevisionId: null,
        snapshotId: null,
        message: 'Portable brightness',
        createdAt: '2026-08-11T15:00:00.000Z',
        invertedFromPatchId: null,
      },
    };
    const oldPatchId = await computeImageVcEditPatchIdV4(payload);
    const parsed = await parseOrMigrateImageVcEditPatchFile(
      JSON.stringify({ ...payload, patchId: oldPatchId }),
    );

    expect(parsed.migration).toMatchObject({ oldPatchId });
    expect(parsed.patch.patchId).not.toBe(oldPatchId);
    expect(parsed.patch.baseEdits).toMatchObject({
      levelsEnabled: 0,
      inputBlack: 0,
      inputWhite: 255,
      outputBlack: 0,
      outputWhite: 255,
      channelGainsEnabled: 0,
      redGain: 100,
      greenGain: 100,
      blueGain: 100,
    });
    await expect(
      parseImageVcEditPatchFile(serializeImageVcEditPatchFile(parsed.patch)),
    ).resolves.toEqual(parsed.patch);
  });

  it('serializes canonical byte-identical JSON and reparses defensively', async () => {
    const value = await patch();
    const first = serializeImageVcEditPatchFile(value);
    const second = serializeImageVcEditPatchFile(value);
    expect(second).toBe(first);
    expect(first.endsWith('\n')).toBe(false);
    expect(first).not.toMatch(/sourceBytes|sourceDataUrl|tenantId|apiKey|filesystem/);
    const parsed = await parseImageVcEditPatchFile(first);
    expect(parsed).toEqual(value);
    parsed.targetEdits.brightness = 80;
    expect(value.targetEdits.brightness).toBe(120);
  });

  it('rejects size, malformed JSON, extra fields, and identity mismatch', async () => {
    await expect(
      parseImageVcEditPatchFile('x'.repeat(MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES + 1)),
    ).rejects.toThrow(/1 MiB/i);
    await expect(parseImageVcEditPatchFile('{')).rejects.toThrow(/valid JSON/i);
    const value = await patch();
    await expect(
      parseImageVcEditPatchFile(JSON.stringify({ ...value, extra: true })),
    ).rejects.toThrow(/fields/i);
    await expect(
      parseImageVcEditPatchFile(
        JSON.stringify({ ...value, targetEdits: { ...value.targetEdits, hue: 1 } }),
      ),
    ).rejects.toThrow(/identity mismatch/i);
    expect(imageVcEditPatchFilename(value)).toMatch(
      /portable-brightness-[0-9a-f]{16}\.imagevc\.patch\.v1\.json/i,
    );
  });

  it('retains the post-read UTF-8 byte limit and reports malformed JSON after reading', async () => {
    const multibyte = 'é'.repeat(MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES / 2 + 1);
    expect(multibyte.length).toBeLessThanOrEqual(MAX_IMAGEVC_EDIT_PATCH_FILE_BYTES);
    await expect(parseImageVcEditPatchFile(multibyte)).rejects.toThrow(/1 MiB/i);

    const text = vi.fn(async () => '{');
    const file = { size: 1, text };
    const read = await readImageVcEditPatchBrowserFile(file);
    await expect(parseImageVcEditPatchFile(read)).rejects.toThrow(/valid JSON/i);
    expect(text).toHaveBeenCalledOnce();
    expect(file.size).toBe(1);
  });
});
