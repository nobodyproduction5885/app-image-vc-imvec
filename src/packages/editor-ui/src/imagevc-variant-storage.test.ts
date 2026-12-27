import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { PngBitmapRenderer, validatePngSourceBytes } from '../../engine/src/bitmapRenderer';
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
  getVerifiedCurrentSnapshot,
  type EditSettings,
  type VerifiedImageRepositoryState,
} from './verified-editor-model';

const NOW = Date.parse('2026-09-21T12:00:00.000Z');
const MASTER_BYTES = 20_000_000;
const PROJECT_BUDGET_BYTES = 30_000_000;
const VARIANT_COUNT = 100;

// Exercise actual PNG decoding through the engine, not a dimension-only mock.
// This is Node codec evidence, not browser/native import or IPC acceptance.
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

const pngFixture = (width: number, height: number, targetBytes?: number): Uint8Array => {
  const data = new Uint8Array(width * height * 4);
  let seed = 0x12345678;
  for (let index = 0; index < data.length; index += 1) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[index] = seed & 0xff;
  }
  const input = { width, height, data, textMetadata: 'x' };
  const encoded = encodePng(input);
  if (targetBytes === undefined) return encoded;
  if (encoded.byteLength > targetBytes) {
    throw new Error('The synthetic PNG exceeds its source-byte budget.');
  }
  // The large fixture has 2048 x 2300 real pixels. Pad its existing PNG text
  // chunk to an exact decimal 20 MB; never commit the binary fixture to Git.
  return encodePng({
    ...input,
    textMetadata: 'x'.repeat(targetBytes - encoded.byteLength + 1),
  });
};

const createVariants = async (
  source: Uint8Array,
  count: number,
): Promise<VerifiedImageRepositoryState> => {
  let repository = await createVerifiedImageRepository({
    sourceName: 'synthetic-master.png',
    sourceHash: await hashSourceBytes(source),
    now: NOW,
  });
  const rootId = repository.branches.main!;
  for (let index = 1; index <= count; index += 1) {
    repository = createVerifiedImageBranch(repository, `variant-${index}`, rootId);
    repository = await commitVerifiedImageRevision(
      repository,
      { ...DEFAULT_EDITS, grayscale: 1, brightness: 50 + index },
      `Synthetic variation ${index}`,
      NOW + index,
    );
  }
  return repository;
};

const representativeEdits = (index: number): EditSettings => {
  const cropEnabled = index % 4 === 0 ? 0 : 1;
  const resizeEnabled = index % 3 === 0 ? 1 : 0;
  const levelsEnabled = index % 2;
  const channelGainsEnabled = index % 5 === 0 ? 0 : 1;

  return {
    ...DEFAULT_EDITS,
    ...(cropEnabled
      ? {
          cropEnabled: 1 as const,
          cropX: index % 32,
          cropY: (index * 3) % 32,
          cropWidth: 1600 - (index % 7) * 50,
          cropHeight: 1800 - (index % 5) * 60,
        }
      : {}),
    ...(resizeEnabled
      ? {
          resizeEnabled: 1 as const,
          resizeWidth: 640 + (index % 5) * 128,
          resizeHeight: 480 + (index % 7) * 96,
        }
      : {}),
    ...(levelsEnabled
      ? {
          levelsEnabled: 1 as const,
          inputBlack: 5 + (index % 20),
          inputWhite: 235 - (index % 10),
          outputBlack: index % 12,
          outputWhite: 245 - (index % 8),
        }
      : {}),
    ...(channelGainsEnabled
      ? {
          channelGainsEnabled: 1 as const,
          redGain: 80 + (index % 41),
          greenGain: 90 + ((index * 3) % 31),
          blueGain: 85 + ((index * 5) % 36),
        }
      : {}),
    rotationQuarterTurns: (index % 4) as 0 | 1 | 2 | 3,
    flipHorizontal: (index % 2) as 0 | 1,
    flipVertical: ((index >> 1) % 2) as 0 | 1,
    brightness: 70 + (index % 61),
    contrast: 80 + (index % 41),
    saturation: 60 + (index % 81),
    grayscale: index % 5 === 0 ? (index * 7) % 101 : 0,
    sepia: index % 7 === 0 ? (index * 11) % 101 : 0,
    invert: index % 11 === 0 ? (index * 13) % 101 : 0,
    hue: -90 + ((index * 17) % 181),
  };
};

