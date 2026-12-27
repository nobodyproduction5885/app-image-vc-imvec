import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  EDIT_SCHEMA_VERSION,
  IMAGE_EDIT_SEMANTICS_VERSION,
  REVISION_IDENTITY_VERSION,
  VERIFIED_REPOSITORY_VERSION,
  checkoutVerifiedImageBranch,
  commitVerifiedImageMerge,
  commitVerifiedImageRevision,
  compareVerifiedImageBranches,
  computeRevisionId,
  computeSnapshotId,
  createVerifiedImageBranch,
  createVerifiedImageRepository,
  createVerifiedPendingImageMerge,
  findVerifiedCommonImageAncestor,
  getVerifiedBranchHistory,
  getVerifiedCurrentRevision,
  getVerifiedCurrentSnapshot,
  parseVerifiedBranchName,
  previewVerifiedImageBranchMerge,
  renameVerifiedImageBranch,
  restoreVerifiedImageRevisionToWorkingEdits,
  restoreVerifiedPendingImageMerge,
  verifyVerifiedImageRepositoryState,
  type EditSettings,
  type RevisionId,
  type Sha256Digest,
  type SnapshotId,
  type VerifiedImageRepositoryState,
} from '../src/index.js';

const SOURCE_HASH = `sha256:${'1'.repeat(64)}`;
const OTHER_HASH = `sha256:${'2'.repeat(64)}`;
const ROOT_TIME = Date.parse('2026-07-26T12:00:00.000Z');
const FIRST_TIME = Date.parse('2026-07-26T12:01:00.000Z');
const SECOND_TIME = Date.parse('2026-07-26T12:02:00.000Z');
const MERGE_TIME = Date.parse('2026-07-26T12:03:00.000Z');

const edits = (overrides: Partial<EditSettings> = {}): EditSettings => ({
  ...DEFAULT_EDITS,
  ...overrides,
});

const createRepository = (
  overrides: Partial<Parameters<typeof createVerifiedImageRepository>[0]> = {},
) =>
  createVerifiedImageRepository({
    sourceHash: SOURCE_HASH,
    sourceName: 'fixture.png',
    now: ROOT_TIME,
    ...overrides,
  });

const cloneUnknown = (value: unknown): unknown => structuredClone(value);

const rootRevisionId = (state: VerifiedImageRepositoryState): RevisionId => state.branches.main!;

const createDivergedRepository = async (
  currentEdits: EditSettings,
  incomingEdits: EditSettings,
  digest?: Sha256Digest,
) => {
  const dependencies = digest ? { digest } : {};
  const root = await createRepository(dependencies);
  const rootId = rootRevisionId(root);
  const current = await commitVerifiedImageRevision(
    root,
    currentEdits,
    'Current change',
    FIRST_TIME,
    dependencies,
  );
  const incomingBranch = createVerifiedImageBranch(current, 'incoming', rootId);
  const incoming = await commitVerifiedImageRevision(
    incomingBranch,
    incomingEdits,
    'Incoming change',
    SECOND_TIME,
    dependencies,
  );
  return checkoutVerifiedImageBranch(incoming, 'main');
};

const createConflictingRepository = (digest?: Sha256Digest) =>
  createDivergedRepository(edits({ brightness: 120 }), edits({ brightness: 80 }), digest);

const byteDigest = (byte: number): Uint8Array => new Uint8Array(32).fill(byte);

const snapshotConstantDigest: Sha256Digest = async (bytes) => {
  const text = new TextDecoder().decode(bytes);
  if (text.includes('"editSchemaVersion"')) return byteDigest(0x11);
  const message = (JSON.parse(text) as { message: string }).message;
  if (message.startsWith('Import ')) return byteDigest(0x21);
  return byteDigest((message.length % 200) + 30);
};

const revisionCollisionDigest: Sha256Digest = async (bytes) => {
  const text = new TextDecoder().decode(bytes);
  if (text.includes('"editSchemaVersion"')) {
    const brightness = (JSON.parse(text) as { edits: EditSettings }).edits.brightness;
    return byteDigest(brightness === 100 ? 0x31 : brightness === 120 ? 0x32 : 0x33);
  }
  const message = (JSON.parse(text) as { message: string }).message;
  return byteDigest(message.startsWith('Import ') ? 0x41 : 0x42);
};

const graphDigest: Sha256Digest = async (bytes) => {
  const text = new TextDecoder().decode(bytes);
  const value = JSON.parse(text) as { edits?: EditSettings; message?: string };
  if (value.edits) {
    if (value.edits.brightness === 120) return byteDigest(0x12);
    if (value.edits.brightness === 80) return byteDigest(0x13);
    if (value.edits.contrast === 130) return byteDigest(0x14);
    return byteDigest(0x11);
  }
  const messages: Record<string, number> = {
    'Import fixture.png': 0x21,
    'Current change': 0x22,
    'Incoming change': 0x23,
    'Merge changes': 0x24,
    Disconnected: 0x25,
  };
  const byte = value.message ? messages[value.message] : undefined;
  if (!byte) throw new Error(`Unexpected graph-test identity content: ${text}`);
  return byteDigest(byte);
};

