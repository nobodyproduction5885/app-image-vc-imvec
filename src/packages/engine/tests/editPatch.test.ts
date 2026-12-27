import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  EDIT_SCHEMA_VERSION,
  IMAGEVC_EDIT_PATCH_FORMAT,
  IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
  IMAGEVC_EDIT_PATCH_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  applyPendingImagePatchReview,
  checkoutVerifiedImageBranch,
  commitVerifiedImageMerge,
  commitVerifiedImageRevision,
  computeImageVcEditPatchId,
  createImageVcEditPatch,
  createPendingImagePatchReview,
  createRevisionCherryPickPatch,
  createRevisionRevertPatch,
  createVerifiedImageBranch,
  createVerifiedImageRepository,
  createVerifiedPendingImageMerge,
  invertImageVcEditPatch,
  parseImageVcEditPatchId,
  previewImageVcEditPatch,
  previewVerifiedImageBranchMerge,
  restorePendingImagePatchReview,
  serializeCanonicalImageVcEditPatch,
  snapshotImageVcEditPatch,
  snapshotPendingImagePatchReview,
  suggestedCherryPickMessage,
  suggestedRevertMessage,
  verifyImageVcEditPatch,
  type EditSettings,
  type ImageVcEditPatchOrigin,
} from '../src/index.js';

const SOURCE_HASH = `sha256:${'1'.repeat(64)}`;
const ROOT_TIME = Date.parse('2026-08-11T10:00:00.000Z');
const EDIT_TIME = Date.parse('2026-08-11T10:01:00.000Z');
const REVISION_ID = `imagevc-revision-v1-sha256:${'2'.repeat(64)}`;
const PARENT_REVISION_ID = `imagevc-revision-v1-sha256:${'3'.repeat(64)}`;
const SNAPSHOT_ID = `imagevc-snapshot-v1-sha256:${'4'.repeat(64)}`;
const PATCH_ID = `imagevc-patch-v1-sha256:${'5'.repeat(64)}`;

const edits = (overrides: Partial<EditSettings> = {}): EditSettings => ({
  ...DEFAULT_EDITS,
  ...overrides,
});

const importedOrigin = (message = 'Portable change'): ImageVcEditPatchOrigin => ({
  kind: 'imported',
  revisionId: null,
  parentRevisionId: null,
  snapshotId: null,
  message,
  createdAt: '2026-08-11T10:02:00.000Z',
  invertedFromPatchId: null,
});

const payload = (
  baseEdits: EditSettings = edits(),
  targetEdits: EditSettings = edits({ brightness: 120 }),
  origin: ImageVcEditPatchOrigin = importedOrigin(),
) => ({
  format: IMAGEVC_EDIT_PATCH_FORMAT,
  version: IMAGEVC_EDIT_PATCH_VERSION,
  identityVersion: IMAGEVC_EDIT_PATCH_IDENTITY_VERSION,
  sourceHash: SOURCE_HASH,
  repositoryVersion: VERIFIED_REPOSITORY_VERSION,
  revisionIdentityVersion: REVISION_IDENTITY_VERSION,
  editSchemaVersion: EDIT_SCHEMA_VERSION,
  rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
  baseEdits,
  targetEdits,
  origin,
});

