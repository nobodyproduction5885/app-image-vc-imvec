import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { DEFAULT_EDITS, type EditSettings } from '../../../packages/engine/src/imageVersioning';
import {
  EDIT_SCHEMA_VERSION,
  REVISION_IDENTITY_VERSION,
  computeRevisionId,
  computeSnapshotId,
  type RevisionId,
  type Sha256Digest,
  type SnapshotId,
} from '../../../packages/engine/src/revisionIdentity';
import { IMAGE_EDIT_SEMANTICS_VERSION } from '../../../packages/engine/src/rgbaEdits';
import {
  VERIFIED_REPOSITORY_VERSION,
  checkoutVerifiedImageBranch,
  commitVerifiedImageMerge,
  commitVerifiedImageRevision,
  createVerifiedImageBranch,
  createVerifiedImageRepository,
  createVerifiedPendingImageMerge,
  getVerifiedCurrentSnapshot,
  previewVerifiedImageBranchMerge,
  restoreVerifiedPendingImageMerge,
  type VerifiedImageRepositoryState,
  type VerifiedPendingImageMerge,
} from '../../../packages/engine/src/verifiedImageVersioning';
import {
  MAX_IMAGE_EDGE,
  MAX_IMAGE_PIXELS,
  MAX_SOURCE_BYTES,
  hashSourceDataUrl,
  type SourceHash,
} from './source-integrity';
import {
  MAX_VERIFIED_PROJECT_BYTES,
  VERIFIED_PROJECT_FORMAT,
  VERIFIED_PROJECT_VERSION,
  createVerifiedProjectFile,
  isVerifiedProjectFileVersion,
  parseVerifiedProjectFile,
  serializeVerifiedProjectFile,
  verifiedProjectFilename,
  type CreateVerifiedProjectFileInput,
  type ParsedVerifiedImageProjectFile,
  type VerifiedImageProjectFile,
  type VerifiedProjectCodecDependencies,
} from './verified-project-file';

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const PNG_IEND = Buffer.from('0000000049454e44ae426082', 'hex');
const PNG_BYTES = Buffer.concat([PNG_SIGNATURE, PNG_IEND]);
const JPEG_BYTES = Buffer.from('ffd8ff00ffd9', 'hex');
const dataUrl = (mime: 'png' | 'jpeg', bytes: Uint8Array): string =>
  `data:image/${mime};base64,${Buffer.from(bytes).toString('base64')}`;