const createRepresentativeVariants = async (
  source: Uint8Array,
  count: number,
): Promise<VerifiedImageRepositoryState> => {
  let repository = await createVerifiedImageRepository({
    sourceName: 'synthetic-master.png',
    sourceHash: await hashSourceBytes(source),
    now: NOW,
  });
  const rootId = repository.branches.main!;
  for (let index = 1; index <= count; index += 1) {
    repository = createVerifiedImageBranch(
      repository,
      `representative-${String(index).padStart(3, '0')}`,
      rootId,
    );
    repository = await commitVerifiedImageRevision(
      repository,
      representativeEdits(index),
      `Representative variation ${index}`,
      NOW + index,
    );
  }
  return repository;
};

const save = (source: Uint8Array, repository: VerifiedImageRepositoryState) =>
  createImageVcBundleBytes(
    {
      sourceName: 'synthetic-master.png',
      sourceDataUrl: encodeCanonicalSourceDataUrl(source, 'image/png'),
      sourceHash: repository.sourceHash,
      repository,
      workingEdits: getVerifiedCurrentSnapshot(repository).edits,
    },
    dependencies,
  );

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(
    Buffer.from(right.buffer, right.byteOffset, right.byteLength),
  );

const assertOneSourceEntry = (bundle: Uint8Array, source: Uint8Array): void => {
  const view = new DataView(bundle.buffer, bundle.byteOffset, bundle.byteLength);
  const text = new TextDecoder();
  expect(text.decode(bundle.subarray(0, 8))).toBe('IMAGEVCB');
  expect(view.getUint16(8, false)).toBe(1);
  expect(view.getUint32(16, false)).toBe(1);
  const manifestLength = view.getUint32(12, false);
  const entryStart = 20 + manifestLength;
  const roleLength = view.getUint16(entryStart, false);
  const mimeLength = view.getUint16(entryStart + 2, false);
  const payloadLength = view.getUint32(entryStart + 4, false);
  const roleStart = entryStart + 40;
  const mimeStart = roleStart + roleLength;
  const payloadStart = mimeStart + mimeLength;
  expect(text.decode(bundle.subarray(roleStart, mimeStart))).toBe('source');
  expect(text.decode(bundle.subarray(mimeStart, payloadStart))).toBe('image/png');
  expect(payloadLength).toBe(source.byteLength);
  expect(payloadStart + payloadLength).toBe(bundle.byteLength);
  expect(sameBytes(bundle.subarray(payloadStart), source)).toBe(true);
  expect(text.decode(bundle.subarray(20, entryStart))).not.toContain('data:image/');
};

const renderBranch = (
  source: Uint8Array,
  repository: VerifiedImageRepositoryState,
  branch: string,
): Promise<Uint8Array> => {
  const renderer = new PngBitmapRenderer({
    get: async (hash) => {
      expect(hash).toBe(repository.sourceHash);
      return source;
    },
  });
  const snapshot = getVerifiedCurrentSnapshot(checkoutVerifiedImageBranch(repository, branch));
  return renderer.render(repository.sourceHash, snapshot.edits);
};

