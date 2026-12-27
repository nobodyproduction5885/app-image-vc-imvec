import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildRevisionIdentityContent,
  buildSnapshotIdentityContent,
  canonicalRevisionIdentity,
  canonicalSnapshotIdentity,
  computeRevisionId,
  computeSnapshotId,
  EDIT_SCHEMA_VERSION,
  isRevisionId,
  isSnapshotId,
  parseRevisionId,
  parseSnapshotId,
  REVISION_IDENTITY_VERSION,
  RevisionIdentityCollisionGuard,
  revisionIdentityBytes,
  type Sha256Digest,
  SnapshotIdentityCollisionGuard,
  snapshotIdentityBytes,
  VERIFIED_PROJECT_SCHEMA_VERSION,
  verifyRevisionId,
  verifySnapshotId,
  webCryptoSha256,
} from '../src/revisionIdentity';
import { IMAGE_EDIT_SEMANTICS_VERSION } from '../src/rgbaEdits';
import type { EditSettings } from '../src/imageVersioning';
import {
  CHILD_REVISION_VECTOR,
  MERGE_REVISION_VECTOR,
  ROOT_REVISION_VECTOR,
  SNAPSHOT_COMBINED_VECTOR,
  SNAPSHOT_DEFAULT_VECTOR,
} from './revisionIdentity.vectors';

const utf8 = new TextEncoder();

const lowercaseHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

const nodeSha256 = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const constantDigest =
  (value: number): Sha256Digest =>
  async () =>
    new Uint8Array(32).fill(value);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('revision identity constants and parsers', () => {
  it('exposes the reserved identity, edit, project, and renderer versions', () => {
    expect(REVISION_IDENTITY_VERSION).toBe(1);
    expect(EDIT_SCHEMA_VERSION).toBe(5);
    expect(VERIFIED_PROJECT_SCHEMA_VERSION).toBe(7);
    expect(IMAGE_EDIT_SEMANTICS_VERSION).toBe('imagevc-rgba-v5');
  });

  it('accepts strict snapshot and revision identifiers', () => {
    expect(isSnapshotId(SNAPSHOT_DEFAULT_VECTOR.id)).toBe(true);
    expect(parseSnapshotId(SNAPSHOT_DEFAULT_VECTOR.id)).toBe(SNAPSHOT_DEFAULT_VECTOR.id);
    expect(isRevisionId(ROOT_REVISION_VECTOR.id)).toBe(true);
    expect(parseRevisionId(ROOT_REVISION_VECTOR.id)).toBe(ROOT_REVISION_VECTOR.id);
  });

  it.each([
    '',
    'sha256:c6c366a76f295648babc54195e754627477fdf5bfc74ad7c9d14a43d6db51621',
    'rev-c6c366a76f295648',
    'imagevc-snapshot-v2-sha256:c6c366a76f295648babc54195e754627477fdf5bfc74ad7c9d14a43d6db51621',
    'imagevc-snapshot-v1-sha256:C6C366A76F295648BABC54195E754627477FDF5BFC74AD7C9D14A43D6DB51621',
    'imagevc-snapshot-v1-sha256:c6c366a76f295648babc54195e754627477fdf5bfc74ad7c9d14a43d6db5162',
    'imagevc-snapshot-v1-sha256:c6c366a76f295648babc54195e754627477fdf5bfc74ad7c9d14a43d6db516210',
    ' imagevc-snapshot-v1-sha256:c6c366a76f295648babc54195e754627477fdf5bfc74ad7c9d14a43d6db51621',
  ])('rejects malformed snapshot ID %j', (value) => {
    expect(isSnapshotId(value)).toBe(false);
    expect(() => parseSnapshotId(value)).toThrow(/snapshot ID/);
  });

  it.each([
    '',
    SNAPSHOT_DEFAULT_VECTOR.id,
    'rev-45d1116f6bcbbc45',
    'imagevc-revision-v2-sha256:45d1116f6bcbbc45683ac77971baa82b9beb0d2eabf887b468e4f5e2f69ef15b',
    'imagevc-revision-v1-sha256:45D1116F6BCBBC45683AC77971BAA82B9BEB0D2EABF887B468E4F5E2F69EF15B',
    'imagevc-revision-v1-sha256:45d1116f6bcbbc45683ac77971baa82b9beb0d2eabf887b468e4f5e2f69ef15',
    'imagevc-revision-v1-sha256:45d1116f6bcbbc45683ac77971baa82b9beb0d2eabf887b468e4f5e2f69ef15bb',
    'imagevc-revision-v1-sha256:45d1116f6bcbbc45683ac77971baa82b9beb0d2eabf887b468e4f5e2f69ef15b ',
  ])('rejects malformed revision ID %j', (value) => {
    expect(isRevisionId(value)).toBe(false);
    expect(() => parseRevisionId(value)).toThrow(/revision ID/);
  });
});