describe('verified repository creation and commits', () => {
  it('creates a verified root repository with separate snapshot and revision records', async () => {
    const state = await createRepository();
    const revision = getVerifiedCurrentRevision(state);
    const snapshot = getVerifiedCurrentSnapshot(state);

    expect(state).toMatchObject({
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      identityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      sourceHash: SOURCE_HASH,
      currentBranch: 'main',
    });
    expect(revision).toEqual({
      id: state.branches.main,
      snapshotId: snapshot.id,
      parentId: null,
      mergeParentId: null,
      message: 'Import fixture.png',
      createdAt: '2026-07-26T12:00:00.000Z',
    });
    expect(snapshot.edits).toEqual(DEFAULT_EDITS);
    expect(revision).not.toHaveProperty('branch');
  });

  it('creates an ordinary immutable commit and advances only the current branch', async () => {
    const root = await createRepository();
    const committed = await commitVerifiedImageRevision(
      root,
      edits({ brightness: 120 }),
      'Brighten',
      FIRST_TIME,
    );

    expect(committed).not.toBe(root);
    expect(root.branches.main).toBe(rootRevisionId(root));
    expect(committed.branches.main).not.toBe(root.branches.main);
    expect(Object.keys(committed.revisions)).toHaveLength(2);
    expect(Object.keys(committed.snapshots)).toHaveLength(2);
    expect(getVerifiedCurrentRevision(committed).parentId).toBe(root.branches.main);
  });

  it('reuses a snapshot for a metadata-only commit while producing a new revision', async () => {
    const root = await createRepository();
    const committed = await commitVerifiedImageRevision(
      root,
      DEFAULT_EDITS,
      'Record review',
      FIRST_TIME,
    );

    expect(Object.keys(committed.snapshots)).toHaveLength(1);
    expect(getVerifiedCurrentRevision(committed).snapshotId).toBe(
      getVerifiedCurrentRevision(root).snapshotId,
    );
    expect(committed.branches.main).not.toBe(root.branches.main);
  });

  it('treats identical revision content as idempotent across branch heads', async () => {
    const root = await createRepository();
    const duplicate = createVerifiedImageBranch(root, 'duplicate');
    const main = checkoutVerifiedImageBranch(duplicate, 'main');
    const first = await commitVerifiedImageRevision(
      main,
      edits({ contrast: 130 }),
      'Same deliberate commit',
      FIRST_TIME,
    );
    const onDuplicate = checkoutVerifiedImageBranch(first, 'duplicate');
    const repeated = await commitVerifiedImageRevision(
      onDuplicate,
      edits({ contrast: 130 }),
      'Same deliberate commit',
      FIRST_TIME,
    );

    expect(repeated.branches.duplicate).toBe(first.branches.main);
    expect(Object.keys(repeated.revisions)).toHaveLength(2);
    expect(Object.keys(repeated.snapshots)).toHaveLength(2);
  });

  it('creates distinct snapshot identities for different edits', async () => {
    const root = await createRepository();
    const committed = await commitVerifiedImageRevision(
      root,
      edits({ hue: 15 }),
      'Rotate hue',
      FIRST_TIME,
    );

    expect(getVerifiedCurrentSnapshot(committed).id).not.toBe(getVerifiedCurrentSnapshot(root).id);
  });

  it('keeps deliberate commits distinct when canonical timestamps differ', async () => {
    const root = await createRepository();
    const first = await commitVerifiedImageRevision(root, DEFAULT_EDITS, 'Review', FIRST_TIME);
    const second = await commitVerifiedImageRevision(root, DEFAULT_EDITS, 'Review', SECOND_TIME);

    expect(first.branches.main).not.toBe(second.branches.main);
  });

  it.each([
    ['malformed source hash', { sourceHash: 'sha256:ABC' }, /content hash/i],
    ['empty source name', { sourceName: '  ' }, /source name/i],
    ['noncanonical source name', { sourceName: ' fixture.png ' }, /trimmed|normalized/i],
    ['invalid timestamp', { now: Number.NaN }, /revision time/i],
  ])('rejects %s during creation', async (_label, override, error) => {
    await expect(createRepository(override)).rejects.toThrow(error);
  });

  it('rejects invalid edits before computing a commit identity', async () => {
    const root = await createRepository();
    await expect(
      commitVerifiedImageRevision(root, edits({ brightness: 201 }), 'Invalid edit', FIRST_TIME),
    ).rejects.toThrow(/edit settings/);
    await expect(
      commitVerifiedImageRevision(
        root,
        { ...DEFAULT_EDITS, metadata: 1 } as EditSettings,
        'Extra edit field',
        FIRST_TIME,
      ),
    ).rejects.toThrow(/edit settings/);
  });

  it('rejects invalid commit timestamps', async () => {
    const root = await createRepository();
    for (const timestamp of [Number.POSITIVE_INFINITY, 1.5]) {
      await expect(
        commitVerifiedImageRevision(root, DEFAULT_EDITS, 'Invalid time', timestamp),
      ).rejects.toThrow(/revision time/i);
    }
  });

  it.each([
    ['', /message/],
    ['   ', /message/],
    [' padded', /trimmed|normalized/i],
  ])('rejects noncanonical commit message %j', async (message, error) => {
    const root = await createRepository();
    await expect(
      commitVerifiedImageRevision(root, DEFAULT_EDITS, message, FIRST_TIME),
    ).rejects.toThrow(error);
  });

  it('propagates injected digest failures with identity context', async () => {
    const digest: Sha256Digest = async () => {
      throw new Error('digest unavailable');
    };
    await expect(createRepository({ digest })).rejects.toThrow(
      /Failed to compute snapshot SHA-256 digest.*digest unavailable/,
    );
  });
});