describe('verified edit patch identity', () => {
  it('is canonical, insertion-order independent, and excludes origin metadata', async () => {
    const first = await createImageVcEditPatch(payload());
    const second = await createImageVcEditPatch(
      Object.fromEntries(Object.entries(payload()).reverse()),
    );
    const third = await createImageVcEditPatch(
      payload(edits(), edits({ brightness: 120 }), importedOrigin('Different metadata')),
    );
    expect(second.patchId).toBe(first.patchId);
    expect(third.patchId).toBe(first.patchId);
    expect(third.origin.message).not.toBe(first.origin.message);
  });

  it('binds base, target, source, and contracts and verifies the ID defensively', async () => {
    const first = await createImageVcEditPatch(payload());
    const changedBase = await createImageVcEditPatch(payload(edits({ contrast: 90 })));
    const changedTarget = await createImageVcEditPatch(
      payload(edits(), edits({ brightness: 121 })),
    );
    const changedTone = await createImageVcEditPatch(
      payload(
        edits(),
        edits({
          levelsEnabled: 1,
          inputBlack: 10,
          inputWhite: 220,
          outputBlack: 5,
          outputWhite: 245,
        }),
      ),
    );
    const changedSource = await createImageVcEditPatch({
      ...payload(),
      sourceHash: `sha256:${'2'.repeat(64)}`,
    });
    expect(
      new Set([
        first.patchId,
        changedBase.patchId,
        changedTarget.patchId,
        changedTone.patchId,
        changedSource.patchId,
      ]).size,
    ).toBe(5);
    const malformed = structuredClone(first) as unknown as Record<string, unknown>;
    (malformed.targetEdits as EditSettings).brightness = 90;
    await expect(verifyImageVcEditPatch(malformed)).rejects.toThrow(/identity mismatch/i);
    expect((first.targetEdits as EditSettings).brightness).toBe(120);
  });

  it('rejects malformed patch contracts, edit payloads, provenance, and digest implementations', async () => {
    const missingFormat = { ...payload() } as Record<string, unknown>;
    delete missingFormat.format;
    const malformedPayloads: unknown[] = [
      null,
      [],
      missingFormat,
      { ...payload(), unexpected: true },
      { ...payload(), format: 'other-format' },
      { ...payload(), version: 2 },
      { ...payload(), identityVersion: 2 },
      { ...payload(), repositoryVersion: 2 },
      { ...payload(), revisionIdentityVersion: 2 },
      { ...payload(), editSchemaVersion: 4 },
      { ...payload(), rendererSemanticsVersion: 'imagevc-rgba-v4' },
      { ...payload(), sourceHash: 'sha256:invalid' },
      { ...payload(), baseEdits: null },
      { ...payload(), baseEdits: { ...DEFAULT_EDITS, unexpected: 1 } },
      { ...payload(), baseEdits: { ...DEFAULT_EDITS, brightness: 201 } },
      { ...payload(), origin: null },
      { ...payload(), origin: { ...importedOrigin(), unexpected: true } },
      { ...payload(), origin: { ...importedOrigin(), kind: 'other' } },
      { ...payload(), origin: { ...importedOrigin(), message: 1 } },
      { ...payload(), origin: { ...importedOrigin(), message: ' padded ' } },
      { ...payload(), origin: { ...importedOrigin(), message: 'e\u0301' } },
      { ...payload(), origin: { ...importedOrigin(), createdAt: 1 } },
      {
        ...payload(),
        origin: { ...importedOrigin(), createdAt: '2026-02-30T10:02:00.000Z' },
      },
      { ...payload(), origin: { ...importedOrigin(), createdAt: null } },
      {
        ...payload(),
        origin: { ...importedOrigin(), parentRevisionId: PARENT_REVISION_ID },
      },
      {
        ...payload(),
        origin: { ...importedOrigin(), revisionId: REVISION_ID },
      },
      {
        ...payload(),
        origin: {
          ...importedOrigin(),
          kind: 'revision',
          revisionId: REVISION_ID,
          snapshotId: SNAPSHOT_ID,
          message: null,
          createdAt: null,
        },
      },
      {
        ...payload(),
        origin: {
          ...importedOrigin(),
          kind: 'stash',
          revisionId: REVISION_ID,
          parentRevisionId: PARENT_REVISION_ID,
          snapshotId: SNAPSHOT_ID,
        },
      },
      { ...payload(), origin: { ...importedOrigin(), kind: 'inverted' } },
      { ...payload(), origin: { ...importedOrigin(), invertedFromPatchId: PATCH_ID } },
    ];
    for (const malformed of malformedPayloads) {
      await expect(createImageVcEditPatch(malformed)).rejects.toThrow();
    }

    await expect(
      computeImageVcEditPatchId(payload(), async () => {
        throw new Error('digest unavailable');
      }),
    ).rejects.toThrow(/digest unavailable/);
    await expect(
      computeImageVcEditPatchId(payload(), async () => new Uint8Array(31)),
    ).rejects.toThrow(/return 32 bytes/);
    expect(() => parseImageVcEditPatchId('imagevc-patch-v1-sha256:ABC')).toThrow(/lowercase hex/);
    await expect(verifyImageVcEditPatch(null)).rejects.toThrow(/must be an object/);
    expect(() => snapshotImageVcEditPatch(null)).toThrow(/must be an object/);

    const metadataFree = await createImageVcEditPatch(
      payload(edits(), edits({ brightness: 120 }), {
        ...importedOrigin(),
        message: null,
        createdAt: null,
      }),
    );
    expect(snapshotImageVcEditPatch(metadataFree)).toEqual(metadataFree);
    expect(serializeCanonicalImageVcEditPatch(metadataFree)).toContain(metadataFree.patchId);
    expect(suggestedCherryPickMessage(metadataFree)).toContain(metadataFree.patchId);
    expect(suggestedRevertMessage(metadataFree)).toContain(metadataFree.patchId);
  });
});

