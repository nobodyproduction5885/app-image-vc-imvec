import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  EDIT_SCHEMA_VERSION,
  IMAGEVC_EDIT_PATCH_FORMAT,
  IMAGEVC_EDIT_PATCH_FORMAT_V4,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4,
  IMAGEVC_EDIT_PATCH_VERSION,
  IMAGEVC_EDIT_PATCH_VERSION_V4,
  IMAGE_EDIT_SEMANTICS_VERSION,
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  REVISION_IDENTITY_VERSION_V4,
  VERIFIED_REPOSITORY_VERSION,
  VERIFIED_REPOSITORY_VERSION_V4,
  computeImageVcEditPatchIdV4,
  createImageVcEditPatch,
  serializeCanonicalImageVcEditPatch,
  type EditSettings,
  type EditSettingsV4,
  type ImageVcEditPatchPayloadV4,
} from '@imagevc/engine';

import {
  CLI_MAX_EDIT_PATCH_BYTES,
  invertPatchCommand,
  readVerifiedPatchFile,
  verifyPatchCommand,
} from '../src/patchCommands.js';

let directory: string | null = null;
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = null;
});

const fixture = (targetOverrides: Partial<EditSettings> = { brightness: 120 }) =>
  createImageVcEditPatch({
    format: IMAGEVC_EDIT_PATCH_FORMAT,
    version: IMAGEVC_EDIT_PATCH_VERSION,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
    sourceHash: `sha256:${'8'.repeat(64)}`,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    revisionIdentityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits: { ...DEFAULT_EDITS },
    targetEdits: { ...DEFAULT_EDITS, ...targetOverrides },
    origin: {
      kind: 'imported',
      revisionId: null,
      parentRevisionId: null,
      snapshotId: null,
      message: null,
      createdAt: null,
      invertedFromPatchId: null,
    },
  });

const editsV4 = (overrides: Partial<EditSettingsV4> = {}): EditSettingsV4 => ({
  cropEnabled: 0,
  cropX: 0,
  cropY: 0,
  cropWidth: 0,
  cropHeight: 0,
  resizeEnabled: 0,
  resizeWidth: 0,
  resizeHeight: 0,
  rotationQuarterTurns: 0,
  flipHorizontal: 0,
  flipVertical: 0,
  brightness: 100,
  contrast: 100,
  saturation: 100,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  hue: 0,
  ...overrides,
});

const schemaV4Fixture = async () => {
  const payload: ImageVcEditPatchPayloadV4 = {
    format: IMAGEVC_EDIT_PATCH_FORMAT_V4,
    version: IMAGEVC_EDIT_PATCH_VERSION_V4,
    identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4,
    sourceHash: `sha256:${'9'.repeat(64)}`,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION_V4,
    revisionIdentityVersion: REVISION_IDENTITY_VERSION_V4,
    editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
    baseEdits: editsV4(),
    targetEdits: editsV4({ brightness: 120 }),
    origin: {
      kind: 'imported',
      revisionId: null,
      parentRevisionId: null,
      snapshotId: null,
      message: null,
      createdAt: null,
      invertedFromPatchId: null,
    },
  };
  return { ...payload, patchId: await computeImageVcEditPatchIdV4(payload) };
};