describe('one master with lightweight versioned variations', () => {
  it('stores a 20 MB master once with 100 recipes in a project below 30 MB', async () => {
    const source = pngFixture(2048, 2300, MASTER_BYTES);
    expect(source.byteLength).toBe(MASTER_BYTES);
    const repository = await createVariants(source, VARIANT_COUNT);
    expect(Object.keys(repository.branches)).toHaveLength(VARIANT_COUNT + 1);
    expect(Object.keys(repository.revisions)).toHaveLength(VARIANT_COUNT + 1);
    expect(Object.keys(repository.snapshots)).toHaveLength(VARIANT_COUNT + 1);
    for (const snapshot of Object.values(repository.snapshots)) {
      expect(Object.keys(snapshot).sort()).toEqual(['edits', 'id']);
    }

    const bundle = await save(source, repository);
    assertOneSourceEntry(bundle, source);
    expect(bundle.byteLength).toBeLessThan(PROJECT_BUDGET_BYTES);
    expect(bundle.byteLength - source.byteLength).toBeLessThan(1_000_000);

    const reopened = await parseImageVcBundleBytes(bundle, dependencies);
    expect(sameBytes(reopened.sourceBytes, source)).toBe(true);
    expect(reopened.manifest.repository).toEqual(repository);
    expect(reopened.parsedProject.workingEdits).toEqual(
      getVerifiedCurrentSnapshot(repository).edits,
    );
    const resaved = await createImageVcBundleBytes(reopened.parsedProject, dependencies);
    expect(sameBytes(resaved, bundle)).toBe(true);
    assertOneSourceEntry(resaved, source);
  }, 60_000);

  it('stores 100 representative mixed-operation recipes below the 30 MB project budget', async () => {
    const source = pngFixture(2048, 2300, MASTER_BYTES);
    const repository = await createRepresentativeVariants(source, VARIANT_COUNT);

    expect(Object.keys(repository.branches)).toHaveLength(VARIANT_COUNT + 1);
    expect(Object.keys(repository.revisions)).toHaveLength(VARIANT_COUNT + 1);
    expect(Object.keys(repository.snapshots)).toHaveLength(VARIANT_COUNT + 1);

    const snapshots = Object.values(repository.snapshots).map((snapshot) => snapshot.edits);
    expect(snapshots.some((edits) => edits.cropEnabled === 1)).toBe(true);
    expect(snapshots.some((edits) => edits.resizeEnabled === 1)).toBe(true);
    expect(snapshots.some((edits) => edits.levelsEnabled === 1)).toBe(true);
    expect(snapshots.some((edits) => edits.channelGainsEnabled === 1)).toBe(true);
    expect(snapshots.some((edits) => edits.rotationQuarterTurns !== 0)).toBe(true);
    expect(snapshots.some((edits) => edits.flipHorizontal === 1 || edits.flipVertical === 1)).toBe(
      true,
    );
    expect(
      snapshots.some(
        (edits) =>
          edits.grayscale !== 0 || edits.sepia !== 0 || edits.invert !== 0 || edits.hue !== 0,
      ),
    ).toBe(true);

    const bundle = await save(source, repository);
    assertOneSourceEntry(bundle, source);
    expect(bundle.byteLength).toBeLessThan(PROJECT_BUDGET_BYTES);
    expect(bundle.byteLength - source.byteLength).toBeLessThan(1_000_000);

    const reopened = await parseImageVcBundleBytes(bundle, dependencies);
    expect(reopened.manifest.repository).toEqual(repository);
    expect(sameBytes(reopened.sourceBytes, source)).toBe(true);
    const resaved = await createImageVcBundleBytes(reopened.parsedProject, dependencies);
    expect(sameBytes(resaved, bundle)).toBe(true);
  }, 60_000);

  it('edits one variation independently and reproduces PNGs after reopening', async () => {
    const source = pngFixture(3, 2);
    const repository = await createVariants(source, 2);
    const before = JSON.stringify(repository);
    const selected = checkoutVerifiedImageBranch(repository, 'variant-1');
    const updated = await commitVerifiedImageRevision(
      selected,
      { ...getVerifiedCurrentSnapshot(selected).edits, invert: 1 },
      'Invert only variation one',
      NOW + 3,
    );
    expect(JSON.stringify(repository)).toBe(before);
    expect(updated.branches.main).toBe(repository.branches.main);
    expect(updated.branches['variant-2']).toBe(repository.branches['variant-2']);
    expect(updated.branches['variant-1']).not.toBe(repository.branches['variant-1']);
    expect(updated.snapshots).toMatchObject(repository.snapshots);
    expect(updated.revisions).toMatchObject(repository.revisions);
    expect(updated.sourceHash).toBe(repository.sourceHash);
    expect(
      sameBytes(
        await renderBranch(source, repository, 'variant-1'),
        await renderBranch(source, updated, 'variant-1'),
      ),
    ).toBe(false);

    const bundle = await save(source, updated);
    assertOneSourceEntry(bundle, source);
    const reopened = await parseImageVcBundleBytes(bundle, dependencies);
    expect(reopened.manifest.repository).toEqual(updated);
    for (const branch of Object.keys(updated.branches)) {
      expect(
        sameBytes(
          await renderBranch(source, updated, branch),
          await renderBranch(reopened.sourceBytes, reopened.manifest.repository, branch),
        ),
      ).toBe(true);
    }
  });

  it('reuses a recipe snapshot for a metadata-only revision', async () => {
    const source = pngFixture(3, 2);
    const repository = await createVariants(source, 0);
    const updated = await commitVerifiedImageRevision(
      repository,
      DEFAULT_EDITS,
      'Describe the master without duplicating its recipe',
      NOW + 1,
    );
    expect(Object.keys(updated.revisions)).toHaveLength(2);
    expect(Object.keys(updated.snapshots)).toHaveLength(1);
    expect(getVerifiedCurrentSnapshot(updated).id).toBe(getVerifiedCurrentSnapshot(repository).id);
    assertOneSourceEntry(await save(source, updated), source);
  });
});