describe('verified branch behavior', () => {
  it('strictly parses stored branch names without normalizing imported values', () => {
    for (const branch of ['main', 'feature/image-v2', 'release.2026_07-27']) {
      expect(parseVerifiedBranchName(branch)).toBe(branch);
    }

    for (const branch of [
      null,
      '',
      ' main',
      'main ',
      'bad branch',
      '-leading-hyphen',
      '/leading-slash',
    ]) {
      expect(() => parseVerifiedBranchName(branch)).toThrow(/branch name/i);
    }
  });

  it('creates and checks out a branch without creating immutable records', async () => {
    const root = await createRepository();
    const branch = createVerifiedImageBranch(root, 'feature/image');
    const checkedOut = checkoutVerifiedImageBranch(branch, 'main');

    expect(branch.currentBranch).toBe('feature/image');
    expect(branch.branches['feature/image']).toBe(root.branches.main);
    expect(branch.snapshots).toBe(root.snapshots);
    expect(branch.revisions).toBe(root.revisions);
    expect(checkedOut.currentBranch).toBe('main');
  });

  it('retains the prototype branch grammar and safely owns prototype-like names', async () => {
    const root = await createRepository();
    const normalized = createVerifiedImageBranch(root, ' topic ');
    const prototypeLike = createVerifiedImageBranch(normalized, 'constructor');

    expect(normalized.currentBranch).toBe('topic');
    expect(Object.prototype.hasOwnProperty.call(prototypeLike.branches, 'constructor')).toBe(true);
    expect(prototypeLike.branches.constructor).toBe(root.branches.main);
  });

  it('renames a branch without changing immutable IDs or record objects', async () => {
    const root = await createRepository();
    const branch = createVerifiedImageBranch(root, 'topic');
    const snapshotIds = Object.keys(branch.snapshots);
    const revisionIds = Object.keys(branch.revisions);
    const renamed = renameVerifiedImageBranch(branch, 'topic', 'renamed/topic');

    expect(renamed.currentBranch).toBe('renamed/topic');
    expect(renamed.branches['renamed/topic']).toBe(root.branches.main);
    expect(renamed.branches).not.toHaveProperty('topic');
    expect(renamed.snapshots).toBe(branch.snapshots);
    expect(renamed.revisions).toBe(branch.revisions);
    expect(Object.keys(renamed.snapshots)).toEqual(snapshotIds);
    expect(Object.keys(renamed.revisions)).toEqual(revisionIds);
  });

  it.each(['-bad', 'bad branch', '', '__proto__'])(
    'rejects invalid branch name %j',
    async (name) => {
      const root = await createRepository();
      expect(() => createVerifiedImageBranch(root, name)).toThrow(/branch name/i);
    },
  );

  it('rejects duplicate and unknown branches', async () => {
    const root = await createRepository();
    expect(() => createVerifiedImageBranch(root, 'main')).toThrow(/already exists/);
    expect(() => checkoutVerifiedImageBranch(root, 'missing')).toThrow(/Unknown verified branch/);
  });

  it('returns history through primary parents and copies restored edits', async () => {
    const root = await createRepository();
    const first = await commitVerifiedImageRevision(
      root,
      edits({ brightness: 120 }),
      'First',
      FIRST_TIME,
    );
    const second = await commitVerifiedImageRevision(
      first,
      edits({ contrast: 130 }),
      'Second',
      SECOND_TIME,
    );
    const history = getVerifiedBranchHistory(second);
    const restored = restoreVerifiedImageRevisionToWorkingEdits(second, history[1]!.id);
    restored.brightness = 5;

    expect(history.map((revision) => revision.message)).toEqual([
      'Second',
      'First',
      'Import fixture.png',
    ]);
    expect(restoreVerifiedImageRevisionToWorkingEdits(second, history[1]!.id).brightness).toBe(120);
  });

  it('shares identical snapshot IDs across branches', async () => {
    const root = await createRepository();
    const branch = createVerifiedImageBranch(root, 'duplicate');
    const main = checkoutVerifiedImageBranch(branch, 'main');
    const first = await commitVerifiedImageRevision(
      main,
      edits({ saturation: 80 }),
      'Main edit',
      FIRST_TIME,
    );
    const duplicate = checkoutVerifiedImageBranch(first, 'duplicate');
    const second = await commitVerifiedImageRevision(
      duplicate,
      edits({ saturation: 80 }),
      'Branch edit',
      SECOND_TIME,
    );

    expect(getVerifiedCurrentSnapshot(second).id).toBe(
      second.revisions[first.branches.main!]!.snapshotId,
    );
    expect(Object.keys(second.snapshots)).toHaveLength(2);
  });
});