describe('canonical identity builders and golden vectors', () => {
  it.each([SNAPSHOT_DEFAULT_VECTOR, SNAPSHOT_COMBINED_VECTOR])(
    'matches hardcoded snapshot canonical JSON and Node-independent digest $id',
    async (vector) => {
      expect(canonicalSnapshotIdentity(vector.input)).toBe(vector.canonical);
      expect(new TextDecoder().decode(snapshotIdentityBytes(vector.input))).toBe(vector.canonical);
      expect(nodeSha256(vector.canonical)).toBe(vector.digest);
      expect(await computeSnapshotId(vector.input)).toBe(vector.id);
    },
  );

  it.each([ROOT_REVISION_VECTOR, CHILD_REVISION_VECTOR, MERGE_REVISION_VECTOR])(
    'matches hardcoded revision canonical JSON and Node-independent digest $id',
    async (vector) => {
      expect(canonicalRevisionIdentity(vector.input)).toBe(vector.canonical);
      expect(new TextDecoder().decode(revisionIdentityBytes(vector.input))).toBe(vector.canonical);
      expect(nodeSha256(vector.canonical)).toBe(vector.digest);
      expect(await computeRevisionId(vector.input)).toBe(vector.id);
    },
  );

  it('selects only identity fields and copies edits into the exact schema', () => {
    const input = {
      metadata: { branch: 'ignored' },
      edits: {
        cropEnabled: 0,
        cropX: 0,
        cropY: 0,
        cropWidth: 0,
        cropHeight: 0,
        resizeEnabled: 0,
        resizeWidth: 0,
        resizeHeight: 0,
        levelsEnabled: 0,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
        channelGainsEnabled: 0,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
        flipVertical: 0,
        flipHorizontal: 0,
        rotationQuarterTurns: 0,
        hue: 0,
        sepia: 0,
        grayscale: 0,
        saturation: 100,
        contrast: 100,
        brightness: 100,
        invert: 0,
        ignored: 999,
      },
      rendererSemanticsVersion: 'imagevc-rgba-v5',
      editSchemaVersion: 5,
      sourceHash: SNAPSHOT_DEFAULT_VECTOR.input.sourceHash,
      identityVersion: 1,
    } as typeof SNAPSHOT_DEFAULT_VECTOR.input & {
      metadata: { branch: string };
      edits: EditSettings & { ignored: number };
    };

    expect(buildSnapshotIdentityContent(input)).toEqual(SNAPSHOT_DEFAULT_VECTOR.input);
    expect(canonicalSnapshotIdentity(input)).toBe(SNAPSHOT_DEFAULT_VECTOR.canonical);
  });

  it('preserves ordered parent positions exactly', () => {
    const built = buildRevisionIdentityContent(MERGE_REVISION_VECTOR.input);

    expect(built.parentId).toBe(CHILD_REVISION_VECTOR.id);
    expect(built.mergeParentId).toBe(ROOT_REVISION_VECTOR.id);
  });
});

