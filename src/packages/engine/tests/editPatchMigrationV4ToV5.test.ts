import { describe, expect, it } from 'vitest';

import {
  serializeCanonicalImageVcEditPatch,
  verifyImageVcEditPatch,
  type ImageVcEditPatchOrigin,
} from '../src/editPatch.js';
import {
  IMAGEVC_EDIT_PATCH_FORMAT_V4,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4,
  IMAGEVC_EDIT_PATCH_VERSION_V4,
  REVISION_IDENTITY_VERSION_V4,
  VERIFIED_REPOSITORY_VERSION_V4,
  computeImageVcEditPatchIdV4,
  migrateImageVcEditPatchV4ToV5,
  verifyImageVcEditPatchV4,
  type ImageVcEditPatchPayloadV4,
  type ImageVcEditPatchV4,
} from '../src/editPatchMigrationV4ToV5.js';
import { parseRevisionId, parseSnapshotId } from '../src/revisionIdentity.js';
import { type Hash } from '../src/types.js';
import {
  RESIZE_EDIT_SCHEMA_VERSION,
  RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  TONE_EDIT_SCHEMA_VERSION,
  TONE_IMAGE_EDIT_SEMANTICS_VERSION,
  type EditSettingsV4,
} from '../src/verifiedRepositoryMigrationV4ToV5.js';

const SOURCE_HASH = `sha256:${'7'.repeat(64)}` as Hash;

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

const importedOrigin = (): ImageVcEditPatchOrigin => ({
  kind: 'imported',
  revisionId: null,
  parentRevisionId: null,
  snapshotId: null,
  message: 'Portable schema-4 change',
  createdAt: '2026-08-12T11:00:00.000Z',
  invertedFromPatchId: null,
});

const payloadV4 = (
  baseEdits: EditSettingsV4 = editsV4(),
  targetEdits: EditSettingsV4 = editsV4({ brightness: 120 }),
  origin: ImageVcEditPatchOrigin = importedOrigin(),
): ImageVcEditPatchPayloadV4 => ({
  format: IMAGEVC_EDIT_PATCH_FORMAT_V4,
  version: IMAGEVC_EDIT_PATCH_VERSION_V4,
  identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION_V4,
  sourceHash: SOURCE_HASH,
  repositoryVersion: VERIFIED_REPOSITORY_VERSION_V4,
  revisionIdentityVersion: REVISION_IDENTITY_VERSION_V4,
  editSchemaVersion: RESIZE_EDIT_SCHEMA_VERSION,
  rendererSemanticsVersion: RESIZE_IMAGE_EDIT_SEMANTICS_VERSION,
  baseEdits,
  targetEdits,
  origin,
});

const patchV4 = async (
  payload: ImageVcEditPatchPayloadV4 = payloadV4(),
): Promise<ImageVcEditPatchV4> => ({
  ...payload,
  patchId: await computeImageVcEditPatchIdV4(payload),
});

