import { describe, expect, it } from 'vitest';

import {
  PngBitmapRenderer,
  decodePngSourceBytes,
  validatePngSourceBytes,
} from '../../engine/src/bitmapRenderer';
import { encodePng } from '../../engine/src/infrastructure/rendering/png';
import {
  createImageVcBundleBytes,
  encodeCanonicalSourceDataUrl,
  parseImageVcBundleBytes,
  type ImageVcBundleCodecDependencies,
} from './imagevc-bundle';
import { hashSourceBytes } from './source-integrity';
import {
  DEFAULT_EDITS,
  checkoutVerifiedImageBranch,
  commitVerifiedImageRevision,
  createVerifiedImageBranch,
  createVerifiedImageRepository,
  getVerifiedBranchHistory,
  getVerifiedCurrentSnapshot,
  restoreVerifiedImageRevisionToWorkingEdits,
  type EditSettings,
  type RevisionId,
  type VerifiedImageRepositoryState,
} from './verified-editor-model';

const NOW = Date.parse('2026-09-21T12:00:00.000Z');
const SOURCE_NAME = 'synthetic-replay.png';

// Small, asymmetric RGBA fixture with transparent, translucent and opaque pixels.
// These tests establish Node PNG replay, not browser/native parity or performance.
const sourceFixture = (): Uint8Array =>
  encodePng({
    width: 4,
    height: 3,
    data: Uint8Array.from([
      220, 30, 10, 0, 40, 180, 60, 64, 20, 70, 210, 128, 240, 200, 30, 255, 70, 20, 160, 255, 10,
      160, 190, 128, 180, 80, 20, 64, 30, 220, 110, 0, 200, 40, 140, 64, 90, 130, 230, 255, 150,
      210, 50, 0, 230, 100, 80, 128,
    ]),
    textMetadata: 'Synthetic ImageVC replay fixture',
  });

const dependencies: ImageVcBundleCodecDependencies = {
  validateDimensions: async (_sourceDataUrl, source) => {
    const { width, height } = validatePngSourceBytes(source.bytes);
    return {
      originalWidth: width,
      originalHeight: height,
      workingWidth: width,
      workingHeight: height,
    };
  },
};

const createRepository = async (source: Uint8Array) =>
  createVerifiedImageRepository({
    sourceHash: await hashSourceBytes(source),
    sourceName: SOURCE_NAME,
    now: NOW,
  });

const renderRevision = (
  source: Uint8Array,
  repository: VerifiedImageRepositoryState,
  revisionId: RevisionId,
): Promise<Uint8Array> =>
  new PngBitmapRenderer({
    get: async (hash) => {
      expect(hash).toBe(repository.sourceHash);
      return source;
    },
  }).render(
    repository.sourceHash,
    restoreVerifiedImageRevisionToWorkingEdits(repository, revisionId),
  );

const roundTrip = async (
  source: Uint8Array,
  repository: VerifiedImageRepositoryState,
  workingEdits: EditSettings = getVerifiedCurrentSnapshot(repository).edits,
) => {
  const bytes = await createImageVcBundleBytes(
    {
      sourceName: SOURCE_NAME,
      sourceDataUrl: encodeCanonicalSourceDataUrl(source, 'image/png'),
      sourceHash: repository.sourceHash,
      repository,
      workingEdits,
    },
    dependencies,
  );
  // The codec validates framing, role, MIME and hash. Independently assert the
  // on-wire source-entry count and absence of an inline source in the manifest.
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(header.getUint32(16, false)).toBe(1);
  const manifestEnd = 20 + header.getUint32(12, false);
  expect(new TextDecoder().decode(bytes.subarray(20, manifestEnd))).not.toContain('data:image/');
  const reopened = await parseImageVcBundleBytes(bytes, dependencies);
  expect(reopened.sourceBytes).toEqual(source);
  expect(reopened.manifest.source).toEqual({
    role: 'source',
    hash: repository.sourceHash,
    mimeType: 'image/png',
    byteLength: source.byteLength,
  });
  expect(reopened.manifest.repository).toEqual(repository);
  expect(reopened.parsedProject.workingEdits).toEqual(workingEdits);
  expect(await createImageVcBundleBytes(reopened.parsedProject, dependencies)).toEqual(bytes);
  return reopened;
};

interface ReplayCase {
  name: string;
  overrides: Partial<EditSettings>;
  width: number;
  height: number;
  alpha: number[];
}

