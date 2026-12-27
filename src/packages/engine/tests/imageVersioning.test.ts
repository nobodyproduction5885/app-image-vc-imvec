import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  checkoutImageBranch,
  commitImageMerge,
  commitImageRevision,
  computeLegacyRevisionId,
  compareImageBranches,
  createImageBranch,
  createImageRepository,
  createPendingImageMerge,
  editsEqual,
  findCommonImageAncestor,
  getBranchHistory,
  getCurrentRevision,
  isChannelGainsEditSettings,
  isCropEditSettings,
  isEditSettings,
  isImageRepositoryState,
  isLevelsEditSettings,
  isLegacyRevisionId,
  isResizeEditSettings,
  parseLegacyRevisionId,
  previewImageBranchMerge,
  restorePendingImageMerge,
  serializeLegacyRevisionIdentity,
  validateRenderOutputDimensions,
  validateResizeEditSettings,
  type LegacyRevisionIdentityInput,
} from '../src/imageVersioning';

const importedAt = Date.parse('2026-07-12T12:00:00.000Z');
const firstCommitAt = Date.parse('2026-07-12T12:01:00.000Z');
const branchCommitAt = Date.parse('2026-07-12T12:02:00.000Z');
const mergeCommitAt = Date.parse('2026-07-12T12:03:00.000Z');
const legacySourceHash = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const createDivergedRepository = () => {
  const imported = createImageRepository('portrait.png', importedAt);
  const main = commitImageRevision(
    imported,
    { ...DEFAULT_EDITS, brightness: 115 },
    'Brighten main',
    firstCommitAt,
  );
  const importRevision = getBranchHistory(main).at(-1);
  if (!importRevision) throw new Error('Import revision missing');

  const experiment = createImageBranch(main, 'experiment', importRevision.id);
  const committedExperiment = commitImageRevision(
    experiment,
    { ...DEFAULT_EDITS, saturation: 70 },
    'Reduce saturation',
    branchCommitAt,
  );
  return checkoutImageBranch(committedExperiment, 'main');
};

const createConflictingRepository = () => {
  const imported = createImageRepository('portrait.png', importedAt);
  const main = commitImageRevision(
    imported,
    { ...DEFAULT_EDITS, brightness: 120, contrast: 130 },
    'Brighten main',
    firstCommitAt,
  );
  const importRevision = getBranchHistory(main).at(-1);
  if (!importRevision) throw new Error('Import revision missing');

  const branch = createImageBranch(main, 'darker', importRevision.id);
  const darker = commitImageRevision(
    branch,
    { ...DEFAULT_EDITS, brightness: 80, contrast: 70 },
    'Darken branch',
    branchCommitAt,
  );
  return checkoutImageBranch(darker, 'main');
};

const createGroupedConflictingRepository = () => {
  const imported = createImageRepository('tone-conflicts.png', importedAt);
  const currentEdits = {
    ...DEFAULT_EDITS,
    brightness: 120,
    cropEnabled: 1 as const,
    cropX: 0,
    cropY: 0,
    cropWidth: 4,
    cropHeight: 6,
    resizeEnabled: 1 as const,
    resizeWidth: 8,
    resizeHeight: 6,
    levelsEnabled: 1 as const,
    inputBlack: 5,
    inputWhite: 240,
    outputBlack: 0,
    outputWhite: 255,
    channelGainsEnabled: 1 as const,
    redGain: 90,
    greenGain: 100,
    blueGain: 110,
  };
  const main = commitImageRevision(imported, currentEdits, 'Current groups', firstCommitAt);
  const root = getBranchHistory(main).at(-1)!;
  const incomingEdits = {
    ...DEFAULT_EDITS,
    brightness: 80,
    cropEnabled: 1 as const,
    cropX: 4,
    cropY: 0,
    cropWidth: 4,
    cropHeight: 6,
    resizeEnabled: 1 as const,
    resizeWidth: 16,
    resizeHeight: 12,
    levelsEnabled: 1 as const,
    inputBlack: 10,
    inputWhite: 245,
    outputBlack: 15,
    outputWhite: 235,
    channelGainsEnabled: 1 as const,
    redGain: 120,
    greenGain: 80,
    blueGain: 105,
  };
  const incoming = commitImageRevision(
    createImageBranch(main, 'tone', root.id),
    incomingEdits,
    'Incoming groups',
    branchCommitAt,
  );
  return checkoutImageBranch(incoming, 'main');
};