describe('schema-4 edit patch migration', () => {
  it('adds disabled tone tuples and recomputes the patch ID deterministically', async () => {
    const input = await patchV4();
    const before = structuredClone(input);
    const first = await migrateImageVcEditPatchV4ToV5(input);
    const second = await migrateImageVcEditPatchV4ToV5(structuredClone(input));

    expect(first.patch).toMatchObject({
      sourceHash: SOURCE_HASH,
      editSchemaVersion: TONE_EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: TONE_IMAGE_EDIT_SEMANTICS_VERSION,
      origin: importedOrigin(),
      baseEdits: {
        levelsEnabled: 0,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
        channelGainsEnabled: 0,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
      },
      targetEdits: {
        brightness: 120,
        levelsEnabled: 0,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
        channelGainsEnabled: 0,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
      },
    });
    expect(first.newPatchId).toBe(first.patch.patchId);
    expect(first.newPatchId).not.toBe(first.oldPatchId);
    expect(first.originProvenanceDisposition).toBe('preserved');
    expect(first.patchIdMap).toEqual({ [input.patchId]: first.patch.patchId });
    expect(first.invertedPatchIdMap).toEqual({});
    expect(second).toEqual(first);
    expect(serializeCanonicalImageVcEditPatch(second.patch)).toBe(
      serializeCanonicalImageVcEditPatch(first.patch),
    );
    await expect(verifyImageVcEditPatch(first.patch)).resolves.toEqual(first.patch);
    expect(input).toEqual(before);

    first.patchIdMap.changed = first.patch.patchId;
    expect(second.patchIdMap).not.toHaveProperty('changed');
  });

  it('remaps every repository-bound origin identifier or fails closed', async () => {
    const oldRevision = parseRevisionId(`imagevc-revision-v1-sha256:${'1'.repeat(64)}`);
    const oldParent = parseRevisionId(`imagevc-revision-v1-sha256:${'2'.repeat(64)}`);
    const oldSnapshot = parseSnapshotId(`imagevc-snapshot-v1-sha256:${'3'.repeat(64)}`);
    const newRevision = parseRevisionId(`imagevc-revision-v1-sha256:${'4'.repeat(64)}`);
    const newParent = parseRevisionId(`imagevc-revision-v1-sha256:${'5'.repeat(64)}`);
    const newSnapshot = parseSnapshotId(`imagevc-snapshot-v1-sha256:${'6'.repeat(64)}`);
    const input = await patchV4(
      payloadV4(editsV4(), editsV4({ hue: 20 }), {
        kind: 'revision',
        revisionId: oldRevision,
        parentRevisionId: oldParent,
        snapshotId: oldSnapshot,
        message: 'Historical revision',
        createdAt: '2026-08-12T11:01:00.000Z',
        invertedFromPatchId: null,
      }),
    );

    const migrated = await migrateImageVcEditPatchV4ToV5(input, {
      revisionIdMap: { [oldRevision]: newRevision, [oldParent]: newParent },
      snapshotIdMap: { [oldSnapshot]: newSnapshot },
    });
    expect(migrated.originProvenanceDisposition).toBe('remapped');
    expect(migrated.patch.origin).toMatchObject({
      revisionId: newRevision,
      parentRevisionId: newParent,
      snapshotId: newSnapshot,
      message: 'Historical revision',
    });
    await expect(
      migrateImageVcEditPatchV4ToV5(input, {
        revisionIdMap: { [oldRevision]: newRevision },
        snapshotIdMap: { [oldSnapshot]: newSnapshot },
      }),
    ).rejects.toThrow(/absent from the revision migration map/i);
  });

  it('preserves fully external provenance only at an explicit standalone boundary', async () => {
    const externalRevision = parseRevisionId(`imagevc-revision-v1-sha256:${'a'.repeat(64)}`);
    const externalParent = parseRevisionId(`imagevc-revision-v1-sha256:${'b'.repeat(64)}`);
    const externalSnapshot = parseSnapshotId(`imagevc-snapshot-v1-sha256:${'c'.repeat(64)}`);
    const input = await patchV4(
      payloadV4(editsV4(), editsV4({ saturation: 130 }), {
        kind: 'revision',
        revisionId: externalRevision,
        parentRevisionId: externalParent,
        snapshotId: externalSnapshot,
        message: 'External repository revision',
        createdAt: '2026-08-12T11:01:30.000Z',
        invertedFromPatchId: null,
      }),
    );
    const before = structuredClone(input);

    const preserved = await migrateImageVcEditPatchV4ToV5(input, {
      originProvenancePolicy: 'preserve',
    });
    expect(preserved.originProvenanceDisposition).toBe('preserved');
    expect(preserved.patch.origin).toMatchObject({
      revisionId: externalRevision,
      parentRevisionId: externalParent,
      snapshotId: externalSnapshot,
    });
    expect(input).toEqual(before);

    await expect(
      migrateImageVcEditPatchV4ToV5(input, {
        originProvenancePolicy: 'remap-strict',
      }),
    ).rejects.toThrow(/requires a revision migration map/i);
    await expect(
      migrateImageVcEditPatchV4ToV5(input, {
        originProvenancePolicy: 'preserve',
        revisionIdMap: {},
        snapshotIdMap: {},
      }),
    ).rejects.toThrow(/cannot also receive repository migration maps/i);
  });

  it('proves and deterministically remaps inverted provenance', async () => {
    const base = editsV4({ contrast: 90 });
    const target = editsV4({ brightness: 125, contrast: 90 });
    const original = await patchV4(payloadV4(base, target));
    const inverted = await patchV4(
      payloadV4(target, base, {
        kind: 'inverted',
        revisionId: null,
        parentRevisionId: null,
        snapshotId: null,
        message: 'Invert portable change',
        createdAt: '2026-08-12T11:02:00.000Z',
        invertedFromPatchId: original.patchId,
      }),
    );

    const migratedOriginal = await migrateImageVcEditPatchV4ToV5(original);
    const migratedInverted = await migrateImageVcEditPatchV4ToV5(inverted);
    expect(migratedInverted.patch.origin.invertedFromPatchId).toBe(migratedOriginal.patch.patchId);
    expect(migratedInverted.invertedPatchIdMap).toEqual({
      [original.patchId]: migratedOriginal.patch.patchId,
    });
    expect(migratedInverted.patchIdMap).toEqual({
      [inverted.patchId]: migratedInverted.patch.patchId,
      [original.patchId]: migratedOriginal.patch.patchId,
    });

    const forged = structuredClone(inverted);
    forged.origin.invertedFromPatchId =
      `imagevc-patch-v1-sha256:${'f'.repeat(64)}` as typeof original.patchId;
    await expect(verifyImageVcEditPatchV4(forged)).resolves.toMatchObject({
      patchId: inverted.patchId,
    });
    await expect(migrateImageVcEditPatchV4ToV5(forged)).rejects.toThrow(/provenance is invalid/i);
  });

  it('rejects non-exact schema-4 edits and semantic identity mismatches', async () => {
    const extraTone = await patchV4();
    (extraTone.baseEdits as EditSettingsV4 & { levelsEnabled: number }).levelsEnabled = 0;
    await expect(migrateImageVcEditPatchV4ToV5(extraTone)).rejects.toThrow(/edit settings/i);

    const changed = await patchV4();
    changed.targetEdits.brightness = 121;
    await expect(migrateImageVcEditPatchV4ToV5(changed)).rejects.toThrow(/identity mismatch/i);

    await expect(
      migrateImageVcEditPatchV4ToV5({
        ...(await patchV4()),
        editSchemaVersion: TONE_EDIT_SCHEMA_VERSION,
      }),
    ).rejects.toThrow(/unsupported/i);
  });
});