// Hand-specified alpha oracles, not expectations computed by a second copy of
// the pixel pipeline. Color/tone operations must not change these alpha values.
const replayCases: ReplayCase[] = [
  {
    name: 'cropped-rotated-upscale',
    overrides: {
      cropEnabled: 1,
      cropX: 1,
      cropY: 0,
      cropWidth: 2,
      cropHeight: 3,
      flipHorizontal: 1,
      rotationQuarterTurns: 1,
      resizeEnabled: 1,
      resizeWidth: 6,
      resizeHeight: 4,
      levelsEnabled: 1,
      inputBlack: 12,
      inputWhite: 235,
      outputBlack: 5,
      outputWhite: 245,
      channelGainsEnabled: 1,
      redGain: 120,
      greenGain: 85,
      blueGain: 110,
      brightness: 115,
      contrast: 90,
      saturation: 130,
      grayscale: 10,
      sepia: 20,
      invert: 15,
      hue: 30,
    },
    width: 6,
    height: 4,
    alpha: [
      0, 0, 64, 64, 128, 128, 0, 0, 64, 64, 128, 128, 255, 255, 128, 128, 64, 64, 255, 255, 128,
      128, 64, 64,
    ],
  },
  {
    name: 'cropped-vertical-quarter-turn',
    overrides: {
      cropEnabled: 1,
      cropX: 0,
      cropY: 1,
      cropWidth: 4,
      cropHeight: 2,
      flipVertical: 1,
      rotationQuarterTurns: 3,
      brightness: 80,
      contrast: 125,
      saturation: 70,
      hue: -45,
    },
    width: 2,
    height: 4,
    alpha: [128, 0, 0, 64, 255, 128, 64, 255],
  },
  {
    name: 'flipped-half-turn-downscale',
    overrides: {
      flipHorizontal: 1,
      rotationQuarterTurns: 2,
      resizeEnabled: 1,
      resizeWidth: 2,
      resizeHeight: 3,
      grayscale: 65,
      sepia: 35,
      invert: 20,
      contrast: 110,
    },
    width: 2,
    height: 3,
    alpha: [255, 128, 128, 0, 64, 255],
  },
  {
    name: 'tone-color-at-source-size',
    overrides: {
      levelsEnabled: 1,
      inputBlack: 20,
      inputWhite: 220,
      outputBlack: 10,
      outputWhite: 240,
      channelGainsEnabled: 1,
      redGain: 75,
      greenGain: 135,
      blueGain: 110,
      brightness: 105,
      contrast: 95,
      saturation: 150,
      grayscale: 25,
      sepia: 15,
      invert: 35,
      hue: 60,
    },
    width: 4,
    height: 3,
    alpha: [0, 64, 128, 255, 255, 128, 64, 0, 64, 255, 0, 128],
  },
];