describe('SHA-256 boundary', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ])('matches the published SHA-256 known answer for %j', async (value, expected) => {
    expect(lowercaseHex(await webCryptoSha256(utf8.encode(value)))).toBe(expected);
  });

  it('copies digest input before invoking an injected implementation', async () => {
    const original = snapshotIdentityBytes(SNAPSHOT_DEFAULT_VECTOR.input);
    const before = Uint8Array.from(original);
    const digest: Sha256Digest = async (bytes) => {
      bytes.fill(0);
      return new Uint8Array(32);
    };

    await computeSnapshotId(SNAPSHOT_DEFAULT_VECTOR.input, digest);

    expect(original).toEqual(before);
  });

  it.each([31, 33])('rejects injected digests returning %i bytes', async (length) => {
    const digest: Sha256Digest = async () => new Uint8Array(length);

    await expect(computeSnapshotId(SNAPSHOT_DEFAULT_VECTOR.input, digest)).rejects.toThrow(
      `exactly 32 bytes; received ${length.toString()}`,
    );
    await expect(computeRevisionId(ROOT_REVISION_VECTOR.input, digest)).rejects.toThrow(
      `exactly 32 bytes; received ${length.toString()}`,
    );
  });

  it('propagates injected digest failures with identity context', async () => {
    const digest: Sha256Digest = async () => {
      throw new Error('test digest unavailable');
    };

    await expect(computeSnapshotId(SNAPSHOT_DEFAULT_VECTOR.input, digest)).rejects.toThrow(
      'Failed to compute snapshot SHA-256 digest. test digest unavailable',
    );
    await expect(computeRevisionId(ROOT_REVISION_VECTOR.input, digest)).rejects.toThrow(
      'Failed to compute revision SHA-256 digest. test digest unavailable',
    );
  });

  it('rejects when Web Crypto is unavailable', async () => {
    vi.stubGlobal('crypto', undefined);

    await expect(webCryptoSha256(new Uint8Array())).rejects.toThrow(
      'Web Crypto SHA-256 is unavailable',
    );
  });

  it('verifies matching IDs and rejects actionable mismatches', async () => {
    await expect(
      verifySnapshotId(SNAPSHOT_DEFAULT_VECTOR.id, SNAPSHOT_DEFAULT_VECTOR.input),
    ).resolves.toBe(SNAPSHOT_DEFAULT_VECTOR.id);
    await expect(
      verifyRevisionId(ROOT_REVISION_VECTOR.id, ROOT_REVISION_VECTOR.input),
    ).resolves.toBe(ROOT_REVISION_VECTOR.id);
    await expect(
      verifySnapshotId(SNAPSHOT_COMBINED_VECTOR.id, SNAPSHOT_DEFAULT_VECTOR.input),
    ).rejects.toThrow(/Snapshot identity mismatch/);
    await expect(
      verifyRevisionId(CHILD_REVISION_VECTOR.id, ROOT_REVISION_VECTOR.input),
    ).rejects.toThrow(/Revision identity mismatch/);
  });

  it('strictly parses an expected ID before invoking the digest', async () => {
    const digest = vi.fn<Sha256Digest>(constantDigest(0));

    await expect(
      verifySnapshotId('rev-invalid', SNAPSHOT_DEFAULT_VECTOR.input, digest),
    ).rejects.toThrow(/snapshot ID/);
    await expect(
      verifyRevisionId('rev-invalid', ROOT_REVISION_VECTOR.input, digest),
    ).rejects.toThrow(/revision ID/);
    expect(digest).not.toHaveBeenCalled();
  });
});