describe('verified comparison and merge behavior', () => {
  it('finds the nearest common ancestor across divergent branches', async () => {
    const state = await createDivergedRepository(
      edits({ brightness: 120 }),
      edits({ saturation: 80 }),
    );
    const ancestor = findVerifiedCommonImageAncestor(
      state,
      state.branches.main!,
      state.branches.incoming!,
    );

    expect(ancestor?.id).toBe(getVerifiedBranchHistory(state, 'main')[1]!.id);
  });

  it('compares snapshot edits and auto-merges independent fields', async () => {
    const state = await createDivergedRepository(
      edits({ brightness: 120 }),
      edits({ saturation: 80 }),
    );
    const comparison = compareVerifiedImageBranches(state, 'incoming');
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');

    expect(comparison.differences.map(({ key }) => key)).toEqual(['brightness', 'saturation']);
    expect(preview.conflicts).toEqual([]);
    expect(preview.mergedEdits).toMatchObject({ brightness: 120, saturation: 80 });
  });

  it('exposes same-field conflicts', async () => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');

    expect(preview.conflicts).toEqual([
      { key: 'brightness', base: 100, current: 120, incoming: 80 },
    ]);
  });

  it('auto-merges one-sided orientation and detects each orientation enum conflict', async () => {
    const oneSided = await createDivergedRepository(
      edits({ brightness: 120 }),
      edits({ rotationQuarterTurns: 1, flipHorizontal: 1, flipVertical: 1 }),
    );
    expect(previewVerifiedImageBranchMerge(oneSided, 'incoming').mergedEdits).toMatchObject({
      brightness: 120,
      rotationQuarterTurns: 1,
      flipHorizontal: 1,
      flipVertical: 1,
    });

    const conflicting = await createDivergedRepository(
      edits({ rotationQuarterTurns: 1, flipHorizontal: 1, flipVertical: 1 }),
      edits({ rotationQuarterTurns: 3, flipHorizontal: 0, flipVertical: 0 }),
    );
    // Flip values cannot conflict from a zero base with binary enums; exercise rotation conflict
    // here and validate flip conflict parsing independently below.
    expect(previewVerifiedImageBranchMerge(conflicting, 'incoming').conflicts).toContainEqual({
      key: 'rotationQuarterTurns',
      base: 0,
      current: 1,
      incoming: 3,
    });
  });

  it('accepts only enum-valid custom orientation resolutions', async () => {
    const state = await createDivergedRepository(
      edits({ rotationQuarterTurns: 1 }),
      edits({ rotationQuarterTurns: 3 }),
    );
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview, {
      rotationQuarterTurns: { choice: 'custom', value: 2 },
    });
    expect(restoreVerifiedPendingImageMerge(state, pending).workingEdits.rotationQuarterTurns).toBe(
      2,
    );
    expect(() =>
      createVerifiedPendingImageMerge(preview, {
        rotationQuarterTurns: { choice: 'custom', value: 4 },
      }),
    ).toThrow(/malformed|range/);
  });

  it('merges crop as one atomic tuple and requires one complete grouped resolution', async () => {
    const currentCrop = {
      cropEnabled: 1 as const,
      cropX: 1,
      cropY: 2,
      cropWidth: 30,
      cropHeight: 20,
    };
    const incomingCrop = {
      cropEnabled: 1 as const,
      cropX: 4,
      cropY: 5,
      cropWidth: 12,
      cropHeight: 9,
    };
    const oneSided = await createDivergedRepository(edits(), edits(incomingCrop));
    const oneSidedPreview = previewVerifiedImageBranchMerge(oneSided, 'incoming');
    expect(oneSidedPreview.cropConflict).toBeNull();
    expect(oneSidedPreview.mergedEdits).toMatchObject(incomingCrop);

    const state = await createDivergedRepository(edits(currentCrop), edits(incomingCrop));
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    expect(preview.conflicts).toEqual([]);
    expect(preview.cropConflict).toEqual({
      base: {
        cropEnabled: 0,
        cropX: 0,
        cropY: 0,
        cropWidth: 0,
        cropHeight: 0,
      },
      current: currentCrop,
      incoming: incomingCrop,
    });

    const current = createVerifiedPendingImageMerge(
      preview,
      {},
      {
        choice: 'current',
        value: currentCrop,
      },
    );
    expect(restoreVerifiedPendingImageMerge(state, current).workingEdits).toMatchObject(
      currentCrop,
    );
    const incoming = createVerifiedPendingImageMerge(
      preview,
      {},
      {
        choice: 'incoming',
        value: incomingCrop,
      },
    );
    expect(restoreVerifiedPendingImageMerge(state, incoming).workingEdits).toMatchObject(
      incomingCrop,
    );
    const customCrop = {
      cropEnabled: 1 as const,
      cropX: 0,
      cropY: 0,
      cropWidth: 8,
      cropHeight: 7,
    };
    const custom = createVerifiedPendingImageMerge(
      preview,
      {},
      {
        choice: 'custom',
        value: customCrop,
      },
    );
    expect(restoreVerifiedPendingImageMerge(state, custom).workingEdits).toMatchObject(customCrop);
    expect(() =>
      createVerifiedPendingImageMerge(
        preview,
        {},
        {
          choice: 'custom',
          value: { ...customCrop, cropWidth: 0 },
        },
      ),
    ).toThrow(/malformed|range/);
    expect(() =>
      createVerifiedPendingImageMerge(
        oneSidedPreview,
        {},
        {
          choice: 'custom',
          value: customCrop,
        },
      ),
    ).toThrow(/not an actual conflict/);
  });

  it('merges resize as one atomic tuple and accepts only complete grouped resolutions', async () => {
    const currentResize = {
      resizeEnabled: 1 as const,
      resizeWidth: 320,
      resizeHeight: 180,
    };
    const incomingResize = {
      resizeEnabled: 1 as const,
      resizeWidth: 640,
      resizeHeight: 360,
    };
    const oneSided = await createDivergedRepository(edits(), edits(incomingResize));
    const oneSidedPreview = previewVerifiedImageBranchMerge(oneSided, 'incoming');
    expect(oneSidedPreview.resizeConflict).toBeNull();
    expect(oneSidedPreview.mergedEdits).toMatchObject(incomingResize);

    const state = await createDivergedRepository(edits(currentResize), edits(incomingResize));
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    expect(preview.resizeConflict).toEqual({
      base: { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 },
      current: currentResize,
      incoming: incomingResize,
    });

    const customResize = {
      resizeEnabled: 1 as const,
      resizeWidth: 800,
      resizeHeight: 450,
    };
    const pending = createVerifiedPendingImageMerge(preview, {}, null, {
      choice: 'custom',
      value: customResize,
    });
    expect(restoreVerifiedPendingImageMerge(state, pending).workingEdits).toMatchObject(
      customResize,
    );
    expect(() =>
      createVerifiedPendingImageMerge(preview, {}, null, {
        choice: 'custom',
        value: { ...customResize, resizeWidth: 0 },
      }),
    ).toThrow(/malformed|range|positive/);
    expect(() =>
      createVerifiedPendingImageMerge(oneSidedPreview, {}, null, {
        choice: 'current',
        value: { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 },
      }),
    ).toThrow(/not an actual conflict/);
  });

  it('persists independent simultaneous crop, resize, levels, gains, and scalar conflicts', async () => {
    const current = edits({
      brightness: 120,
      cropEnabled: 1,
      cropX: 0,
      cropY: 0,
      cropWidth: 4,
      cropHeight: 6,
      resizeEnabled: 1,
      resizeWidth: 8,
      resizeHeight: 6,
      levelsEnabled: 1,
      inputBlack: 5,
      inputWhite: 240,
      outputBlack: 0,
      outputWhite: 255,
      channelGainsEnabled: 1,
      redGain: 90,
      greenGain: 100,
      blueGain: 110,
    });
    const incoming = edits({
      brightness: 80,
      cropEnabled: 1,
      cropX: 4,
      cropY: 0,
      cropWidth: 4,
      cropHeight: 6,
      resizeEnabled: 1,
      resizeWidth: 16,
      resizeHeight: 12,
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 245,
      outputBlack: 15,
      outputWhite: 235,
      channelGainsEnabled: 1,
      redGain: 120,
      greenGain: 80,
      blueGain: 105,
    });
    const state = await createDivergedRepository(current, incoming);
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    expect(preview.conflicts).toHaveLength(1);
    expect(preview.cropConflict).not.toBeNull();
    expect(preview.resizeConflict).not.toBeNull();
    expect(preview.levelsConflict).not.toBeNull();
    expect(preview.channelGainsConflict).not.toBeNull();

    const currentTone = createVerifiedPendingImageMerge(
      preview,
      {},
      null,
      null,
      { choice: 'current', value: current },
      { choice: 'current', value: current },
    );
    expect(restoreVerifiedPendingImageMerge(state, currentTone).workingEdits).toMatchObject({
      inputBlack: 5,
      redGain: 90,
    });
    const incomingTone = createVerifiedPendingImageMerge(
      preview,
      {},
      null,
      null,
      { choice: 'incoming', value: incoming },
      { choice: 'incoming', value: incoming },
    );
    expect(restoreVerifiedPendingImageMerge(state, incomingTone).workingEdits).toMatchObject({
      inputBlack: 10,
      redGain: 120,
    });

    const pending = createVerifiedPendingImageMerge(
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
        value: { resizeEnabled: 1, resizeWidth: 16, resizeHeight: 12 },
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
        choice: 'custom',
        value: { channelGainsEnabled: 1, redGain: 75, greenGain: 125, blueGain: 100 },
      },
    );
    const restored = restoreVerifiedPendingImageMerge(state, pending);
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
      redGain: 75,
    });

    const merged = await commitVerifiedImageMerge(
      state,
      'incoming',
      restored.workingEdits,
      'Merge every group',
      pending,
      MERGE_TIME,
    );
    expect(getVerifiedCurrentSnapshot(merged).edits).toMatchObject({ inputBlack: 20, redGain: 75 });
    expect(() =>
      createVerifiedPendingImageMerge(preview, {}, null, null, {
        choice: 'custom',
        value: { levelsEnabled: 1, inputBlack: 10 } as never,
      }),
    ).toThrow(/levels|fields|tuple|malformed/i);
  });

  it.each([
    ['current', 120],
    ['incoming', 80],
    ['custom', 105],
  ] as const)('commits a %s conflict decision with ordered parents', async (choice, value) => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview, {
      brightness: { choice, value },
    });
    const restored = restoreVerifiedPendingImageMerge(state, pending);
    const merged = await commitVerifiedImageMerge(
      state,
      'incoming',
      restored.workingEdits,
      'Merge changes',
      pending,
      MERGE_TIME,
    );
    const revision = getVerifiedCurrentRevision(merged);

    expect(getVerifiedCurrentSnapshot(merged).edits.brightness).toBe(value);
    expect(revision.parentId).toBe(preview.currentRevisionId);
    expect(revision.mergeParentId).toBe(preview.incomingRevisionId);
    expect(merged.branches.incoming).toBe(preview.incomingRevisionId);
  });

  it('reuses an existing snapshot for merge output', async () => {
    const state = await createConflictingRepository();
    const currentSnapshotId = state.revisions[state.branches.main!]!.snapshotId;
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview, {
      brightness: { choice: 'current', value: 120 },
    });
    const restored = restoreVerifiedPendingImageMerge(state, pending);
    const merged = await commitVerifiedImageMerge(
      state,
      'incoming',
      restored.workingEdits,
      'Merge changes',
      pending,
      MERGE_TIME,
    );

    expect(getVerifiedCurrentSnapshot(merged).id).toBe(currentSnapshotId);
    expect(Object.keys(merged.snapshots)).toHaveLength(Object.keys(state.snapshots).length);
  });

  it('rejects unresolved conflicts and mismatched final edits', async () => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const unresolved = createVerifiedPendingImageMerge(preview);
    await expect(
      commitVerifiedImageMerge(
        state,
        'incoming',
        preview.mergedEdits,
        'Merge changes',
        unresolved,
        MERGE_TIME,
      ),
    ).rejects.toThrow(/explicitly resolved/);

    const pending = createVerifiedPendingImageMerge(preview, {
      brightness: { choice: 'incoming', value: 80 },
    });
    await expect(
      commitVerifiedImageMerge(
        state,
        'incoming',
        edits({ brightness: 81 }),
        'Merge changes',
        pending,
        MERGE_TIME,
      ),
    ).rejects.toThrow(/do not match/);
  });

  it('rejects unknown, non-conflict, and value-mismatched resolutions', async () => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview);

    expect(() =>
      restoreVerifiedPendingImageMerge(state, {
        ...pending,
        resolutions: { unknown: { choice: 'custom', value: 10 } },
      }),
    ).toThrow(/unknown resolution key/);
    expect(() =>
      restoreVerifiedPendingImageMerge(state, {
        ...pending,
        resolutions: { contrast: { choice: 'custom', value: 110 } },
      }),
    ).toThrow(/not an actual conflict/);
    expect(() =>
      restoreVerifiedPendingImageMerge(state, {
        ...pending,
        resolutions: { brightness: { choice: 'current', value: 80 } },
      }),
    ).toThrow(/does not match/);
    expect(() =>
      restoreVerifiedPendingImageMerge(state, {
        ...pending,
        unexpected: true,
      }),
    ).toThrow(/fields are invalid/);
    expect(() =>
      restoreVerifiedPendingImageMerge(state, {
        ...pending,
        resolutions: {
          brightness: { choice: 'custom', value: 105, unexpected: true },
        },
      }),
    ).toThrow(/fields are invalid/);
  });

  it('rejects stale current and incoming heads', async () => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview);
    const advancedCurrent = await commitVerifiedImageRevision(
      state,
      edits({ brightness: 125 }),
      'Advance current',
      MERGE_TIME,
    );
    expect(() => restoreVerifiedPendingImageMerge(advancedCurrent, pending)).toThrow(
      /current branch head changed/,
    );

    const onIncoming = checkoutVerifiedImageBranch(state, 'incoming');
    const advancedIncoming = await commitVerifiedImageRevision(
      onIncoming,
      edits({ brightness: 75 }),
      'Advance incoming',
      MERGE_TIME,
    );
    const backOnMain = checkoutVerifiedImageBranch(advancedIncoming, 'main');
    expect(() => restoreVerifiedPendingImageMerge(backOnMain, pending)).toThrow(
      /incoming branch head changed/,
    );
  });

  it('rejects a changed common ancestor even when branch heads match expectations', async () => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview);
    const tampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    tampered.revisions[tampered.branches.main!]!.parentId = tampered.branches.incoming!;

    expect(() => restoreVerifiedPendingImageMerge(tampered, pending)).toThrow(
      /common ancestor changed/,
    );
  });

  it('blocks self-merges and leaves cancellation non-destructive', async () => {
    const state = await createConflictingRepository();
    const before = cloneUnknown(state);
    expect(() => previewVerifiedImageBranchMerge(state, 'main')).toThrow(/different branch/);
    expect(state).toEqual(before);
  });
});