describe('three-way patch preview and resolutions', () => {
  it('distinguishes no-op, already-applied, clean apply, and scalar conflict', async () => {
    const noOp = await createImageVcEditPatch(payload(edits(), edits()));
    expect(previewImageVcEditPatch(noOp, edits())).toMatchObject({ noOp: true, changeCount: 0 });
    const patch = await createImageVcEditPatch(payload());
    expect(previewImageVcEditPatch(patch, edits({ brightness: 120 }))).toMatchObject({
      alreadyApplied: true,
      conflictCount: 0,
    });
    expect(previewImageVcEditPatch(patch, edits())).toMatchObject({
      cleanlyApplicable: true,
      mergedEdits: { brightness: 120 },
    });
    expect(previewImageVcEditPatch(patch, edits({ brightness: 80 }))).toMatchObject({
      conflictCount: 1,
      mergedEdits: { brightness: 80 },
    });
  });

  it('keeps every tuple atomic and resolves scalar/crop/resize/tone conflicts', async () => {
    const target = edits({
      brightness: 120,
      cropEnabled: 1,
      cropX: 2,
      cropY: 3,
      cropWidth: 20,
      cropHeight: 10,
      resizeEnabled: 1,
      resizeWidth: 80,
      resizeHeight: 40,
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 220,
      outputBlack: 5,
      outputWhite: 245,
      channelGainsEnabled: 1,
      redGain: 120,
      greenGain: 80,
      blueGain: 160,
    });
    const current = edits({
      brightness: 80,
      cropEnabled: 1,
      cropX: 1,
      cropY: 1,
      cropWidth: 10,
      cropHeight: 10,
      resizeEnabled: 1,
      resizeWidth: 40,
      resizeHeight: 20,
      levelsEnabled: 1,
      inputBlack: 20,
      inputWhite: 230,
      outputBlack: 0,
      outputWhite: 250,
      channelGainsEnabled: 1,
      redGain: 90,
      greenGain: 110,
      blueGain: 130,
    });
    const patch = await createImageVcEditPatch(payload(edits(), target));
    const preview = previewImageVcEditPatch(patch, current);
    expect(preview.conflictCount).toBe(5);
    expect(preview.cropConflict?.target).toEqual({
      cropEnabled: 1,
      cropX: 2,
      cropY: 3,
      cropWidth: 20,
      cropHeight: 10,
    });
    expect(preview.resizeConflict?.target).toEqual({
      resizeEnabled: 1,
      resizeWidth: 80,
      resizeHeight: 40,
    });
    expect(preview.levelsConflict?.target).toEqual({
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 220,
      outputBlack: 5,
      outputWhite: 245,
    });
    expect(preview.channelGainsConflict?.target).toEqual({
      channelGainsEnabled: 1,
      redGain: 120,
      greenGain: 80,
      blueGain: 160,
    });

    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'fixture.png',
      now: ROOT_TIME,
    });
    const pending = await createPendingImagePatchReview(repository, current, patch);
    const resolved = snapshotPendingImagePatchReview(pending);
    resolved.scalarResolutions.brightness = { choice: 'custom', value: 110 };
    resolved.cropResolution = { choice: 'target', value: { ...preview.cropConflict!.target } };
    resolved.resizeResolution = {
      choice: 'current',
      value: { ...preview.resizeConflict!.current },
    };
    resolved.levelsResolution = {
      choice: 'target',
      value: { ...preview.levelsConflict!.target },
    };
    resolved.channelGainsResolution = {
      choice: 'custom',
      value: {
        channelGainsEnabled: 1,
        redGain: 100,
        greenGain: 120,
        blueGain: 140,
      },
    };
    const defensive = snapshotPendingImagePatchReview(resolved);
    defensive.levelsResolution!.value.inputBlack = 99;
    defensive.channelGainsResolution!.value.redGain = 99;
    expect(resolved.levelsResolution!.value.inputBlack).toBe(10);
    expect(resolved.channelGainsResolution!.value.redGain).toBe(100);
    const restored = await restorePendingImagePatchReview(repository, current, resolved);
    expect(restored.unresolvedCount).toBe(0);
    await expect(
      applyPendingImagePatchReview(repository, current, resolved),
    ).resolves.toMatchObject({
      brightness: 110,
      cropX: 2,
      resizeWidth: 40,
      inputBlack: 10,
      redGain: 100,
      greenGain: 120,
      blueGain: 140,
    });
    await expect(
      restorePendingImagePatchReview(repository, edits({ ...current, hue: 1 }), resolved),
    ).rejects.toThrow(/working edits changed/i);
  });

  it('requires exact complete tone resolutions tied to real grouped conflicts', async () => {
    const target = edits({
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 220,
      outputBlack: 5,
      outputWhite: 245,
    });
    const current = edits({
      levelsEnabled: 1,
      inputBlack: 20,
      inputWhite: 230,
      outputBlack: 0,
      outputWhite: 250,
    });
    const patch = await createImageVcEditPatch(payload(edits(), target));
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'fixture.png',
      now: ROOT_TIME,
    });
    const pending = await createPendingImagePatchReview(repository, current, patch);

    const malformed = snapshotPendingImagePatchReview(pending) as unknown as Record<
      string,
      unknown
    >;
    malformed.levelsResolution = {
      choice: 'custom',
      value: {
        levelsEnabled: 1,
        inputBlack: 1,
        inputWhite: 200,
        outputBlack: 2,
      },
    };
    await expect(restorePendingImagePatchReview(repository, current, malformed)).rejects.toThrow(
      /fields are invalid/i,
    );

    const currentChoice = snapshotPendingImagePatchReview(pending);
    currentChoice.levelsResolution = {
      choice: 'current',
      value: { ...previewImageVcEditPatch(patch, current).levelsConflict!.current },
    };
    await expect(
      applyPendingImagePatchReview(repository, current, currentChoice),
    ).resolves.toMatchObject({ inputBlack: 20, inputWhite: 230 });

    const cleanPending = await createPendingImagePatchReview(repository, edits(), patch);
    const cleanPreview = previewImageVcEditPatch(patch, edits());
    cleanPending.levelsResolution = {
      choice: 'target',
      value: { ...cleanPreview.levelsDifference!.target },
    };
    await expect(restorePendingImagePatchReview(repository, edits(), cleanPending)).rejects.toThrow(
      /does not correspond to a conflict/i,
    );
  });

  it('fails closed for stale, malformed, and incomplete persisted patch reviews', async () => {
    const target = edits({
      brightness: 120,
      cropEnabled: 1,
      cropX: 2,
      cropY: 3,
      cropWidth: 20,
      cropHeight: 10,
      resizeEnabled: 1,
      resizeWidth: 80,
      resizeHeight: 40,
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 220,
      outputBlack: 5,
      outputWhite: 245,
      channelGainsEnabled: 1,
      redGain: 120,
      greenGain: 80,
      blueGain: 160,
    });
    const current = edits({
      brightness: 80,
      cropEnabled: 1,
      cropX: 1,
      cropY: 1,
      cropWidth: 10,
      cropHeight: 10,
      resizeEnabled: 1,
      resizeWidth: 40,
      resizeHeight: 20,
      levelsEnabled: 1,
      inputBlack: 20,
      inputWhite: 230,
      outputBlack: 0,
      outputWhite: 250,
      channelGainsEnabled: 1,
      redGain: 90,
      greenGain: 110,
      blueGain: 130,
    });
    const patch = await createImageVcEditPatch(payload(edits(), target));
    const repository = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'fixture.png',
      now: ROOT_TIME,
    });
    const pending = await createPendingImagePatchReview(repository, current, patch);
    const preview = previewImageVcEditPatch(patch, current);

    await expect(applyPendingImagePatchReview(repository, current, pending)).rejects.toThrow(
      /unresolved conflict/,
    );

    await expect(restorePendingImagePatchReview(repository, current, null)).rejects.toThrow(
      /must be an object/,
    );
    const missingPatch = snapshotPendingImagePatchReview(pending) as unknown as Record<
      string,
      unknown
    >;
    delete missingPatch.patch;
    await expect(restorePendingImagePatchReview(repository, current, missingPatch)).rejects.toThrow(
      /fields are invalid/,
    );
    await expect(
      restorePendingImagePatchReview(repository, current, { ...pending, unexpected: true }),
    ).rejects.toThrow(/fields are invalid/);
    await expect(
      restorePendingImagePatchReview(repository, current, {
        ...pending,
        expectedCurrentBranch: 1,
      }),
    ).rejects.toThrow(/branch must be a string/);
    await expect(
      restorePendingImagePatchReview(repository, current, {
        ...pending,
        expectedCurrentBranch: 'other',
      }),
    ).rejects.toThrow(/current branch changed/);
    await expect(
      restorePendingImagePatchReview(repository, current, {
        ...pending,
        expectedCurrentRevisionId: REVISION_ID,
      }),
    ).rejects.toThrow(/current revision changed/);
    await expect(
      restorePendingImagePatchReview(repository, current, {
        ...pending,
        capturedWorkingEdits: null,
      }),
    ).rejects.toThrow(/edit-settings object/);
    await expect(
      restorePendingImagePatchReview(repository, current, {
        ...pending,
        scalarResolutions: null,
      }),
    ).rejects.toThrow(/must be a record object/);

    const invalidScalarResolutions: unknown[] = [
      null,
      { choice: 'custom' },
      { choice: 'custom', value: 100, unexpected: true },
      { choice: 'unsupported', value: 100 },
      { choice: 'custom', value: 201 },
      { choice: 'current', value: preview.scalarConflicts[0]!.target },
      { choice: 'target', value: preview.scalarConflicts[0]!.current },
    ];
    for (const resolution of invalidScalarResolutions) {
      const malformed = snapshotPendingImagePatchReview(pending) as unknown as Record<
        string,
        unknown
      >;
      malformed.scalarResolutions = { brightness: resolution };
      await expect(
        restorePendingImagePatchReview(repository, current, malformed),
      ).rejects.toThrow();
    }
    for (const scalarResolutions of [
      { unknown: { choice: 'custom', value: 100 } },
      { hue: { choice: 'custom', value: 1 } },
    ]) {
      await expect(
        restorePendingImagePatchReview(repository, current, {
          ...pending,
          scalarResolutions,
        }),
      ).rejects.toThrow();
    }

    const groupedCases = [
      {
        field: 'cropResolution',
        current: preview.cropConflict!.current,
        target: preview.cropConflict!.target,
        invalid: { ...preview.cropConflict!.current, cropWidth: 0 },
      },
      {
        field: 'resizeResolution',
        current: preview.resizeConflict!.current,
        target: preview.resizeConflict!.target,
        invalid: { ...preview.resizeConflict!.current, resizeWidth: 0 },
      },
      {
        field: 'levelsResolution',
        current: preview.levelsConflict!.current,
        target: preview.levelsConflict!.target,
        invalid: {
          ...preview.levelsConflict!.current,
          inputBlack: preview.levelsConflict!.current.inputWhite,
        },
      },
      {
        field: 'channelGainsResolution',
        current: preview.channelGainsConflict!.current,
        target: preview.channelGainsConflict!.target,
        invalid: {
          ...preview.channelGainsConflict!.current,
          channelGainsEnabled: 0,
        },
      },
    ] as const;
    for (const group of groupedCases) {
      for (const resolution of [
        1,
        { choice: 'custom' },
        { choice: 'custom', value: group.current, unexpected: true },
        { choice: 'unsupported', value: group.current },
        { choice: 'custom', value: null },
        { choice: 'custom', value: group.invalid },
        { choice: 'current', value: group.target },
        { choice: 'target', value: group.current },
      ]) {
        const malformed = snapshotPendingImagePatchReview(pending) as unknown as Record<
          string,
          unknown
        >;
        malformed[group.field] = resolution;
        await expect(
          restorePendingImagePatchReview(repository, current, malformed),
        ).rejects.toThrow();
      }
    }

    const cleanPending = await createPendingImagePatchReview(repository, edits(), patch);
    const cleanPreview = previewImageVcEditPatch(patch, edits());
    for (const [field, value] of [
      ['cropResolution', cleanPreview.cropDifference!.target],
      ['resizeResolution', cleanPreview.resizeDifference!.target],
      ['levelsResolution', cleanPreview.levelsDifference!.target],
      ['channelGainsResolution', cleanPreview.channelGainsDifference!.target],
    ] as const) {
      const invalid = snapshotPendingImagePatchReview(cleanPending) as unknown as Record<
        string,
        unknown
      >;
      invalid[field] = { choice: 'target', value };
      await expect(restorePendingImagePatchReview(repository, edits(), invalid)).rejects.toThrow(
        /does not correspond to a conflict/,
      );
    }

    const foreignPatch = await createImageVcEditPatch({
      ...payload(),
      sourceHash: `sha256:${'9'.repeat(64)}`,
    });
    await expect(createPendingImagePatchReview(repository, edits(), foreignPatch)).rejects.toThrow(
      /source hash/,
    );
    await expect(
      createPendingImagePatchReview(repository, { ...DEFAULT_EDITS, brightness: 201 }, patch),
    ).rejects.toThrow(/edit settings/);
  });
});