describe('image versioning', () => {
  it('preserves the exact historical identity serialization and known ID vectors', () => {
    const rootInput: LegacyRevisionIdentityInput = {
      parentId: null,
      mergeParentId: null,
      branch: 'main',
      message: 'Import portrait.png',
      edits: DEFAULT_EDITS,
      createdAt: '2026-07-12T12:00:00.000Z',
      identitySalt: legacySourceHash,
    };
    const rootId = computeLegacyRevisionId(rootInput);
    const ordinaryId = computeLegacyRevisionId({
      parentId: rootId,
      mergeParentId: null,
      branch: 'main',
      message: 'Brighten main',
      edits: { ...DEFAULT_EDITS, brightness: 115 },
      createdAt: '2026-07-12T12:01:00.000Z',
      identitySalt: '',
    });
    const incomingId = computeLegacyRevisionId({
      parentId: rootId,
      mergeParentId: null,
      branch: 'experiment',
      message: 'Reduce saturation',
      edits: { ...DEFAULT_EDITS, saturation: 70 },
      createdAt: '2026-07-12T12:02:00.000Z',
      identitySalt: '',
    });
    const mergeId = computeLegacyRevisionId({
      parentId: ordinaryId,
      mergeParentId: incomingId,
      branch: 'main',
      message: 'Merge experiment',
      edits: { ...DEFAULT_EDITS, brightness: 115, saturation: 70 },
      createdAt: '2026-07-12T12:03:00.000Z',
      identitySalt: '',
    });

    expect(serializeLegacyRevisionIdentity(rootInput)).toBe(
      `{"parentId":null,"mergeParentId":null,"branch":"main","message":"Import portrait.png","edits":{"brightness":100,"contrast":100,"saturation":100,"grayscale":0,"sepia":0,"invert":0,"hue":0},"createdAt":"2026-07-12T12:00:00.000Z","identitySalt":"${legacySourceHash}"}`,
    );
    expect(
      computeLegacyRevisionId({
        ...rootInput,
        mergeParentId: undefined,
      }),
    ).toBe(rootId);
    expect(rootId).toBe('rev-ff676be33b9d5f0d');
    expect(ordinaryId).toBe('rev-efe2a9630203b61b');
    expect(incomingId).toBe('rev-9925518c6768415f');
    expect(mergeId).toBe('rev-d11afd93fc04c1fd');
  });

  it('uses the exposed legacy ID computer for root, ordinary, and merge revisions', () => {
    const root = createImageRepository('portrait.png', importedAt, legacySourceHash);
    const rootId = getCurrentRevision(root).id;
    const main = commitImageRevision(
      root,
      { ...DEFAULT_EDITS, brightness: 115 },
      'Brighten main',
      firstCommitAt,
    );
    const branch = createImageBranch(main, 'experiment', rootId);
    const incoming = commitImageRevision(
      branch,
      { ...DEFAULT_EDITS, saturation: 70 },
      'Reduce saturation',
      branchCommitAt,
    );
    const repository = checkoutImageBranch(incoming, 'main');
    const preview = previewImageBranchMerge(repository, 'experiment');
    const merged = commitImageMerge(
      repository,
      'experiment',
      preview.mergedEdits,
      'Merge experiment',
      createPendingImageMerge(preview),
      mergeCommitAt,
    );

    expect(rootId).toBe('rev-ff676be33b9d5f0d');
    expect(repository.branches.main).toBe('rev-efe2a9630203b61b');
    expect(repository.branches.experiment).toBe('rev-9925518c6768415f');
    expect(getCurrentRevision(merged).id).toBe('rev-d11afd93fc04c1fd');
  });

  it('strictly parses only 16-character lowercase hexadecimal legacy IDs', () => {
    expect(isLegacyRevisionId('rev-0123456789abcdef')).toBe(true);
    expect(parseLegacyRevisionId('rev-0123456789abcdef')).toBe('rev-0123456789abcdef');

    for (const value of [
      null,
      'rev-0123456789abcde',
      'rev-0123456789abcdef0',
      'rev-0123456789ABCDEf',
      'rev-0123456789abcdeg',
      ' rev-0123456789abcdef',
      'imagevc-revision-v1-sha256:0123456789abcdef',
    ]) {
      expect(isLegacyRevisionId(value)).toBe(false);
      expect(() => parseLegacyRevisionId(value)).toThrow(
        /rev- followed by 16 lowercase hexadecimal characters/,
      );
    }
  });

  it('creates an immutable main branch with an import revision tied to the source', () => {
    const repository = createImageRepository('portrait.png', importedAt, 'source-a');
    const otherSource = createImageRepository('portrait.png', importedAt, 'source-b');
    const head = getCurrentRevision(repository);

    expect(repository.currentBranch).toBe('main');
    expect(repository.branches.main).toBe(head.id);
    expect(head.parentId).toBeNull();
    expect(head.message).toBe('Import portrait.png');
    expect(head.edits).toEqual(DEFAULT_EDITS);
    expect(head.edits).not.toBe(DEFAULT_EDITS);
    expect(getCurrentRevision(otherSource).id).not.toBe(head.id);
  });

  it('commits edits without mutating the previous repository', () => {
    const original = createImageRepository('portrait.png', importedAt);
    const originalHead = getCurrentRevision(original);
    const edits = { ...DEFAULT_EDITS, contrast: 125, saturation: 80 };

    const committed = commitImageRevision(original, edits, 'Increase contrast', firstCommitAt);
    const committedHead = getCurrentRevision(committed);

    expect(original.branches.main).toBe(originalHead.id);
    expect(Object.keys(original.revisions)).toHaveLength(1);
    expect(committedHead.parentId).toBe(originalHead.id);
    expect(committedHead.message).toBe('Increase contrast');
    expect(committedHead.edits).toEqual(edits);
    expect(committed.branches.main).toBe(committedHead.id);
    expect(getBranchHistory(committed).map((revision) => revision.id)).toEqual([
      committedHead.id,
      originalHead.id,
    ]);
  });

  it('branches from history and preserves independent branch heads', () => {
    const imported = createImageRepository('portrait.png', importedAt);
    const main = commitImageRevision(
      imported,
      { ...DEFAULT_EDITS, brightness: 115 },
      'Brighten main',
      firstCommitAt,
    );
    const importRevision = getBranchHistory(main).at(-1);
    expect(importRevision).toBeDefined();

    const experiment = createImageBranch(main, 'experiment', importRevision?.id);
    const committedExperiment = commitImageRevision(
      experiment,
      { ...DEFAULT_EDITS, grayscale: 100 },
      'Try monochrome',
      branchCommitAt,
    );
    const experimentHead = getCurrentRevision(committedExperiment);
    const checkedOutMain = checkoutImageBranch(committedExperiment, 'main');
    const mainHead = getCurrentRevision(checkedOutMain);

    expect(experimentHead.branch).toBe('experiment');
    expect(experimentHead.parentId).toBe(importRevision?.id);
    expect(mainHead.message).toBe('Brighten main');
    expect(committedExperiment.branches.experiment).toBe(experimentHead.id);
    expect(committedExperiment.branches.main).toBe(mainHead.id);
  });

  it('compares branches from their nearest common ancestor', () => {
    const repository = createDivergedRepository();
    const comparison = compareImageBranches(repository, 'experiment');
    const base = findCommonImageAncestor(
      repository,
      comparison.currentRevisionId,
      comparison.incomingRevisionId,
    );

    expect(base?.id).toBe(comparison.baseRevisionId);
    expect(comparison.differences).toEqual([
      { key: 'brightness', base: 100, current: 115, incoming: 100 },
      { key: 'saturation', base: 100, current: 100, incoming: 70 },
    ]);
  });

  it('auto-merges independent adjustment changes and records both parents', () => {
    const repository = createDivergedRepository();
    const mainHead = getCurrentRevision(repository);
    const incomingHead = repository.revisions[repository.branches.experiment!];
    expect(incomingHead).toBeDefined();

    const preview = previewImageBranchMerge(repository, 'experiment');
    const pendingMerge = createPendingImageMerge(preview);
    expect(preview.conflicts).toEqual([]);
    expect(preview.mergedEdits).toEqual({
      ...DEFAULT_EDITS,
      brightness: 115,
      saturation: 70,
    });

    const merged = commitImageMerge(
      repository,
      'experiment',
      preview.mergedEdits,
      'Merge experiment',
      pendingMerge,
      mergeCommitAt,
    );
    const mergeRevision = getCurrentRevision(merged);

    expect(mergeRevision.parentId).toBe(mainHead.id);
    expect(mergeRevision.mergeParentId).toBe(incomingHead?.id);
    expect(mergeRevision.message).toBe('Merge experiment');
    expect(mergeRevision.edits).toEqual(preview.mergedEdits);
    expect(isImageRepositoryState(merged)).toBe(true);
  });

  it('reports field-level conflicts and keeps current values until resolved', () => {
    const imported = createImageRepository('portrait.png', importedAt);
    const main = commitImageRevision(
      imported,
      { ...DEFAULT_EDITS, brightness: 120 },
      'Bright main',
      firstCommitAt,
    );
    const importRevision = getBranchHistory(main).at(-1);
    if (!importRevision) throw new Error('Import revision missing');

    const branch = createImageBranch(main, 'darker', importRevision.id);
    const darker = commitImageRevision(
      branch,
      { ...DEFAULT_EDITS, brightness: 80 },
      'Dark experiment',
      branchCommitAt,
    );
    const repository = checkoutImageBranch(darker, 'main');
    const preview = previewImageBranchMerge(repository, 'darker');

    expect(preview.conflicts).toEqual([
      { key: 'brightness', base: 100, current: 120, incoming: 80 },
    ]);
    expect(preview.mergedEdits.brightness).toBe(120);
  });

  it('rejects immediate commits and materializes current, incoming, and custom decisions', () => {
    const repository = createConflictingRepository();
    const preview = previewImageBranchMerge(repository, 'darker');
    const unresolved = createPendingImageMerge(preview);

    expect(() =>
      commitImageMerge(
        repository,
        'darker',
        preview.mergedEdits,
        'Unsafe merge',
        unresolved,
        mergeCommitAt,
      ),
    ).toThrow(/explicitly resolved/);

    const pendingMerge = createPendingImageMerge(preview, {
      brightness: { choice: 'current', value: 120 },
      contrast: { choice: 'incoming', value: 70 },
    });
    const restored = restorePendingImageMerge(repository, pendingMerge);
    expect(restored.unresolvedConflicts).toEqual([]);
    expect(restored.workingEdits).toEqual({
      ...DEFAULT_EDITS,
      brightness: 120,
      contrast: 70,
    });

    const customPending = createPendingImageMerge(preview, {
      brightness: { choice: 'custom', value: 105 },
      contrast: { choice: 'current', value: 130 },
    });
    const custom = restorePendingImageMerge(repository, customPending);
    expect(custom.workingEdits.brightness).toBe(105);
    expect(
      getCurrentRevision(
        commitImageMerge(
          repository,
          'darker',
          custom.workingEdits,
          'Custom merge',
          customPending,
          mergeCommitAt,
        ),
      ).mergeParentId,
    ).toBe(repository.branches.darker);
  });

  it('rejects malformed, non-conflict, mismatched, and out-of-range resolutions', () => {
    const repository = createConflictingRepository();
    const preview = previewImageBranchMerge(repository, 'darker');
    const pending = createPendingImageMerge(preview);

    expect(() =>
      restorePendingImageMerge(repository, {
        ...pending,
        resolutions: { unknown: { choice: 'custom', value: 100 } },
      }),
    ).toThrow(/unknown resolution key/);
    expect(() =>
      restorePendingImageMerge(repository, {
        ...pending,
        resolutions: { hue: { choice: 'custom', value: 10 } },
      }),
    ).toThrow(/not an actual conflict/);
    expect(() =>
      restorePendingImageMerge(repository, {
        ...pending,
        resolutions: { brightness: { choice: 'current', value: 80 } },
      }),
    ).toThrow(/does not match/);
    expect(() =>
      restorePendingImageMerge(repository, {
        ...pending,
        resolutions: { brightness: { choice: 'custom', value: 201 } },
      }),
    ).toThrow(/out of range/);
  });

  it('keeps simultaneous scalar, crop, resize, levels, and gain conflicts atomic', () => {
    const repository = createGroupedConflictingRepository();
    const preview = previewImageBranchMerge(repository, 'tone');

    expect(preview.conflicts).toHaveLength(1);
    expect(preview.cropConflict).not.toBeNull();
    expect(preview.resizeConflict).not.toBeNull();
    expect(preview.levelsConflict).toEqual({
      base: {
        levelsEnabled: 0,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
      },
      current: expect.objectContaining({ inputBlack: 5 }),
      incoming: expect.objectContaining({ inputBlack: 10 }),
    });
    expect(preview.channelGainsConflict).toEqual({
      base: {
        channelGainsEnabled: 0,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
      },
      current: expect.objectContaining({ redGain: 90 }),
      incoming: expect.objectContaining({ redGain: 120 }),
    });

    const unresolved = createPendingImageMerge(preview);
    expect(() =>
      commitImageMerge(
        repository,
        'tone',
        preview.mergedEdits,
        'Unsafe',
        unresolved,
        mergeCommitAt,
      ),
    ).toThrow(/explicitly resolved/);

    const pending = createPendingImageMerge(
      preview,
      { brightness: { choice: 'incoming', value: 80 } },
      {
        choice: 'current',
        value: {
          cropEnabled: 1,
          cropX: 0,
          cropY: 0,
          cropWidth: 4,
          cropHeight: 6,
        },
      },
      {
        choice: 'incoming',
        value: {
          resizeEnabled: 1,
          resizeWidth: 16,
          resizeHeight: 12,
        },
      },
      {
        choice: 'custom',
        value: {
          levelsEnabled: 1,
          inputBlack: 20,
          inputWhite: 220,
          outputBlack: 10,
          outputWhite: 240,
        },
      },
      {
        choice: 'incoming',
        value: {
          channelGainsEnabled: 1,
          redGain: 120,
          greenGain: 80,
          blueGain: 105,
        },
      },
    );
    const restored = restorePendingImageMerge(repository, pending);
    expect(restored.unresolvedConflicts).toEqual([]);
    expect(restored.unresolvedCropConflict).toBeNull();
    expect(restored.unresolvedResizeConflict).toBeNull();
    expect(restored.unresolvedLevelsConflict).toBeNull();
    expect(restored.unresolvedChannelGainsConflict).toBeNull();
    expect(restored.workingEdits).toMatchObject({
      brightness: 80,
      cropX: 0,
      resizeWidth: 16,
      inputBlack: 20,
      redGain: 120,
    });
    expect(() =>
      restorePendingImageMerge(repository, {
        ...unresolved,
        levelsResolution: {
          choice: 'custom',
          value: { levelsEnabled: 1, inputBlack: 1 },
        },
      } as never),
    ).toThrow(/levels|fields|tuple|malformed/i);
  });

  it('rejects changed current and incoming heads and a stale common ancestor', () => {
    const repository = createConflictingRepository();
    const preview = previewImageBranchMerge(repository, 'darker');
    const pending = createPendingImageMerge(preview);

    const changedCurrent = commitImageRevision(
      repository,
      { ...getCurrentRevision(repository).edits, hue: 10 },
      'Advance main',
      mergeCommitAt,
    );
    expect(() => restorePendingImageMerge(changedCurrent, pending)).toThrow(
      /current branch head changed/,
    );

    const changedIncoming = checkoutImageBranch(
      commitImageRevision(
        checkoutImageBranch(repository, 'darker'),
        { ...repository.revisions[repository.branches.darker!]!.edits, hue: -10 },
        'Advance darker',
        mergeCommitAt,
      ),
      'main',
    );
    expect(() => restorePendingImageMerge(changedIncoming, pending)).toThrow(
      /incoming branch head changed/,
    );

    const staleBase = structuredClone(repository);
    staleBase.revisions[pending.expectedIncomingRevisionId] = {
      ...staleBase.revisions[pending.expectedIncomingRevisionId]!,
      parentId: pending.expectedCurrentRevisionId,
    };
    expect(() => restorePendingImageMerge(staleBase, pending)).toThrow(/common ancestor changed/);
  });

  it('prepares the same pending merge repeatedly without mutating committed history', () => {
    const repository = createConflictingRepository();
    const original = structuredClone(repository);
    const first = createPendingImageMerge(previewImageBranchMerge(repository, 'darker'));
    const second = createPendingImageMerge(previewImageBranchMerge(repository, 'darker'));

    expect(second).toEqual(first);
    expect(repository).toEqual(original);
  });

  it('validates branch names, duplicate branches, and edit ranges', () => {
    const repository = createImageRepository('portrait.png', importedAt);

    expect(() => createImageBranch(repository, 'bad branch')).toThrow(/Branch names/);
    expect(() => createImageBranch(repository, 'main')).toThrow(/already exists/);
    expect(() => checkoutImageBranch(repository, 'missing')).toThrow(/Unknown branch/);
    expect(isEditSettings({ ...DEFAULT_EDITS, brightness: 201 })).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, rotationQuarterTurns: 4 })).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, rotationQuarterTurns: 1.5 })).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, flipHorizontal: 2 })).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, flipVertical: -1 })).toBe(false);
    expect(() =>
      commitImageRevision(
        repository,
        { ...DEFAULT_EDITS, hue: 181 },
        'Invalid edit',
        firstCommitAt,
      ),
    ).toThrow(/supported ranges/);
  });

  it('validates render limits and every grouped edit tuple without partial acceptance', () => {
    expect(validateRenderOutputDimensions(4, 3)).toEqual({
      width: 4,
      height: 3,
      pixels: 12,
      rgbaBytes: 48,
    });
    for (const dimensions of [
      [0, 1],
      [1, 0],
      [1.5, 1],
      [1, 1.5],
    ] as const) {
      expect(() => validateRenderOutputDimensions(dimensions[0], dimensions[1])).toThrow(
        /positive safe integers/,
      );
    }
    expect(() => validateRenderOutputDimensions(16_385, 1)).toThrow(/edge limit/);
    expect(() => validateRenderOutputDimensions(16_384, 16_384)).toThrow(/pixel count/);

    const levels = {
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 240,
      outputBlack: 5,
      outputWhite: 245,
    };
    expect(isLevelsEditSettings(null)).toBe(false);
    expect(isLevelsEditSettings(levels)).toBe(true);
    for (const invalid of [
      { ...levels, levelsEnabled: 2 },
      { ...levels, inputBlack: -1 },
      { ...levels, inputWhite: 256 },
      { ...levels, outputBlack: -1 },
      { ...levels, outputWhite: 256 },
      { ...levels, inputBlack: 240 },
      { ...levels, outputBlack: 246 },
      { ...levels, levelsEnabled: 0 },
    ]) {
      expect(isLevelsEditSettings(invalid)).toBe(false);
    }

    const gains = {
      channelGainsEnabled: 1,
      redGain: 90,
      greenGain: 110,
      blueGain: 120,
    };
    expect(isChannelGainsEditSettings(null)).toBe(false);
    expect(isChannelGainsEditSettings(gains)).toBe(true);
    for (const invalid of [
      { ...gains, channelGainsEnabled: 2 },
      { ...gains, redGain: -1 },
      { ...gains, greenGain: 401 },
      { ...gains, blueGain: 1.5 },
      { ...gains, channelGainsEnabled: 0 },
    ]) {
      expect(isChannelGainsEditSettings(invalid)).toBe(false);
    }

    const crop = { cropEnabled: 1, cropX: 2, cropY: 3, cropWidth: 20, cropHeight: 10 };
    expect(isCropEditSettings(null)).toBe(false);
    expect(isCropEditSettings(crop)).toBe(true);
    for (const invalid of [
      { ...crop, cropEnabled: 2 },
      { ...crop, cropX: -1 },
      { ...crop, cropY: -1 },
      { ...crop, cropWidth: -1 },
      { ...crop, cropHeight: -1 },
      { ...crop, cropWidth: 0 },
      { ...crop, cropHeight: 0 },
      { ...crop, cropEnabled: 0 },
    ]) {
      expect(isCropEditSettings(invalid)).toBe(false);
    }

    const resize = { resizeEnabled: 1, resizeWidth: 80, resizeHeight: 40 };
    expect(isResizeEditSettings(null)).toBe(false);
    expect(isResizeEditSettings(resize)).toBe(true);
    for (const invalid of [
      { ...resize, resizeEnabled: 2 },
      { ...resize, resizeWidth: -1 },
      { ...resize, resizeHeight: -1 },
      { ...resize, resizeWidth: 0 },
      { ...resize, resizeHeight: 0 },
      { ...resize, resizeWidth: 16_385 },
      { ...resize, resizeEnabled: 0 },
    ]) {
      expect(isResizeEditSettings(invalid)).toBe(false);
    }
    expect(() =>
      validateResizeEditSettings({ ...resize, resizeWidth: 0 }, 'Export resize'),
    ).toThrow(/Export resize/);
    expect(validateResizeEditSettings(resize)).toEqual(resize);
    expect(validateResizeEditSettings(resize)).not.toBe(resize);
    expect(isEditSettings(null)).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, levelsEnabled: 1, inputBlack: 255 })).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, redGain: 90 })).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, cropEnabled: 1 })).toBe(false);
    expect(isEditSettings({ ...DEFAULT_EDITS, resizeEnabled: 1 })).toBe(false);
  });

  it('fails closed for missing repository history while preserving benign query defaults', () => {
    const repository = createImageRepository('portrait.png', importedAt);
    expect(commitImageRevision(repository, DEFAULT_EDITS, '   ', firstCommitAt)).toMatchObject({
      revisions: expect.objectContaining({}),
    });
    expect(getBranchHistory(repository, 'missing')).toEqual([]);
    expect(() => previewImageBranchMerge(repository, 'main')).toThrow(/different branch/);

    const noCurrentHead = { ...repository, branches: {} };
    expect(() => createImageBranch(noCurrentHead, 'experiment')).toThrow(/no revision/);
    expect(() => getCurrentRevision({ ...repository, branches: { main: 'rev-missing' } })).toThrow(
      /Unknown revision/,
    );
    expect(getBranchHistory({ ...repository, branches: { main: 'rev-missing' } })).toEqual([]);

    const independent = createImageRepository('other.png', importedAt + 1);
    const disconnected = {
      ...repository,
      branches: { main: repository.branches.main!, other: independent.branches.main! },
      revisions: { ...repository.revisions, ...independent.revisions },
    };
    expect(
      findCommonImageAncestor(
        disconnected,
        disconnected.branches.main!,
        disconnected.branches.other!,
      ),
    ).toBeNull();
    expect(() => compareImageBranches(disconnected, 'other')).toThrow(/no common ancestor/);
  });

  it('rejects malformed pending scalar and grouped merge resolutions at creation', () => {
    const scalarRepository = createConflictingRepository();
    const scalarPreview = previewImageBranchMerge(scalarRepository, 'darker');
    for (const resolutions of [
      { unknown: { choice: 'custom', value: 100 } },
      { brightness: null },
      { hue: { choice: 'custom', value: 1 } },
      { brightness: { choice: 'unsupported', value: 100 } },
      { brightness: { choice: 'custom', value: 201 } },
      { brightness: { choice: 'current', value: 80 } },
      { brightness: { choice: 'incoming', value: 120 } },
    ]) {
      expect(() => createPendingImageMerge(scalarPreview, resolutions as never)).toThrow();
    }

    const groupedRepository = createGroupedConflictingRepository();
    const preview = previewImageBranchMerge(groupedRepository, 'tone');
    const noGroupedConflict = scalarPreview;
    const invalidGroupedResolutions: Array<() => unknown> = [
      () =>
        createPendingImageMerge(
          noGroupedConflict,
          {},
          {
            choice: 'custom',
            value: { cropEnabled: 1, cropX: 0, cropY: 0, cropWidth: 1, cropHeight: 1 },
          },
        ),
      () => createPendingImageMerge(preview, {}, { choice: 'unsupported', value: null } as never),
      () => createPendingImageMerge(preview, {}, { choice: 'custom', value: null } as never),
      () =>
        createPendingImageMerge(
          preview,
          {},
          {
            choice: 'current',
            value: { ...preview.cropConflict!.incoming },
          },
        ),
      () =>
        createPendingImageMerge(
          preview,
          {},
          {
            choice: 'incoming',
            value: { ...preview.cropConflict!.current },
          },
        ),
      () =>
        createPendingImageMerge(noGroupedConflict, {}, null, {
          choice: 'custom',
          value: { resizeEnabled: 1, resizeWidth: 1, resizeHeight: 1 },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, {
          choice: 'unsupported',
          value: { ...preview.resizeConflict!.current },
        } as never),
      () =>
        createPendingImageMerge(preview, {}, null, {
          choice: 'current',
          value: { resizeEnabled: 1, resizeWidth: 0, resizeHeight: 1 },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, {
          choice: 'current',
          value: { ...preview.resizeConflict!.incoming },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, {
          choice: 'incoming',
          value: { ...preview.resizeConflict!.current },
        }),
      () =>
        createPendingImageMerge(noGroupedConflict, {}, null, null, {
          choice: 'custom',
          value: { levelsEnabled: 1, inputBlack: 1, inputWhite: 2, outputBlack: 3, outputWhite: 4 },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, null, {
          choice: 'unsupported',
          value: { ...preview.levelsConflict!.current },
        } as never),
      () =>
        createPendingImageMerge(preview, {}, null, null, {
          choice: 'custom',
          value: {
            levelsEnabled: 1,
            inputBlack: 5,
            inputWhite: 5,
            outputBlack: 0,
            outputWhite: 255,
          },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, null, {
          choice: 'current',
          value: { ...preview.levelsConflict!.incoming },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, null, {
          choice: 'incoming',
          value: { ...preview.levelsConflict!.current },
        }),
      () =>
        createPendingImageMerge(noGroupedConflict, {}, null, null, null, {
          choice: 'custom',
          value: { channelGainsEnabled: 1, redGain: 90, greenGain: 100, blueGain: 110 },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, null, null, {
          choice: 'unsupported',
          value: { ...preview.channelGainsConflict!.current },
        } as never),
      () =>
        createPendingImageMerge(preview, {}, null, null, null, {
          choice: 'custom',
          value: { channelGainsEnabled: 0, redGain: 90, greenGain: 100, blueGain: 110 },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, null, null, {
          choice: 'current',
          value: { ...preview.channelGainsConflict!.incoming },
        }),
      () =>
        createPendingImageMerge(preview, {}, null, null, null, {
          choice: 'incoming',
          value: { ...preview.channelGainsConflict!.current },
        }),
    ];
    for (const createInvalidResolution of invalidGroupedResolutions) {
      expect(createInvalidResolution).toThrow();
    }
  });

  it('rejects every malformed persisted merge resolution without applying partial state', () => {
    const repository = createGroupedConflictingRepository();
    const preview = previewImageBranchMerge(repository, 'tone');
    const pending = createPendingImageMerge(preview);
    expect(() => restorePendingImageMerge(repository, null)).toThrow(/malformed/);

    const malformedTopLevel: Array<Record<string, unknown>> = [
      { ...pending, currentBranch: 1 },
      { ...pending, incomingBranch: 1 },
      { ...pending, expectedCurrentRevisionId: 1 },
      { ...pending, expectedIncomingRevisionId: 1 },
      { ...pending, expectedBaseRevisionId: 1 },
      { ...pending, resolutions: null },
      { ...pending, cropResolution: 1 },
      { ...pending, resizeResolution: 1 },
      { ...pending, levelsResolution: 1 },
      { ...pending, channelGainsResolution: 1 },
    ];
    for (const malformed of malformedTopLevel) {
      expect(() => restorePendingImageMerge(repository, malformed)).toThrow(/malformed/);
    }

    expect(() =>
      restorePendingImageMerge(repository, { ...pending, currentBranch: 'tone' }),
    ).toThrow(/current branch/);
    expect(() =>
      restorePendingImageMerge(repository, { ...pending, incomingBranch: 'main' }),
    ).toThrow(/itself/);

    const malformedResolutions: Array<Record<string, unknown>> = [
      { ...pending, resolutions: { unknown: { choice: 'custom', value: 1 } } },
      { ...pending, resolutions: { hue: { choice: 'custom', value: 1 } } },
      { ...pending, resolutions: { brightness: null } },
      { ...pending, resolutions: { brightness: { choice: 'unsupported', value: 100 } } },
      { ...pending, resolutions: { brightness: { choice: 'custom', value: 201 } } },
      { ...pending, resolutions: { brightness: { choice: 'current', value: 80 } } },
      { ...pending, resolutions: { brightness: { choice: 'incoming', value: 120 } } },
      { ...pending, cropResolution: { choice: 'unsupported', value: null } },
      { ...pending, cropResolution: { choice: 'custom', value: null } },
      {
        ...pending,
        cropResolution: { choice: 'current', value: { ...preview.cropConflict!.incoming } },
      },
      {
        ...pending,
        cropResolution: { choice: 'incoming', value: { ...preview.cropConflict!.current } },
      },
      {
        ...pending,
        resizeResolution: { choice: 'unsupported', value: { ...preview.resizeConflict!.current } },
      },
      {
        ...pending,
        resizeResolution: {
          choice: 'custom',
          value: { resizeEnabled: 1, resizeWidth: 0, resizeHeight: 1 },
        },
      },
      {
        ...pending,
        resizeResolution: { choice: 'current', value: { ...preview.resizeConflict!.incoming } },
      },
      {
        ...pending,
        resizeResolution: { choice: 'incoming', value: { ...preview.resizeConflict!.current } },
      },
      {
        ...pending,
        levelsResolution: { choice: 'unsupported', value: { ...preview.levelsConflict!.current } },
      },
      {
        ...pending,
        levelsResolution: {
          choice: 'custom',
          value: {
            levelsEnabled: 1,
            inputBlack: 5,
            inputWhite: 5,
            outputBlack: 0,
            outputWhite: 255,
          },
        },
      },
      {
        ...pending,
        levelsResolution: { choice: 'current', value: { ...preview.levelsConflict!.incoming } },
      },
      {
        ...pending,
        levelsResolution: { choice: 'incoming', value: { ...preview.levelsConflict!.current } },
      },
      {
        ...pending,
        channelGainsResolution: {
          choice: 'unsupported',
          value: { ...preview.channelGainsConflict!.current },
        },
      },
      {
        ...pending,
        channelGainsResolution: {
          choice: 'custom',
          value: { channelGainsEnabled: 0, redGain: 90, greenGain: 100, blueGain: 110 },
        },
      },
      {
        ...pending,
        channelGainsResolution: {
          choice: 'current',
          value: { ...preview.channelGainsConflict!.incoming },
        },
      },
      {
        ...pending,
        channelGainsResolution: {
          choice: 'incoming',
          value: { ...preview.channelGainsConflict!.current },
        },
      },
    ];
    for (const malformed of malformedResolutions) {
      expect(() => restorePendingImageMerge(repository, malformed)).toThrow();
    }
  });

  it('rejects malformed, disconnected, cyclic, and missing merge-parent graphs', () => {
    const repository = createImageRepository('portrait.png', importedAt);
    expect(isImageRepositoryState(repository)).toBe(true);

    const headId = repository.branches.main;
    expect(headId).toBeDefined();
    if (!headId) return;

    const missingParent = structuredClone(repository);
    missingParent.revisions[headId] = {
      ...missingParent.revisions[headId]!,
      parentId: 'rev-missing',
    };
    expect(isImageRepositoryState(missingParent)).toBe(false);

    const missingMergeParent = structuredClone(repository);
    missingMergeParent.revisions[headId] = {
      ...missingMergeParent.revisions[headId]!,
      mergeParentId: 'rev-missing',
    };
    expect(isImageRepositoryState(missingMergeParent)).toBe(false);

    const cycle = structuredClone(repository);
    cycle.revisions[headId] = { ...cycle.revisions[headId]!, parentId: headId };
    expect(isImageRepositoryState(cycle)).toBe(false);

    const disconnected = structuredClone(repository);
    disconnected.revisions['rev-orphan'] = {
      id: 'rev-orphan',
      parentId: null,
      branch: 'orphan',
      message: 'Orphan',
      createdAt: new Date(importedAt).toISOString(),
      edits: { ...DEFAULT_EDITS },
    };
    expect(isImageRepositoryState(disconnected)).toBe(false);

    expect(isImageRepositoryState({ currentBranch: 'main', branches: {}, revisions: {} })).toBe(
      false,
    );
  });

  it('rejects malformed repository records field by field', () => {
    const repository = createImageRepository('portrait.png', importedAt);
    const headId = repository.branches.main!;
    const head = repository.revisions[headId]!;
    const withRevision = (revision: unknown) => ({
      ...repository,
      revisions: { [headId]: revision },
    });
    const malformedStates: unknown[] = [
      null,
      [],
      { ...repository, currentBranch: 1 },
      { ...repository, branches: null },
      { ...repository, revisions: null },
      { ...repository, branches: { main: null } },
      withRevision(null),
      withRevision({ ...head, id: 'rev-other' }),
      withRevision({ ...head, branch: 1 }),
      withRevision({ ...head, message: 1 }),
      withRevision({ ...head, createdAt: 1 }),
      withRevision({ ...head, createdAt: 'not-a-timestamp' }),
      withRevision({ ...head, edits: { ...DEFAULT_EDITS, brightness: 201 } }),
      withRevision({ ...head, parentId: 1 }),
      withRevision({ ...head, mergeParentId: null }),
      { ...repository, branches: { '': headId } },
      { ...repository, branches: { main: 1 } },
      { ...repository, branches: { main: 'rev-missing' } },
    ];
    for (const malformed of malformedStates) {
      expect(isImageRepositoryState(malformed)).toBe(false);
    }
  });

  it('compares every non-destructive edit setting', () => {
    expect(editsEqual(DEFAULT_EDITS, { ...DEFAULT_EDITS })).toBe(true);
    expect(editsEqual(DEFAULT_EDITS, { ...DEFAULT_EDITS, hue: 20 })).toBe(false);
  });
});