const VALID_PNG = dataUrl('png', PNG_BYTES);
const VALID_JPEG = dataUrl('jpeg', JPEG_BYTES);
const VALID_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>',
)}`;
const ROOT_TIME = Date.parse('2026-07-26T12:00:00.000Z');
const MAIN_TIME = Date.parse('2026-07-26T12:01:00.000Z');
const INCOMING_TIME = Date.parse('2026-07-26T12:02:00.000Z');
const MERGE_TIME = Date.parse('2026-07-26T12:03:00.000Z');

const edits = (overrides: Partial<EditSettings> = {}): EditSettings => ({
  ...DEFAULT_EDITS,
  ...overrides,
});

const deterministicDimensions = async () => ({
  originalWidth: 1,
  originalHeight: 1,
  workingWidth: 1,
  workingHeight: 1,
});
const codecDependencies: VerifiedProjectCodecDependencies = {
  validateDimensions: deterministicDimensions,
};

const createRepository = async (
  sourceDataUrl: string = VALID_PNG,
  sourceName = 'fixture.png',
  dependencies: { digest?: Sha256Digest } = {},
): Promise<VerifiedImageRepositoryState> =>
  createVerifiedImageRepository({
    sourceHash: await hashSourceDataUrl(sourceDataUrl),
    sourceName,
    now: ROOT_TIME,
    ...dependencies,
  });

const createInput = async (
  overrides: Partial<CreateVerifiedProjectFileInput> = {},
  sourceDataUrl: string = VALID_PNG,
): Promise<CreateVerifiedProjectFileInput> => {
  const sourceHash = await hashSourceDataUrl(sourceDataUrl);
  const repository =
    overrides.repository ?? (await createRepository(sourceDataUrl, overrides.sourceName));
  return {
    sourceName: 'fixture.png',
    sourceDataUrl,
    sourceHash,
    repository,
    workingEdits: DEFAULT_EDITS,
    ...overrides,
  };
};

const createProject = async (
  overrides: Partial<CreateVerifiedProjectFileInput> = {},
  sourceDataUrl: string = VALID_PNG,
  dependencies: VerifiedProjectCodecDependencies = codecDependencies,
): Promise<VerifiedImageProjectFile> =>
  createVerifiedProjectFile(await createInput(overrides, sourceDataUrl), dependencies);

const rawProject = (project: VerifiedImageProjectFile): Record<string, unknown> =>
  JSON.parse(serializeVerifiedProjectFile(project)) as Record<string, unknown>;

const parseRaw = (
  value: unknown,
  dependencies: VerifiedProjectCodecDependencies = codecDependencies,
): Promise<ParsedVerifiedImageProjectFile> =>
  parseVerifiedProjectFile(JSON.stringify(value), dependencies);

const createDivergentRepository = async (): Promise<VerifiedImageRepositoryState> => {
  const root = await createRepository();
  const rootId = root.branches.main;
  const main = await commitVerifiedImageRevision(
    root,
    edits({ brightness: 120, contrast: 130 }),
    'Advance main',
    MAIN_TIME,
  );
  const incomingBranch = createVerifiedImageBranch(main, 'incoming', rootId);
  const incoming = await commitVerifiedImageRevision(
    incomingBranch,
    edits({ brightness: 80, contrast: 70 }),
    'Advance incoming',
    INCOMING_TIME,
  );
  return checkoutVerifiedImageBranch(incoming, 'main');
};

const pendingFixture = async (
  complete: boolean,
): Promise<{
  repository: VerifiedImageRepositoryState;
  pendingMerge: VerifiedPendingImageMerge;
  workingEdits: EditSettings;
}> => {
  const repository = await createDivergentRepository();
  const preview = previewVerifiedImageBranchMerge(repository, 'incoming');
  const pendingMerge = createVerifiedPendingImageMerge(
    preview,
    complete
      ? {
          brightness: { choice: 'incoming', value: 80 },
          contrast: { choice: 'custom', value: 105 },
        }
      : { brightness: { choice: 'current', value: 120 } },
  );
  const restored = restoreVerifiedPendingImageMerge(repository, pendingMerge);
  return { repository, pendingMerge, workingEdits: restored.workingEdits };
};

const reverseRecord = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).reverse());

const pngWithDimensions = (width: number, height: number): string => {
  const header = Buffer.alloc(24);
  PNG_SIGNATURE.copy(header, 0);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return dataUrl('png', Buffer.concat([header, PNG_IEND]));
};

describe('verified ImageVC project v7 successful behavior', () => {
  it.each([
    ['PNG', VALID_PNG, 'fixture.png'],
    ['JPEG', VALID_JPEG, 'fixture.jpg'],
    ['safe demo SVG', VALID_SVG, 'demo.svg'],
  ])('creates and parses a verified %s wrapper', async (_label, sourceDataUrl, sourceName) => {
    const repository = await createRepository(sourceDataUrl, sourceName);
    const project = await createProject({ sourceName, repository }, sourceDataUrl);
    const parsed = await parseVerifiedProjectFile(
      serializeVerifiedProjectFile(project),
      codecDependencies,
    );

    expect(parsed).toMatchObject({
      format: VERIFIED_PROJECT_FORMAT,
      version: VERIFIED_PROJECT_VERSION,
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      identityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      sourceName,
      sourceDataUrl,
      sourceHash: repository.sourceHash,
      imageInfo: {
        originalWidth: 1,
        originalHeight: 1,
        workingWidth: 1,
        workingHeight: 1,
      },
    });
    expect(parsed.decodedSource.bytes.byteLength).toBeGreaterThan(0);
  });

  it('accepts root, ordinary commit, divergent, and ordered-parent merge repositories', async () => {
    const root = await createRepository();
    const committed = await commitVerifiedImageRevision(
      root,
      edits({ hue: 15 }),
      'Rotate hue',
      MAIN_TIME,
    );
    const divergent = await createDivergentRepository();
    const pending = await pendingFixture(true);
    const merged = await commitVerifiedImageMerge(
      pending.repository,
      'incoming',
      pending.workingEdits,
      'Merge incoming',
      pending.pendingMerge,
      MERGE_TIME,
    );

    for (const repository of [root, committed, divergent, merged]) {
      const workingEdits =
        repository === root ? DEFAULT_EDITS : getVerifiedCurrentSnapshot(repository).edits;
      await expect(createProject({ repository, workingEdits })).resolves.toEqual(
        expect.objectContaining({ repository }),
      );
    }
  });

  it('accepts clean and dirty working edits without a pending merge', async () => {
    const repository = await createRepository();
    const clean = await createProject({ repository, workingEdits: DEFAULT_EDITS });
    const dirtyEdits = edits({ sepia: 45 });
    const dirty = await createProject({ repository, workingEdits: dirtyEdits });

    expect(clean.workingEdits).toEqual(DEFAULT_EDITS);
    expect(dirty.workingEdits).toEqual(dirtyEdits);
    expect(dirty).not.toHaveProperty('pendingMerge');
  });

  it.each([false, true])(
    'restores %s pending-merge decisions with matching working edits',
    async (complete) => {
      const fixture = await pendingFixture(complete);
      const project = await createProject(fixture);
      const parsed = await parseVerifiedProjectFile(
        serializeVerifiedProjectFile(project),
        codecDependencies,
      );

      expect(parsed.pendingMerge).toEqual(fixture.pendingMerge);
      expect(parsed.restoredPendingMerge?.workingEdits).toEqual(fixture.workingEdits);
      expect(parsed.restoredPendingMerge?.unresolvedConflicts).toHaveLength(complete ? 0 : 1);
    },
  );

  it('round-trips complete levels and channel-gain pending-merge resolutions', async () => {
    const root = await createRepository();
    const rootId = root.branches.main;
    const current = await commitVerifiedImageRevision(
      root,
      edits({
        levelsEnabled: 1,
        inputBlack: 5,
        inputWhite: 240,
        outputBlack: 0,
        outputWhite: 255,
        channelGainsEnabled: 1,
        redGain: 90,
        greenGain: 100,
        blueGain: 110,
      }),
      'Current tone',
      MAIN_TIME,
    );
    const branched = createVerifiedImageBranch(current, 'tone', rootId);
    const incoming = await commitVerifiedImageRevision(
      branched,
      edits({
        levelsEnabled: 1,
        inputBlack: 10,
        inputWhite: 245,
        outputBlack: 15,
        outputWhite: 235,
        channelGainsEnabled: 1,
        redGain: 120,
        greenGain: 80,
        blueGain: 105,
      }),
      'Incoming tone',
      INCOMING_TIME,
    );
    const repository = checkoutVerifiedImageBranch(incoming, 'main');
    const preview = previewVerifiedImageBranchMerge(repository, 'tone');
    const pendingMerge = createVerifiedPendingImageMerge(
      preview,
      {},
      null,
      null,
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
    const restored = restoreVerifiedPendingImageMerge(repository, pendingMerge);
    const project = await createProject({
      repository,
      pendingMerge,
      workingEdits: restored.workingEdits,
    });
    const parsed = await parseVerifiedProjectFile(
      serializeVerifiedProjectFile(project),
      codecDependencies,
    );

    expect(parsed.pendingMerge?.levelsResolution).toEqual(pendingMerge.levelsResolution);
    expect(parsed.pendingMerge?.channelGainsResolution).toEqual(
      pendingMerge.channelGainsResolution,
    );
    expect(parsed.restoredPendingMerge?.unresolvedLevelsConflict).toBeNull();
    expect(parsed.restoredPendingMerge?.unresolvedChannelGainsConflict).toBeNull();
    expect(parsed.workingEdits).toMatchObject({ inputBlack: 20, redGain: 120 });
  });

  it('serializes deterministically across map and resolution insertion orders', async () => {
    const fixture = await pendingFixture(true);
    const first = await createProject(fixture);
    const reorderedInput = await createInput({
      ...fixture,
      repository: {
        ...fixture.repository,
        branches: reverseRecord(fixture.repository.branches),
        snapshots: reverseRecord(fixture.repository.snapshots),
        revisions: reverseRecord(fixture.repository.revisions),
      },
      pendingMerge: {
        ...fixture.pendingMerge,
        resolutions: reverseRecord(fixture.pendingMerge.resolutions),
      },
    });
    const second = await createVerifiedProjectFile(reorderedInput, codecDependencies);

    expect(serializeVerifiedProjectFile(second)).toBe(serializeVerifiedProjectFile(first));
  });

  it('keeps create-serialize-parse-serialize byte-identical', async () => {
    const project = await createProject(await pendingFixture(true));
    const serialized = serializeVerifiedProjectFile(project);
    const parsed = await parseVerifiedProjectFile(serialized, codecDependencies);

    expect(serializeVerifiedProjectFile(parsed)).toBe(serialized);
  });

  it('returns defensive repository, edit, pending, and decoded-source copies', async () => {
    const fixture = await pendingFixture(false);
    const input = await createInput(fixture);
    const project = await createVerifiedProjectFile(input, codecDependencies);
    const before = serializeVerifiedProjectFile(project);

    input.repository.currentBranch = 'incoming';
    input.repository.branches.main = input.repository.branches.incoming!;
    Object.values(input.repository.snapshots)[0]!.edits.brightness = 5;
    Object.values(input.repository.revisions)[0]!.message = 'Mutated caller revision';
    input.workingEdits.brightness = 5;
    input.pendingMerge!.resolutions.brightness!.value = 5;
    expect(serializeVerifiedProjectFile(project)).toBe(before);

    const parsed = await parseVerifiedProjectFile(before, codecDependencies);
    const sourceObject = rawProject(project);
    parsed.repository.currentBranch = 'incoming';
    parsed.workingEdits.brightness = 1;
    parsed.pendingMerge!.resolutions.brightness!.value = 120;
    parsed.decodedSource.bytes[0] = 0;
    expect(sourceObject).toEqual(rawProject(project));
  });

  it('does not mutate its serialization argument', async () => {
    const project = await createProject(await pendingFixture(true));
    const before = structuredClone(project);
    serializeVerifiedProjectFile(project);
    expect(project).toEqual(before);
  });

  it('accepts the supported decoded boundary and provides a versioned filename', async () => {
    const project = await createProject({}, VALID_PNG, {
      validateDimensions: async () => ({
        originalWidth: 8192,
        originalHeight: 8192,
        workingWidth: 4096,
        workingHeight: 4096,
      }),
    });
    expect(project.version).toBe(7);
    expect(verifiedProjectFilename('fixture.png')).toBe('fixture.imagevc.v7.json');
    expect(isVerifiedProjectFileVersion(project)).toBe(true);
  });
});

describe('verified project wrapper rejection', () => {
  it('rejects invalid JSON, arrays, and the project byte limit', async () => {
    await expect(parseVerifiedProjectFile('{')).rejects.toThrow(/not valid JSON/);
    await expect(parseVerifiedProjectFile('[]')).rejects.toThrow(/wrapper must be an object/);
    await expect(
      parseVerifiedProjectFile(' '.repeat(MAX_VERIFIED_PROJECT_BYTES + 1)),
    ).rejects.toThrow(/64 MiB/);
  });

  it('rejects version 1 with an explicit migration-required result', async () => {
    await expect(parseRaw({ format: VERIFIED_PROJECT_FORMAT, version: 1 })).rejects.toThrow(
      /version-1.*prototype history.*explicit migration/i,
    );
  });

  it.each([
    ['wrong format', 'format', 'other-format', /format/],
    ['unsupported version', 'version', 3, /version/],
    ['repository version', 'repositoryVersion', 2, /repository version/],
    ['identity version', 'identityVersion', 2, /identity version/],
    ['edit schema version', 'editSchemaVersion', 2, /edit schema version/],
    ['renderer semantics', 'rendererSemanticsVersion', 'other', /renderer semantics/],
  ])('rejects unsupported %s', async (_label, field, replacement, error) => {
    const value = rawProject(await createProject());
    value[field] = replacement;
    await expect(parseRaw(value)).rejects.toThrow(error);
  });

  it('rejects missing, extra, and inherited-only wrapper fields', async () => {
    const missing = rawProject(await createProject());
    delete missing.workingEdits;
    await expect(parseRaw(missing)).rejects.toThrow(/missing: workingEdits/);

    const extra = rawProject(await createProject());
    extra.mergeSourceBranch = 'incoming';
    await expect(parseRaw(extra)).rejects.toThrow(/unexpected: mergeSourceBranch/);

    const project = await createProject();
    const inherited = Object.create(project) as VerifiedImageProjectFile;
    expect(isVerifiedProjectFileVersion(inherited)).toBe(false);
    expect(() => serializeVerifiedProjectFile(inherited)).toThrow(/requires an object/);
  });
});

describe('verified project source and dimension rejection', () => {
  it('rejects noncanonical source names and malformed source hashes', async () => {
    await expect(createProject({ sourceName: ' fixture.png ' })).rejects.toThrow(/trimmed.*NFC/);
    await expect(createProject({ sourceHash: 'SHA256:bad' as SourceHash })).rejects.toThrow(
      /strict sha256/i,
    );
  });

  it.each([
    ['malformed base64', 'data:image/png;base64,!!!!'],
    ['forged PNG MIME', dataUrl('png', JPEG_BYTES)],
    ['forged JPEG MIME', dataUrl('jpeg', PNG_BYTES)],
    ['invalid PNG boundary', dataUrl('png', PNG_SIGNATURE)],
    ['invalid JPEG boundary', dataUrl('jpeg', JPEG_BYTES.subarray(0, -2))],
    [
      'unsafe SVG',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        '<svg><script>alert(1)</script></svg>',
      )}`,
    ],
  ])('rejects %s', async (_label, sourceDataUrl) => {
    const input = await createInput();
    input.sourceDataUrl = sourceDataUrl;
    await expect(createVerifiedProjectFile(input, codecDependencies)).rejects.toThrow(
      /source envelope is invalid/,
    );
  });

  it('rejects a source hash mismatch and source byte limit', async () => {
    const mismatched = await createInput();
    mismatched.sourceHash = `sha256:${'0'.repeat(64)}`;
    await expect(createVerifiedProjectFile(mismatched, codecDependencies)).rejects.toThrow(
      /hash does not match.*tampered/,
    );

    const oversizedPayload = 'A'.repeat(Math.ceil((MAX_SOURCE_BYTES + 1) / 3) * 4);
    const oversized = await createInput();
    oversized.sourceDataUrl = `data:image/png;base64,${oversizedPayload}`;
    await expect(createVerifiedProjectFile(oversized, codecDependencies)).rejects.toThrow(
      /between 1 byte and 32 MiB/,
    );
  });

  it('propagates dimension validator failures', async () => {
    await expect(
      createProject({}, VALID_PNG, {
        validateDimensions: async () => {
          throw new Error('decoder rejected fixture');
        },
      }),
    ).rejects.toThrow(/decoded image dimensions.*decoder rejected fixture/);
  });

  it.each([
    [
      'width',
      {
        originalWidth: MAX_IMAGE_EDGE + 1,
        originalHeight: 1,
        workingWidth: 1,
        workingHeight: 1,
      },
      /width exceeds/,
    ],
    [
      'height',
      {
        originalWidth: 1,
        originalHeight: MAX_IMAGE_EDGE + 1,
        workingWidth: 1,
        workingHeight: 1,
      },
      /height exceeds/,
    ],
    [
      'pixel count',
      {
        originalWidth: 8193,
        originalHeight: 8192,
        workingWidth: 1,
        workingHeight: 1,
      },
      /pixel count exceeds/,
    ],
  ])('rejects decoded %s limits', async (_label, imageInfo, error) => {
    await expect(
      createProject({}, VALID_PNG, {
        validateDimensions: async () => imageInfo,
      }),
    ).rejects.toThrow(error);
  });

  it('preflights oversized PNG headers before the injected decoder runs', async () => {
    const sourceDataUrl = pngWithDimensions(MAX_IMAGE_EDGE + 1, 1);
    const repository = await createRepository(sourceDataUrl);
    let called = false;
    await expect(
      createProject({ repository }, sourceDataUrl, {
        validateDimensions: async () => {
          called = true;
          return deterministicDimensions();
        },
      }),
    ).rejects.toThrow(/width exceeds/);
    expect(called).toBe(false);
  });
});