describe('CLI patch commands', () => {
  it('verifies and deterministically inverts a bounded patch without source bytes', async () => {
    directory = await mkdtemp(join(tmpdir(), 'imagevc-cli-patch-'));
    const input = join(directory, 'input.imagevc.patch.v1.json');
    const output = join(directory, 'output.imagevc.patch.v1.json');
    const patch = await fixture();
    const before = structuredClone(patch);
    await writeFile(input, serializeCanonicalImageVcEditPatch(patch));
    const verified = await verifyPatchCommand(input);
    expect(verified).toMatchObject({
      valid: true,
      patchId: patch.patchId,
      changedGroups: {
        scalars: ['brightness'],
        crop: false,
        resize: false,
        levels: false,
        channelGains: false,
        count: 1,
      },
    });
    const result = await invertPatchCommand(input, output);
    const inverted = await readVerifiedPatchFile(output);
    expect(result).toMatchObject({
      originalPatchId: patch.patchId,
      invertedPatchId: inverted.patchId,
      changedGroups: verified.changedGroups,
    });
    expect(inverted.baseEdits).toEqual(patch.targetEdits);
    expect(await readFile(output, 'utf8')).not.toMatch(/sourceBytes|sourceDataUrl/);
    expect(JSON.stringify({ verified, result })).not.toMatch(/sourceBytes|sourceDataUrl/);
    expect(patch).toEqual(before);
  });

  it.each([
    {
      label: 'no-op',
      overrides: {},
      groups: {
        scalars: [],
        crop: false,
        resize: false,
        levels: false,
        channelGains: false,
        count: 0,
      },
    },
    {
      label: 'levels',
      overrides: { levelsEnabled: 1, inputBlack: 12, inputWhite: 240 },
      groups: {
        scalars: [],
        crop: false,
        resize: false,
        levels: true,
        channelGains: false,
        count: 1,
      },
    },
    {
      label: 'channel gains',
      overrides: { channelGainsEnabled: 1, redGain: 125 },
      groups: {
        scalars: [],
        crop: false,
        resize: false,
        levels: false,
        channelGains: true,
        count: 1,
      },
    },
    {
      label: 'both tone groups',
      overrides: {
        levelsEnabled: 1,
        inputBlack: 12,
        inputWhite: 240,
        channelGainsEnabled: 1,
        redGain: 125,
      },
      groups: {
        scalars: [],
        crop: false,
        resize: false,
        levels: true,
        channelGains: true,
        count: 2,
      },
    },
    {
      label: 'scalar and levels',
      overrides: { brightness: 120, levelsEnabled: 1, inputBlack: 12, inputWhite: 240 },
      groups: {
        scalars: ['brightness'],
        crop: false,
        resize: false,
        levels: true,
        channelGains: false,
        count: 2,
      },
    },
    {
      label: 'all grouped changes',
      overrides: {
        brightness: 120,
        cropEnabled: 1,
        cropX: 1,
        cropY: 2,
        cropWidth: 4,
        cropHeight: 5,
        resizeEnabled: 1,
        resizeWidth: 8,
        resizeHeight: 6,
        levelsEnabled: 1,
        inputBlack: 12,
        inputWhite: 240,
        channelGainsEnabled: 1,
        redGain: 125,
      },
      groups: {
        scalars: ['brightness'],
        crop: true,
        resize: true,
        levels: true,
        channelGains: true,
        count: 5,
      },
    },
  ] as const)('reports $label symmetrically after inversion', async ({ overrides, groups }) => {
    directory = await mkdtemp(join(tmpdir(), 'imagevc-cli-patch-groups-'));
    const input = join(directory, 'input.imagevc.patch.v1.json');
    const output = join(directory, 'output.imagevc.patch.v1.json');
    const patch = await fixture(overrides);
    await writeFile(input, serializeCanonicalImageVcEditPatch(patch));

    const verified = await verifyPatchCommand(input);
    const inverted = await invertPatchCommand(input, output);
    expect(verified.changedGroups).toEqual(groups);
    expect(inverted.changedGroups).toEqual(groups);
  });

  it('rejects valid schema-4 input with bounded explicit-migration guidance and no output', async () => {
    directory = await mkdtemp(join(tmpdir(), 'imagevc-cli-patch-v4-'));
    const input = join(directory, 'input.imagevc.patch.v1.json');
    const output = join(directory, 'output.imagevc.patch.v1.json');
    await writeFile(input, JSON.stringify(await schemaV4Fixture()));

    await expect(verifyPatchCommand(input)).rejects.toThrow(
      /valid schema-4.*Import edit patch.*migrateImageVcEditPatchV4ToV5\(\)/i,
    );
    await expect(invertPatchCommand(input, output)).rejects.toThrow(
      /valid schema-4.*explicit engine.*before CLI verify or invert/i,
    );
    await expect(readFile(output, 'utf8')).rejects.toThrow();
  });

  it('rejects malformed and oversized input', async () => {
    directory = await mkdtemp(join(tmpdir(), 'imagevc-cli-patch-'));
    const input = join(directory, 'bad.json');
    await writeFile(input, '{');
    await expect(readVerifiedPatchFile(input)).rejects.toThrow(/valid JSON/i);
    await writeFile(input, 'x'.repeat(CLI_MAX_EDIT_PATCH_BYTES + 1));
    await expect(readVerifiedPatchFile(input)).rejects.toThrow(/1 MiB/i);
  });
});