describe('nested variations and mixed-operation PNG replay', () => {
  it('keeps descendants and historical exports fixed after reopened ancestors advance', async () => {
    const source = sourceFixture();
    let repository = await createRepository(source);
    const rootId = repository.branches.main!;
    repository = await commitVerifiedImageRevision(
      createVerifiedImageBranch(repository, 'parent'),
      { ...DEFAULT_EDITS, brightness: 110 },
      'Parent treatment',
      NOW + 1,
    );
    const parentId = repository.branches.parent!;
    repository = await commitVerifiedImageRevision(
      createVerifiedImageBranch(repository, 'child'),
      { ...getVerifiedCurrentSnapshot(repository).edits, ...replayCases[0]!.overrides },
      'Child composition',
      NOW + 2,
    );
    const childId = repository.branches.child!;
    repository = await commitVerifiedImageRevision(
      createVerifiedImageBranch(repository, 'grandchild'),
      {
        ...getVerifiedCurrentSnapshot(repository).edits,
        resizeWidth: 3,
        resizeHeight: 2,
        hue: -60,
      },
      'Grandchild treatment',
      NOW + 3,
    );
    const grandchildId = repository.branches.grandchild!;
    repository = createVerifiedImageBranch(repository, 'sibling', parentId);
    expect(
      getVerifiedBranchHistory(repository, 'grandchild').map((revision) => revision.id),
    ).toEqual([grandchildId, childId, parentId, rootId]);
    expect(repository.revisions[childId]!.parentId).toBe(parentId);
    expect(repository.revisions[grandchildId]!.parentId).toBe(childId);
    const before = JSON.stringify(repository);
    const captured = new Map<RevisionId, Uint8Array>();
    for (const revision of Object.values(repository.revisions)) {
      captured.set(revision.id, await renderRevision(source, repository, revision.id));
    }
    const initiallyReopened = await roundTrip(source, repository);
    let advanced = await commitVerifiedImageRevision(
      checkoutVerifiedImageBranch(initiallyReopened.manifest.repository, 'parent'),
      { ...restoreVerifiedImageRevisionToWorkingEdits(repository, parentId), invert: 100 },
      'Change parent after descendants exist',
      NOW + 4,
    );
    advanced = await commitVerifiedImageRevision(
      checkoutVerifiedImageBranch(advanced, 'main'),
      { ...DEFAULT_EDITS, sepia: 100, brightness: 60 },
      'Change root branch after descendants exist',
      NOW + 5,
    );
    expect(JSON.stringify(repository)).toBe(before);
    expect(advanced.branches.main).not.toBe(rootId);
    expect(advanced.branches.parent).not.toBe(parentId);
    expect(advanced.snapshots).toMatchObject(repository.snapshots);
    expect(advanced.revisions).toMatchObject(repository.revisions);
    expect(Object.keys(advanced.revisions)).toHaveLength(
      Object.keys(repository.revisions).length + 2,
    );
    expect(await renderRevision(source, advanced, advanced.branches.parent!)).not.toEqual(
      captured.get(parentId),
    );
    expect(await renderRevision(source, advanced, advanced.branches.main!)).not.toEqual(
      captured.get(rootId),
    );
    for (const branch of ['child', 'grandchild', 'sibling']) {
      expect(advanced.branches[branch]).toBe(repository.branches[branch]);
      expect(getVerifiedBranchHistory(advanced, branch)).toEqual(
        getVerifiedBranchHistory(repository, branch),
      );
    }

    advanced = checkoutVerifiedImageBranch(advanced, 'grandchild');
    const committedEdits = getVerifiedCurrentSnapshot(advanced).edits;
    const workingEdits = { ...committedEdits, brightness: 137 };
    expect(workingEdits).not.toEqual(committedEdits);
    const reopened = await roundTrip(source, advanced, workingEdits);
    expect(getVerifiedCurrentSnapshot(reopened.manifest.repository).edits).toEqual(committedEdits);
    expect(reopened.manifest.repository.sourceHash).toBe(repository.sourceHash);
    for (const branch of ['child', 'grandchild', 'sibling']) {
      expect(getVerifiedBranchHistory(reopened.manifest.repository, branch)).toEqual(
        getVerifiedBranchHistory(repository, branch),
      );
    }
    for (const [revisionId, png] of captured) {
      expect(await renderRevision(source, advanced, revisionId)).toEqual(png);
      expect(
        await renderRevision(reopened.sourceBytes, reopened.manifest.repository, revisionId),
      ).toEqual(png);
    }
  });

  it.each(replayCases)(
    'replays $name with fixed dimensions, alpha and retained history',
    async (testCase) => {
      const source = sourceFixture();
      const root = await createRepository(source);
      const recipe = { ...DEFAULT_EDITS, ...testCase.overrides };
      const repository = await commitVerifiedImageRevision(
        createVerifiedImageBranch(root, testCase.name),
        recipe,
        `Mixed recipe: ${testCase.name}`,
        NOW + 1,
      );
      const firstId = repository.branches[testCase.name]!;
      const png = await renderRevision(source, repository, firstId);
      const decoded = decodePngSourceBytes(png);
      expect({ width: decoded.width, height: decoded.height }).toEqual({
        width: testCase.width,
        height: testCase.height,
      });
      expect(Array.from(decoded.rgba).filter((_value, index) => index % 4 === 3)).toEqual(
        testCase.alpha,
      );
      const updated = await commitVerifiedImageRevision(
        repository,
        { ...recipe, invert: 100 },
        'Refine without replacing the earlier recipe',
        NOW + 2,
      );
      const updatedId = updated.branches[testCase.name]!;
      expect(updatedId).not.toBe(firstId);
      expect(updated.branches.main).toBe(root.branches.main);
      expect(getVerifiedBranchHistory(updated).map((revision) => revision.id)).toEqual([
        updatedId,
        firstId,
        root.branches.main,
      ]);
      expect(restoreVerifiedImageRevisionToWorkingEdits(updated, firstId)).toEqual(recipe);
      expect(await renderRevision(source, updated, updatedId)).not.toEqual(png);
      const reopened = await roundTrip(source, updated);
      for (const revision of Object.values(updated.revisions)) {
        expect(
          await renderRevision(reopened.sourceBytes, reopened.manifest.repository, revision.id),
        ).toEqual(await renderRevision(source, updated, revision.id));
      }
      expect(
        await renderRevision(reopened.sourceBytes, reopened.manifest.repository, firstId),
      ).toEqual(png);
    },
  );
});