describe('identity semantics', () => {
  it('ignores object and edit key insertion order', async () => {
    const reordered = {
      edits: {
        cropEnabled: 0,
        cropX: 0,
        cropY: 0,
        cropWidth: 0,
        cropHeight: 0,
        resizeEnabled: 0,
        resizeWidth: 0,
        resizeHeight: 0,
        levelsEnabled: 0,
        inputBlack: 0,
        inputWhite: 255,
        outputBlack: 0,
        outputWhite: 255,
        channelGainsEnabled: 0,
        redGain: 100,
        greenGain: 100,
        blueGain: 100,
        flipVertical: 0,
        flipHorizontal: 0,
        rotationQuarterTurns: 0,
        hue: 0,
        invert: 0,
        sepia: 0,
        grayscale: 0,
        saturation: 100,
        contrast: 100,
        brightness: 100,
      },
      rendererSemanticsVersion: 'imagevc-rgba-v5',
      sourceHash: SNAPSHOT_DEFAULT_VECTOR.input.sourceHash,
      identityVersion: 1,
      editSchemaVersion: 5,
    } satisfies typeof SNAPSHOT_DEFAULT_VECTOR.input;

    expect(snapshotIdentityBytes(reordered)).toEqual(
      snapshotIdentityBytes(SNAPSHOT_DEFAULT_VECTOR.input),
    );
    await expect(computeSnapshotId(reordered)).resolves.toBe(SNAPSHOT_DEFAULT_VECTOR.id);
  });

  it('binds complete levels and channel-gain tuples into snapshot identity', async () => {
    const levelsChanged = await computeSnapshotId({
      ...SNAPSHOT_DEFAULT_VECTOR.input,
      edits: {
        ...SNAPSHOT_DEFAULT_VECTOR.input.edits,
        levelsEnabled: 1,
        inputBlack: 10,
        inputWhite: 240,
      },
    });
    const gainsChanged = await computeSnapshotId({
      ...SNAPSHOT_DEFAULT_VECTOR.input,
      edits: {
        ...SNAPSHOT_DEFAULT_VECTOR.input.edits,
        channelGainsEnabled: 1,
        redGain: 110,
        greenGain: 90,
        blueGain: 130,
      },
    });

    expect(levelsChanged).not.toBe(SNAPSHOT_DEFAULT_VECTOR.id);
    expect(gainsChanged).not.toBe(SNAPSHOT_DEFAULT_VECTOR.id);
    expect(levelsChanged).not.toBe(gainsChanged);
  });

  it('ignores metadata and branch names that are outside identity content', async () => {
    const snapshotA = { ...SNAPSHOT_DEFAULT_VECTOR.input, metadata: { title: 'A' } };
    const snapshotB = { ...SNAPSHOT_DEFAULT_VECTOR.input, metadata: { title: 'B' } };
    const revisionA = { ...ROOT_REVISION_VECTOR.input, branch: 'main' };
    const revisionB = { ...ROOT_REVISION_VECTOR.input, branch: 'renamed' };

    await expect(computeSnapshotId(snapshotA)).resolves.toBe(await computeSnapshotId(snapshotB));
    await expect(computeRevisionId(revisionA)).resolves.toBe(await computeRevisionId(revisionB));
  });

  it('changes revision identity when message or timestamp changes', async () => {
    const original = await computeRevisionId(ROOT_REVISION_VECTOR.input);
    const changedMessage = await computeRevisionId({
      ...ROOT_REVISION_VECTOR.input,
      message: 'Import another demo.png',
    });
    const changedTimestamp = await computeRevisionId({
      ...ROOT_REVISION_VECTOR.input,
      createdAt: '2026-01-02T03:04:05.679Z',
    });

    expect(changedMessage).not.toBe(original);
    expect(changedTimestamp).not.toBe(original);
    expect(changedTimestamp).not.toBe(changedMessage);
  });

  it('keeps deliberate revisions distinct when only the canonical timestamp differs', async () => {
    const first = await computeRevisionId(CHILD_REVISION_VECTOR.input);
    const second = await computeRevisionId({
      ...CHILD_REVISION_VECTOR.input,
      createdAt: '2026-01-02T03:05:06.790Z',
    });

    expect(second).not.toBe(first);
  });

  it('changes revision identity when ordered parents are swapped', async () => {
    const original = await computeRevisionId(MERGE_REVISION_VECTOR.input);
    const swapped = await computeRevisionId({
      ...MERGE_REVISION_VECTOR.input,
      parentId: MERGE_REVISION_VECTOR.input.mergeParentId,
      mergeParentId: MERGE_REVISION_VECTOR.input.parentId,
    });

    expect(swapped).not.toBe(original);
  });

  it('distinguishes a null merge parent from a real merge parent', async () => {
    const merge = await computeRevisionId(MERGE_REVISION_VECTOR.input);
    const ordinary = await computeRevisionId({
      ...MERGE_REVISION_VECTOR.input,
      mergeParentId: null,
    });

    expect(ordinary).not.toBe(merge);
  });
});