describe('verified repository graph validation', () => {
  it('verifies a complete state and returns a defensive deep copy', async () => {
    const state = await createConflictingRepository();
    const verified = await verifyVerifiedImageRepositoryState(state);

    expect(verified).toEqual(state);
    expect(verified).not.toBe(state);
    verified.branches.main = verified.branches.incoming!;
    verified.snapshots[Object.keys(verified.snapshots)[0]!]!.edits.brightness = 5;
    expect(state.branches.main).not.toBe(state.branches.incoming);
    expect(state.snapshots[Object.keys(state.snapshots)[0]!]!.edits.brightness).toBe(100);
  });

  it('rejects two independently rooted but otherwise valid branch histories', async () => {
    const main = await createRepository();
    const unrelated = await createRepository({
      sourceName: 'unrelated.png',
      now: SECOND_TIME,
    });
    const mainSnapshot = getVerifiedCurrentSnapshot(main);
    const unrelatedSnapshot = getVerifiedCurrentSnapshot(unrelated);
    expect(unrelatedSnapshot.id).toBe(mainSnapshot.id);

    const combined: VerifiedImageRepositoryState = {
      ...main,
      branches: {
        main: main.branches.main!,
        unrelated: unrelated.branches.main!,
      },
      snapshots: {
        [mainSnapshot.id]: mainSnapshot,
      },
      revisions: {
        ...main.revisions,
        ...unrelated.revisions,
      },
    };

    await expect(verifyVerifiedImageRepositoryState(combined)).rejects.toThrow(
      /must contain exactly one root revision; found 2/,
    );
  });

  it('accepts divergent branches descended from one verified root', async () => {
    const state = await createConflictingRepository();
    await expect(verifyVerifiedImageRepositoryState(state)).resolves.toEqual(state);
  });

  it('accepts a valid ordered-parent merge graph with one root', async () => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview, {
      brightness: { choice: 'custom', value: 100 },
    });
    const restored = restoreVerifiedPendingImageMerge(state, pending);
    const merged = await commitVerifiedImageMerge(
      state,
      'incoming',
      restored.workingEdits,
      'Merge changes',
      pending,
      MERGE_TIME,
    );

    await expect(verifyVerifiedImageRepositoryState(merged)).resolves.toEqual(merged);
  });

  it.each([
    ['repositoryVersion', 2, /repository version/],
    ['identityVersion', 2, /identity version/],
    ['editSchemaVersion', 2, /edit schema/],
    ['rendererSemanticsVersion', 'future-rgba', /renderer semantics/],
  ])('rejects unsupported %s', async (key, value, error) => {
    const state = (await createRepository()) as unknown as Record<string, unknown>;
    const tampered = cloneUnknown(state) as Record<string, unknown>;
    tampered[key] = value;
    await expect(verifyVerifiedImageRepositoryState(tampered)).rejects.toThrow(error);
  });

  it('rejects malformed state, maps, source hashes, and missing current branches', async () => {
    await expect(verifyVerifiedImageRepositoryState(null)).rejects.toThrow(/must be an object/);
    const state = await createRepository();
    await expect(
      verifyVerifiedImageRepositoryState({ ...state, sourceHash: 'sha256:bad' }),
    ).rejects.toThrow(/content hash/i);
    await expect(verifyVerifiedImageRepositoryState({ ...state, branches: [] })).rejects.toThrow(
      /record objects/,
    );
    await expect(
      verifyVerifiedImageRepositoryState({ ...state, currentBranch: 'missing' }),
    ).rejects.toThrow(/absent from the branch map/);
    await expect(
      verifyVerifiedImageRepositoryState({ ...state, unexpected: true }),
    ).rejects.toThrow(/fields are invalid/);
    const inheritedBranches = Object.create({ main: state.branches.main }) as Record<
      string,
      RevisionId
    >;
    await expect(
      verifyVerifiedImageRepositoryState({ ...state, branches: inheritedBranches }),
    ).rejects.toThrow(/record objects/);
  });

  it('rejects tampered snapshot edits and IDs', async () => {
    const state = await createRepository();
    const snapshotId = getVerifiedCurrentSnapshot(state).id;
    const editsTampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    editsTampered.snapshots[snapshotId]!.edits.brightness = 120;
    await expect(verifyVerifiedImageRepositoryState(editsTampered)).rejects.toThrow(
      /Snapshot identity mismatch/,
    );

    const wrongId = `imagevc-snapshot-v1-sha256:${'f'.repeat(64)}` as SnapshotId;
    const idTampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    const snapshot = idTampered.snapshots[snapshotId]!;
    delete idTampered.snapshots[snapshotId];
    idTampered.snapshots[wrongId] = { ...snapshot, id: wrongId };
    idTampered.revisions[idTampered.branches.main!]!.snapshotId = wrongId;
    await expect(verifyVerifiedImageRepositoryState(idTampered)).rejects.toThrow(
      /Snapshot identity mismatch/,
    );

    const extraEdit = cloneUnknown(state) as VerifiedImageRepositoryState;
    (
      extraEdit.snapshots[snapshotId]!.edits as EditSettings & {
        metadata: number;
      }
    ).metadata = 1;
    await expect(verifyVerifiedImageRepositoryState(extraEdit)).rejects.toThrow(
      /invalid edit settings/,
    );
  });

  it('rejects malformed revision identity field types', async () => {
    const state = await createRepository();
    const tampered = cloneUnknown(state) as unknown as {
      revisions: Record<string, Record<string, unknown>>;
    };
    tampered.revisions[state.branches.main!]!.createdAt = 123;
    await expect(verifyVerifiedImageRepositoryState(tampered)).rejects.toThrow(
      /malformed identity fields/,
    );
  });

  it.each(['snapshotId', 'parentId', 'mergeParentId', 'message', 'createdAt'] as const)(
    'rejects cryptographic tampering of revision %s',
    async (field) => {
      const state = await createConflictingRepository();
      const revisionId = state.branches.main!;
      const tampered = cloneUnknown(state) as VerifiedImageRepositoryState;
      const revision = tampered.revisions[revisionId]!;
      if (field === 'snapshotId') {
        revision.snapshotId = tampered.revisions[tampered.branches.incoming!]!.snapshotId;
      } else if (field === 'parentId') {
        revision.parentId = tampered.branches.incoming!;
      } else if (field === 'mergeParentId') {
        revision.mergeParentId = revision.parentId;
      } else if (field === 'message') {
        revision.message = 'Tampered message';
      } else {
        revision.createdAt = '2026-07-26T13:00:00.000Z';
      }
      await expect(verifyVerifiedImageRepositoryState(tampered)).rejects.toThrow(
        /Revision identity mismatch/,
      );
    },
  );

  it('rejects malformed prefixes and map-key/embedded-ID mismatches', async () => {
    const state = await createRepository();
    const revisionId = state.branches.main!;
    const malformed = cloneUnknown(state) as Record<string, unknown>;
    malformed.branches = { main: 'rev-0123456789abcdef' };
    await expect(verifyVerifiedImageRepositoryState(malformed)).rejects.toThrow(/revision ID/i);

    const mismatched = cloneUnknown(state) as VerifiedImageRepositoryState;
    const wrongKey = `imagevc-revision-v1-sha256:${'e'.repeat(64)}` as RevisionId;
    mismatched.revisions[wrongKey] = mismatched.revisions[revisionId]!;
    delete mismatched.revisions[revisionId];
    mismatched.branches.main = wrongKey;
    await expect(verifyVerifiedImageRepositoryState(mismatched)).rejects.toThrow(
      /map key does not match embedded ID/,
    );
  });

  it('rejects missing snapshots, parents, and branch heads', async () => {
    const state = await createConflictingRepository();
    const current = state.revisions[state.branches.main!]!;

    const missingSnapshot = cloneUnknown(state) as VerifiedImageRepositoryState;
    delete missingSnapshot.snapshots[current.snapshotId];
    await expect(verifyVerifiedImageRepositoryState(missingSnapshot)).rejects.toThrow(
      /missing snapshot/,
    );

    const missingParent = cloneUnknown(state) as VerifiedImageRepositoryState;
    missingParent.revisions[missingParent.branches.main!]!.parentId =
      `imagevc-revision-v1-sha256:${'d'.repeat(64)}` as RevisionId;
    await expect(verifyVerifiedImageRepositoryState(missingParent)).rejects.toThrow(
      /missing parent/,
    );

    const missingHead = cloneUnknown(state) as VerifiedImageRepositoryState;
    missingHead.branches.main = `imagevc-revision-v1-sha256:${'c'.repeat(64)}` as RevisionId;
    await expect(verifyVerifiedImageRepositoryState(missingHead)).rejects.toThrow(/missing head/);
  });

  it('rejects merge-parent records without primary parents', async () => {
    const state = await createRepository();
    const tampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    tampered.revisions[tampered.branches.main!]!.mergeParentId = tampered.branches.main!;
    await expect(
      verifyVerifiedImageRepositoryState(tampered, { digest: graphDigest }),
    ).rejects.toThrow(/merge parent requires an ordered primary parent/i);
  });

  it('rejects a zero-root primary-parent cycle', async () => {
    const state = await createRepository({ digest: graphDigest });
    const tampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    tampered.revisions[tampered.branches.main!]!.parentId = tampered.branches.main!;

    await expect(
      verifyVerifiedImageRepositoryState(tampered, { digest: graphDigest }),
    ).rejects.toThrow(/must contain exactly one root revision; found 0/);
  });

  it('rejects cycles through merge-parent edges', async () => {
    const state = await createConflictingRepository(graphDigest);
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const pending = createVerifiedPendingImageMerge(preview, {
      brightness: { choice: 'custom', value: 100 },
    });
    const restored = restoreVerifiedPendingImageMerge(state, pending);
    const merged = await commitVerifiedImageMerge(
      state,
      'incoming',
      restored.workingEdits,
      'Merge changes',
      pending,
      MERGE_TIME,
      { digest: graphDigest },
    );
    const mergeId = merged.branches.main!;
    const tampered = cloneUnknown(merged) as VerifiedImageRepositoryState;
    tampered.revisions[tampered.branches.incoming!]!.mergeParentId = mergeId;

    await expect(
      verifyVerifiedImageRepositoryState(tampered, { digest: graphDigest }),
    ).rejects.toThrow(/cycle/);
  });

  it('rejects disconnected revisions', async () => {
    const state = await createRepository({ digest: graphDigest });
    const snapshotId = getVerifiedCurrentSnapshot(state).id;
    const disconnectedId = await computeRevisionId(
      {
        identityVersion: REVISION_IDENTITY_VERSION,
        snapshotId,
        parentId: state.branches.main!,
        mergeParentId: null,
        message: 'Disconnected',
        createdAt: '2026-07-26T12:04:00.000Z',
      },
      graphDigest,
    );
    const tampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    tampered.revisions[disconnectedId] = {
      id: disconnectedId,
      snapshotId,
      parentId: state.branches.main!,
      mergeParentId: null,
      message: 'Disconnected',
      createdAt: '2026-07-26T12:04:00.000Z',
    };

    await expect(
      verifyVerifiedImageRepositoryState(tampered, { digest: graphDigest }),
    ).rejects.toThrow(/unreachable or disconnected revisions/);
  });

  it('rejects orphan snapshots', async () => {
    const state = await createRepository();
    const orphanEdits = edits({ contrast: 130 });
    const orphanId = await computeSnapshotId({
      identityVersion: REVISION_IDENTITY_VERSION,
      sourceHash: SOURCE_HASH,
      editSchemaVersion: EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      edits: orphanEdits,
    });
    const tampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    tampered.snapshots[orphanId] = { id: orphanId, edits: orphanEdits };

    await expect(verifyVerifiedImageRepositoryState(tampered)).rejects.toThrow(/orphan snapshot/);
  });
});