describe('revision patches and inversion', () => {
  it('creates cherry-pick and revert transforms without changing history', async () => {
    const root = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'fixture.png',
      now: ROOT_TIME,
    });
    const committed = await commitVerifiedImageRevision(
      root,
      edits({ brightness: 120 }),
      'Brighten',
      EDIT_TIME,
    );
    const revisionId = committed.branches.main;
    const before = structuredClone(committed);
    const cherry = await createRevisionCherryPickPatch(committed, revisionId);
    const revert = await createRevisionRevertPatch(committed, revisionId);
    expect(cherry.baseEdits.brightness).toBe(100);
    expect(cherry.targetEdits.brightness).toBe(120);
    expect(cherry.origin).toMatchObject({ kind: 'revision', revisionId, message: 'Brighten' });
    expect(revert.baseEdits.brightness).toBe(120);
    expect(revert.targetEdits.brightness).toBe(100);
    expect(revert.origin).toMatchObject({
      kind: 'inverted',
      revisionId,
      invertedFromPatchId: cherry.patchId,
    });
    expect(committed).toEqual(before);
    await expect(createRevisionRevertPatch(root, root.branches.main)).rejects.toThrow(/root/i);
  });

  it('uses a merge revision primary parent and double inversion restores semantic identity', async () => {
    const root = await createVerifiedImageRepository({
      sourceHash: SOURCE_HASH,
      sourceName: 'fixture.png',
      now: ROOT_TIME,
    });
    const main = await commitVerifiedImageRevision(
      root,
      edits({ brightness: 120 }),
      'Main',
      EDIT_TIME,
    );
    let diverged = createVerifiedImageBranch(main, 'incoming', root.branches.main);
    diverged = checkoutVerifiedImageBranch(diverged, 'incoming');
    diverged = await commitVerifiedImageRevision(
      diverged,
      edits({ contrast: 130 }),
      'Incoming',
      EDIT_TIME + 1_000,
    );
    diverged = checkoutVerifiedImageBranch(diverged, 'main');
    const mergePreview = previewVerifiedImageBranchMerge(diverged, 'incoming');
    const pending = createVerifiedPendingImageMerge(mergePreview);
    const merged = await commitVerifiedImageMerge(
      diverged,
      'incoming',
      mergePreview.mergedEdits,
      'Merge',
      pending,
      EDIT_TIME + 2_000,
    );
    const patch = await createRevisionCherryPickPatch(merged, merged.branches.main);
    expect(patch.baseEdits.brightness).toBe(120);
    expect(patch.baseEdits.contrast).toBe(100);
    expect(patch.targetEdits.contrast).toBe(130);
    const inverted = await invertImageVcEditPatch(patch);
    const doubled = await invertImageVcEditPatch(inverted);
    expect(doubled.patchId).toBe(patch.patchId);
    expect(doubled.baseEdits).toEqual(patch.baseEdits);
    expect(doubled.targetEdits).toEqual(patch.targetEdits);
  });
});