describe('identity input validation', () => {
  it.each([
    { ...SNAPSHOT_DEFAULT_VECTOR.input.edits, brightness: 201 },
    { ...SNAPSHOT_DEFAULT_VECTOR.input.edits, hue: -181 },
    { ...SNAPSHOT_DEFAULT_VECTOR.input.edits, saturation: Number.NaN },
    { ...SNAPSHOT_DEFAULT_VECTOR.input.edits, contrast: Number.POSITIVE_INFINITY },
    { ...SNAPSHOT_DEFAULT_VECTOR.input.edits, grayscale: Number.NEGATIVE_INFINITY },
    {
      ...SNAPSHOT_DEFAULT_VECTOR.input.edits,
      levelsEnabled: 1,
      inputBlack: 200,
      inputWhite: 200,
    },
    {
      ...SNAPSHOT_DEFAULT_VECTOR.input.edits,
      channelGainsEnabled: 1,
      blueGain: 401,
    },
    {
      ...SNAPSHOT_DEFAULT_VECTOR.input.edits,
      levelsEnabled: 0,
      inputBlack: 1,
    },
  ])('rejects invalid or non-finite edit settings before hashing', async (edits) => {
    const input = { ...SNAPSHOT_DEFAULT_VECTOR.input, edits: edits as EditSettings };
    const digest = vi.fn<Sha256Digest>(constantDigest(0));

    await expect(computeSnapshotId(input, digest)).rejects.toThrow(/edit settings/);
    expect(digest).not.toHaveBeenCalled();
  });

  it('rejects malformed source hashes through the existing parser', () => {
    expect(() =>
      buildSnapshotIdentityContent({
        ...SNAPSHOT_DEFAULT_VECTOR.input,
        sourceHash: 'sha256:ABCDEF',
      }),
    ).toThrow(/SHA-256 content hash/);
  });

  it('rejects unsupported identity, edit-schema, and renderer versions', () => {
    expect(() =>
      buildSnapshotIdentityContent({
        ...SNAPSHOT_DEFAULT_VECTOR.input,
        identityVersion: 2,
      }),
    ).toThrow(/Snapshot identity version must be 1/);
    expect(() =>
      buildSnapshotIdentityContent({
        ...SNAPSHOT_DEFAULT_VECTOR.input,
        editSchemaVersion: 2,
      }),
    ).toThrow(/Edit schema version must be 5/);
    expect(() =>
      buildSnapshotIdentityContent({
        ...SNAPSHOT_DEFAULT_VECTOR.input,
        rendererSemanticsVersion: 'imagevc-rgba-v2',
      }),
    ).toThrow(/Renderer semantics version must be imagevc-rgba-v5/);
    expect(() =>
      buildRevisionIdentityContent({ ...ROOT_REVISION_VECTOR.input, identityVersion: 2 }),
    ).toThrow(/Revision identity version must be 1/);
  });

  it.each([
    '2026-01-02T03:04:05Z',
    '2026-01-02T03:04:05.678+00:00',
    '2026-01-02t03:04:05.678z',
    '2026-02-30T03:04:05.678Z',
    '+002026-01-02T03:04:05.678Z',
  ])('rejects non-canonical timestamp %s', (createdAt) => {
    expect(() =>
      buildRevisionIdentityContent({ ...ROOT_REVISION_VECTOR.input, createdAt }),
    ).toThrow(/timestamp/);
  });

  it.each(['', '   ', ' padded', 'padded ', 'e\u0301'])(
    'rejects empty or non-normalized message %j',
    (message) => {
      expect(() =>
        buildRevisionIdentityContent({ ...ROOT_REVISION_VECTOR.input, message }),
      ).toThrow(/message/);
    },
  );

  it('rejects a merge parent without an ordered primary parent', () => {
    expect(() =>
      buildRevisionIdentityContent({
        ...MERGE_REVISION_VECTOR.input,
        parentId: null,
      }),
    ).toThrow(/ordered primary parent/);
  });
});