describe('verified repository propagation through the codec', () => {
  it('rejects wrapper and repository source/version contract mismatches', async () => {
    const project = rawProject(await createProject());
    project.sourceDataUrl = VALID_JPEG;
    project.sourceHash = await hashSourceDataUrl(VALID_JPEG);
    await expect(parseRaw(project)).rejects.toThrow(/sourceHash does not match.*repository/);

    const versionMismatch = rawProject(await createProject());
    versionMismatch.repositoryVersion = 2;
    await expect(parseRaw(versionMismatch)).rejects.toThrow(/repository version/);
  });

  it.each([
    [
      'snapshot edits',
      (repository: VerifiedImageRepositoryState) => {
        getVerifiedCurrentSnapshot(repository).edits.brightness = 120;
        const snapshot = Object.values(repository.snapshots)[0]!;
        snapshot.edits.brightness = 120;
      },
      /Snapshot identity mismatch/,
    ],
    [
      'snapshot ID',
      (repository: VerifiedImageRepositoryState) => {
        Object.values(repository.snapshots)[0]!.id =
          `imagevc-snapshot-v1-sha256:${'a'.repeat(64)}` as SnapshotId;
      },
      /map key does not match embedded ID/,
    ],
    [
      'revision ID',
      (repository: VerifiedImageRepositoryState) => {
        Object.values(repository.revisions)[0]!.id =
          `imagevc-revision-v1-sha256:${'b'.repeat(64)}` as RevisionId;
      },
      /map key does not match embedded ID/,
    ],
    [
      'parent',
      (repository: VerifiedImageRepositoryState) => {
        Object.values(repository.revisions)[0]!.parentId =
          `imagevc-revision-v1-sha256:${'c'.repeat(64)}` as RevisionId;
      },
      /missing parent/,
    ],
    [
      'merge parent',
      (repository: VerifiedImageRepositoryState) => {
        const revision = Object.values(repository.revisions)[0]!;
        revision.parentId = revision.id;
        revision.mergeParentId = `imagevc-revision-v1-sha256:${'d'.repeat(64)}` as RevisionId;
      },
      /missing parent/,
    ],
    [
      'message',
      (repository: VerifiedImageRepositoryState) => {
        Object.values(repository.revisions)[0]!.message = 'Tampered';
      },
      /Revision identity mismatch/,
    ],
    [
      'timestamp',
      (repository: VerifiedImageRepositoryState) => {
        Object.values(repository.revisions)[0]!.createdAt = '2026-07-26T12:00:01.000Z';
      },
      /Revision identity mismatch/,
    ],
  ])('propagates tampered %s rejection', async (_label, mutate, error) => {
    const project = rawProject(await createProject());
    mutate(project.repository as VerifiedImageRepositoryState);
    await expect(parseRaw(project)).rejects.toThrow(error);
  });

  it('rejects missing snapshots, missing parents, and invalid branch heads', async () => {
    const missingSnapshot = rawProject(await createProject());
    const snapshotId = Object.keys(
      (missingSnapshot.repository as VerifiedImageRepositoryState).snapshots,
    )[0]!;
    delete (missingSnapshot.repository as VerifiedImageRepositoryState).snapshots[snapshotId];
    await expect(parseRaw(missingSnapshot)).rejects.toThrow(/missing snapshot/);

    const missingParent = rawProject(
      await createProject({
        repository: await commitVerifiedImageRevision(
          await createRepository(),
          edits({ hue: 10 }),
          'Commit',
          MAIN_TIME,
        ),
        workingEdits: edits({ hue: 10 }),
      }),
    );
    const missingParentRepository = missingParent.repository as VerifiedImageRepositoryState;
    const mainHead = missingParentRepository.branches.main;
    if (!mainHead) throw new Error('Missing main branch fixture head.');
    const head = missingParentRepository.revisions[mainHead]!;
    delete missingParentRepository.revisions[head.parentId!];
    await expect(parseRaw(missingParent)).rejects.toThrow(/missing parent/);

    const invalidHead = rawProject(await createProject());
    (invalidHead.repository as VerifiedImageRepositoryState).branches.main =
      `imagevc-revision-v1-sha256:${'e'.repeat(64)}` as RevisionId;
    await expect(parseRaw(invalidHead)).rejects.toThrow(/missing head/);
  });

  it('rejects cycles under an injected digest without trusting object shape', async () => {
    const digest: Sha256Digest = async () => new Uint8Array(32).fill(0x44);
    const repository = await createRepository(VALID_PNG, 'fixture.png', { digest });
    const project = await createProject({ repository }, VALID_PNG, {
      ...codecDependencies,
      digest,
    });
    const value = rawProject(project);
    const rawRepository = value.repository as VerifiedImageRepositoryState;
    const mainHead = rawRepository.branches.main;
    if (!mainHead) throw new Error('Missing main branch fixture head.');
    rawRepository.revisions[mainHead]!.parentId = mainHead;

    await expect(parseRaw(value, { ...codecDependencies, digest })).rejects.toThrow(
      /exactly one root revision; found 0/,
    );
  });

  it('rejects two independently rooted valid histories', async () => {
    const main = await createRepository();
    const unrelated = await createVerifiedImageRepository({
      sourceHash: main.sourceHash,
      sourceName: 'unrelated.png',
      now: INCOMING_TIME,
    });
    const mainHead = main.branches.main;
    const unrelatedHead = unrelated.branches.main;
    if (!mainHead || !unrelatedHead) throw new Error('Missing root fixture branch head.');
    const combined: VerifiedImageRepositoryState = {
      ...main,
      branches: { main: mainHead, unrelated: unrelatedHead },
      snapshots: { ...main.snapshots, ...unrelated.snapshots },
      revisions: { ...main.revisions, ...unrelated.revisions },
    };
    const value = rawProject(await createProject({ repository: main }));
    value.repository = combined;
    await expect(parseRaw(value)).rejects.toThrow(/exactly one root revision; found 2/);
  });

  it('rejects unreachable revisions and orphan snapshots', async () => {
    const repository = await createRepository();
    const snapshotId = getVerifiedCurrentSnapshot(repository).id;
    const mainHead = repository.branches.main;
    if (!mainHead) throw new Error('Missing main branch fixture head.');
    const disconnectedId = await computeRevisionId({
      identityVersion: REVISION_IDENTITY_VERSION,
      snapshotId,
      parentId: mainHead,
      mergeParentId: null,
      message: 'Disconnected',
      createdAt: '2026-07-26T12:04:00.000Z',
    });
    const unreachable: VerifiedImageRepositoryState = structuredClone(repository);
    unreachable.revisions[disconnectedId] = {
      id: disconnectedId,
      snapshotId,
      parentId: mainHead,
      mergeParentId: null,
      message: 'Disconnected',
      createdAt: '2026-07-26T12:04:00.000Z',
    };
    const unreachableValue = rawProject(await createProject({ repository }));
    unreachableValue.repository = unreachable;
    await expect(parseRaw(unreachableValue)).rejects.toThrow(/unreachable or disconnected/);

    const orphanEdits = edits({ invert: 20 });
    const orphanId = await computeSnapshotId({
      identityVersion: REVISION_IDENTITY_VERSION,
      sourceHash: repository.sourceHash,
      editSchemaVersion: EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      edits: orphanEdits,
    });
    const orphan: VerifiedImageRepositoryState = structuredClone(repository);
    orphan.snapshots[orphanId] = { id: orphanId, edits: orphanEdits };
    const orphanValue = rawProject(await createProject({ repository }));
    orphanValue.repository = orphan;
    await expect(parseRaw(orphanValue)).rejects.toThrow(/orphan snapshot/);
  });

  it('propagates digest failures and injected identity mismatches', async () => {
    const project = rawProject(await createProject());
    const failure: Sha256Digest = async () => {
      throw new Error('codec digest unavailable');
    };
    await expect(parseRaw(project, { ...codecDependencies, digest: failure })).rejects.toThrow(
      /snapshot SHA-256.*codec digest unavailable/,
    );

    const collisionLike: Sha256Digest = async () => new Uint8Array(32).fill(0x55);
    await expect(
      parseRaw(project, { ...codecDependencies, digest: collisionLike }),
    ).rejects.toThrow(/Snapshot identity mismatch/);
  });
});