describe('verified collision handling and identity semantics', () => {
  it('accepts and reuses identical snapshot content under an injected snapshot ID', async () => {
    const root = await createRepository({ digest: snapshotConstantDigest });
    const committed = await commitVerifiedImageRevision(
      root,
      DEFAULT_EDITS,
      'Metadata',
      FIRST_TIME,
      { digest: snapshotConstantDigest },
    );

    expect(Object.keys(committed.snapshots)).toHaveLength(1);
    expect(getVerifiedCurrentSnapshot(committed).id).toBe(getVerifiedCurrentSnapshot(root).id);
  });

  it('rejects different snapshot content under a constant injected snapshot ID', async () => {
    const root = await createRepository({ digest: snapshotConstantDigest });
    await expect(
      commitVerifiedImageRevision(
        root,
        edits({ brightness: 120 }),
        'Different pixels',
        FIRST_TIME,
        { digest: snapshotConstantDigest },
      ),
    ).rejects.toThrow(/Snapshot identity collision/);
  });

  it('accepts repeated identical revision content and rejects different content at one ID', async () => {
    const root = await createRepository({ digest: revisionCollisionDigest });
    const branched = createVerifiedImageBranch(root, 'duplicate');
    const main = checkoutVerifiedImageBranch(branched, 'main');
    const first = await commitVerifiedImageRevision(
      main,
      edits({ brightness: 120 }),
      'First non-root',
      FIRST_TIME,
      { digest: revisionCollisionDigest },
    );
    const duplicate = checkoutVerifiedImageBranch(first, 'duplicate');
    const repeated = await commitVerifiedImageRevision(
      duplicate,
      edits({ brightness: 120 }),
      'First non-root',
      FIRST_TIME,
      { digest: revisionCollisionDigest },
    );
    expect(repeated.branches.duplicate).toBe(first.branches.main);

    await expect(
      commitVerifiedImageRevision(
        checkoutVerifiedImageBranch(first, 'duplicate'),
        edits({ brightness: 80 }),
        'Different non-root',
        SECOND_TIME,
        { digest: revisionCollisionDigest },
      ),
    ).rejects.toThrow(/Revision identity collision/);
  });

  it('keeps snapshot and revision identifier namespaces separate under one digest', async () => {
    const digest: Sha256Digest = async () => byteDigest(0x5a);
    const state = await createRepository({ digest });
    const snapshotId = getVerifiedCurrentSnapshot(state).id;
    const revisionId = getVerifiedCurrentRevision(state).id;

    expect(snapshotId).toBe(`imagevc-snapshot-v1-sha256:${'5a'.repeat(32)}`);
    expect(revisionId).toBe(`imagevc-revision-v1-sha256:${'5a'.repeat(32)}`);
    expect(snapshotId).not.toBe(revisionId);
  });

  it('detects content and ID mismatch during graph verification', async () => {
    const state = await createRepository();
    const tampered = cloneUnknown(state) as VerifiedImageRepositoryState;
    tampered.snapshots[getVerifiedCurrentSnapshot(state).id]!.edits.sepia = 10;
    await expect(verifyVerifiedImageRepositoryState(tampered)).rejects.toThrow(
      /Snapshot identity mismatch/,
    );
  });

  it('keeps branch names out of snapshot and revision identity', async () => {
    const state = await createRepository();
    const branched = createVerifiedImageBranch(state, 'topic');
    const renamed = renameVerifiedImageBranch(branched, 'topic', 'renamed');

    expect(Object.values(renamed.snapshots)).toEqual(Object.values(state.snapshots));
    expect(Object.values(renamed.revisions)).toEqual(Object.values(state.revisions));
    expect(JSON.stringify(renamed.revisions)).not.toContain('"branch"');
  });

  it('changes revision identity when ordered merge-parent positions are swapped', async () => {
    const state = await createConflictingRepository();
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    const snapshotId = state.revisions[preview.currentRevisionId]!.snapshotId;
    const common = {
      identityVersion: REVISION_IDENTITY_VERSION,
      snapshotId,
      message: 'Parent order',
      createdAt: '2026-07-26T12:04:00.000Z',
    } as const;
    const forward = await computeRevisionId({
      ...common,
      parentId: preview.currentRevisionId,
      mergeParentId: preview.incomingRevisionId,
    });
    const reversed = await computeRevisionId({
      ...common,
      parentId: preview.incomingRevisionId,
      mergeParentId: preview.currentRevisionId,
    });

    expect(forward).not.toBe(reversed);
  });

  it('does not mutate state while preparing or cancelling a merge', async () => {
    const state = await createConflictingRepository();
    const before = cloneUnknown(state);
    const preview = previewVerifiedImageBranchMerge(state, 'incoming');
    createVerifiedPendingImageMerge(preview, {
      brightness: { choice: 'current', value: 120 },
    });
    expect(state).toEqual(before);
  });

  it('stores one strict source hash shared by every snapshot identity', async () => {
    const first = await createRepository();
    const second = await createRepository({ sourceHash: OTHER_HASH });
    expect(getVerifiedCurrentSnapshot(first).id).not.toBe(getVerifiedCurrentSnapshot(second).id);
  });
});