describe('collision guards', () => {
  it('accepts repeated identical snapshot and revision content', async () => {
    const snapshotGuard = new SnapshotIdentityCollisionGuard();
    const revisionGuard = new RevisionIdentityCollisionGuard();

    expect(
      snapshotGuard.record(SNAPSHOT_DEFAULT_VECTOR.id, SNAPSHOT_DEFAULT_VECTOR.canonical),
    ).toBe(SNAPSHOT_DEFAULT_VECTOR.id);
    expect(
      snapshotGuard.record(SNAPSHOT_DEFAULT_VECTOR.id, SNAPSHOT_DEFAULT_VECTOR.canonical),
    ).toBe(SNAPSHOT_DEFAULT_VECTOR.id);
    expect(revisionGuard.record(ROOT_REVISION_VECTOR.id, ROOT_REVISION_VECTOR.canonical)).toBe(
      ROOT_REVISION_VECTOR.id,
    );
    expect(revisionGuard.record(ROOT_REVISION_VECTOR.id, ROOT_REVISION_VECTOR.canonical)).toBe(
      ROOT_REVISION_VECTOR.id,
    );
  });

  it('detects different canonical content under a simulated constant digest', async () => {
    const digest = constantDigest(0x5a);
    const firstSnapshotId = await computeSnapshotId(SNAPSHOT_DEFAULT_VECTOR.input, digest);
    const secondSnapshotId = await computeSnapshotId(SNAPSHOT_COMBINED_VECTOR.input, digest);
    const snapshotGuard = new SnapshotIdentityCollisionGuard();
    snapshotGuard.record(firstSnapshotId, canonicalSnapshotIdentity(SNAPSHOT_DEFAULT_VECTOR.input));

    expect(() =>
      snapshotGuard.record(
        secondSnapshotId,
        canonicalSnapshotIdentity(SNAPSHOT_COMBINED_VECTOR.input),
      ),
    ).toThrow(/collision\/content mismatch/);

    const firstRevisionId = await computeRevisionId(ROOT_REVISION_VECTOR.input, digest);
    const secondRevisionId = await computeRevisionId(CHILD_REVISION_VECTOR.input, digest);
    const revisionGuard = new RevisionIdentityCollisionGuard();
    revisionGuard.record(firstRevisionId, canonicalRevisionIdentity(ROOT_REVISION_VECTOR.input));

    expect(() =>
      revisionGuard.record(
        secondRevisionId,
        canonicalRevisionIdentity(CHILD_REVISION_VECTOR.input),
      ),
    ).toThrow(/collision\/content mismatch/);
  });

  it('does not allow snapshot and revision identifiers to mix', () => {
    const snapshotGuard = new SnapshotIdentityCollisionGuard();
    const revisionGuard = new RevisionIdentityCollisionGuard();

    expect(() =>
      snapshotGuard.record(ROOT_REVISION_VECTOR.id, ROOT_REVISION_VECTOR.canonical),
    ).toThrow(/snapshot ID/);
    expect(() =>
      revisionGuard.record(SNAPSHOT_DEFAULT_VECTOR.id, SNAPSHOT_DEFAULT_VECTOR.canonical),
    ).toThrow(/revision ID/);
  });
});