describe('verified working and pending state rejection', () => {
  it('rejects invalid and extra working-edit values', async () => {
    const invalid = rawProject(await createProject());
    (invalid.workingEdits as EditSettings).brightness = 201;
    await expect(parseRaw(invalid)).rejects.toThrow(/working edit settings/);

    const extra = rawProject(await createProject());
    (extra.workingEdits as Record<string, unknown>).metadata = 1;
    await expect(parseRaw(extra)).rejects.toThrow(/unexpected: metadata/);
  });

  it.each([
    [
      'malformed pending merge',
      (pending: Record<string, unknown>) => {
        delete pending.expectedBaseRevisionId;
      },
      /pending merge.*missing/i,
    ],
    [
      'stale current head',
      (pending: Record<string, unknown>) => {
        pending.expectedCurrentRevisionId = pending.expectedIncomingRevisionId;
      },
      /current branch head changed/,
    ],
    [
      'stale incoming head',
      (pending: Record<string, unknown>) => {
        pending.expectedIncomingRevisionId = pending.expectedCurrentRevisionId;
      },
      /incoming branch head changed/,
    ],
    [
      'stale base',
      (pending: Record<string, unknown>) => {
        pending.expectedBaseRevisionId = pending.expectedCurrentRevisionId;
      },
      /common ancestor changed/,
    ],
    [
      'unknown resolution key',
      (pending: Record<string, unknown>) => {
        (pending.resolutions as Record<string, unknown>).unknown = {
          choice: 'custom',
          value: 1,
        };
      },
      /unknown resolution key/,
    ],
    [
      'resolution for non-conflict',
      (pending: Record<string, unknown>) => {
        (pending.resolutions as Record<string, unknown>).sepia = {
          choice: 'custom',
          value: 1,
        };
      },
      /not an actual conflict/,
    ],
    [
      'current value mismatch',
      (pending: Record<string, unknown>) => {
        (pending.resolutions as Record<string, { value: number }>).brightness!.value = 80;
      },
      /current resolution.*does not match/,
    ],
  ])('rejects %s', async (_label, mutate, error) => {
    const fixture = await pendingFixture(false);
    const project = rawProject(await createProject(fixture));
    mutate(project.pendingMerge as Record<string, unknown>);
    await expect(parseRaw(project)).rejects.toThrow(error);
  });

  it('rejects incoming value mismatch and pending decisions that disagree with working edits', async () => {
    const complete = await pendingFixture(true);
    const incomingMismatch = rawProject(await createProject(complete));
    const resolutions = (
      incomingMismatch.pendingMerge as {
        resolutions: Record<string, { value: number }>;
      }
    ).resolutions;
    resolutions.brightness!.value = 120;
    await expect(parseRaw(incomingMismatch)).rejects.toThrow(/incoming resolution.*does not match/);

    const workingMismatch = rawProject(await createProject(complete));
    (workingMismatch.workingEdits as EditSettings).contrast = 106;
    await expect(parseRaw(workingMismatch)).rejects.toThrow(
      /working edits do not match.*pending-merge decisions/,
    );
  });
});
