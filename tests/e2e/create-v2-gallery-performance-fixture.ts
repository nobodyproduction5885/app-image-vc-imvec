import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';

import {
  PngBitmapRenderer,
  validatePngSourceBytes,
} from '../../src/packages/engine/src/bitmapRenderer';
import { encodePng } from '../../src/packages/engine/src/infrastructure/rendering/png';
import {
  createImageVcBundleBytes,
  encodeCanonicalSourceDataUrl,
  type ImageVcBundleCodecDependencies,
} from '../../src/services/ui/app/imagevc-bundle';
import { hashSourceBytes } from '../../src/services/ui/app/source-integrity';
import {
  DEFAULT_EDITS,
  commitVerifiedImageRevision,
  createVerifiedImageBranch,
  createVerifiedImageRepository,
  getVerifiedCurrentSnapshot,
  type EditSettings,
  type VerifiedImageRepositoryState,
} from '../../src/packages/editor-ui/src/verified-editor-model';

const NOW = Date.parse('2026-09-28T00:00:00.000Z');
const MASTER_BYTES = 20_000_000;
const WIDTH = 2048;
const HEIGHT = 2300;
const VARIATIONS = 100;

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

const pngFixture = (): Uint8Array => {
  const data = new Uint8Array(WIDTH * HEIGHT * 4);
  let seed = 0x12345678;
  for (let index = 0; index < data.length; index += 1) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[index] = seed & 0xff;
  }
  const input = { width: WIDTH, height: HEIGHT, data, textMetadata: 'x' };
  const encoded = encodePng(input);
  if (encoded.byteLength > MASTER_BYTES) {
    throw new Error('The generated performance PNG exceeds the 20 MB source budget.');
  }
  const source = encodePng({
    ...input,
    textMetadata: 'x'.repeat(MASTER_BYTES - encoded.byteLength + 1),
  });
  if (source.byteLength !== MASTER_BYTES) {
    throw new Error(`Expected ${MASTER_BYTES} source bytes; received ${source.byteLength}.`);
  }
  return source;
};

const editsFor = (index: number): EditSettings => {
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

const createRepository = async (source: Uint8Array): Promise<VerifiedImageRepositoryState> => {
  let repository = await createVerifiedImageRepository({
    sourceName: 'v2-performance-master.png',
    sourceHash: await hashSourceBytes(source),
    now: NOW,
  });
  const rootId = repository.branches.main!;
  for (let index = 1; index <= VARIATIONS; index += 1) {
    repository = createVerifiedImageBranch(
      repository,
      `variation-${String(index).padStart(3, '0')}`,
      rootId,
    );
    repository = await commitVerifiedImageRevision(
      repository,
      editsFor(index),
      `Representative variation ${index}`,
      NOW + index,
    );
  }
  return repository;
};

const main = async (): Promise<void> => {
  const bundlePath = process.argv[2];
  const metadataPath = process.argv[3];
  if (!bundlePath || !metadataPath) {
    throw new Error('Expected bundle and metadata output paths.');
  }

  const source = pngFixture();
  const repository = await createRepository(source);
  const bundle = await createImageVcBundleBytes(
    {
      sourceName: 'v2-performance-master.png',
      sourceDataUrl: encodeCanonicalSourceDataUrl(source, 'image/png'),
      sourceHash: repository.sourceHash,
      repository,
      workingEdits: getVerifiedCurrentSnapshot(repository).edits,
    },
    dependencies,
  );
  if (bundle.byteLength >= 30_000_000) {
    throw new Error(`Representative project exceeds 30 MB: ${bundle.byteLength} bytes.`);
  }

  // Decode/render one representative branch here to ensure the generated fixture is
  // not only structurally serializable. Full 100-card rendering belongs to Playwright.
  const renderer = new PngBitmapRenderer({ get: async () => source });
  await renderer.render(
    repository.sourceHash,
    repository.snapshots[repository.revisions[repository.branches['variation-100']!]!.snapshotId]!
      .edits,
  );

  await writeFile(bundlePath, bundle);
  await writeFile(
    metadataPath,
    JSON.stringify(
      {
        sourceBytes: source.byteLength,
        bundleBytes: bundle.byteLength,
        projectOverheadBytes: bundle.byteLength - source.byteLength,
        width: WIDTH,
        height: HEIGHT,
        variations: VARIATIONS,
        branchCount: Object.keys(repository.branches).length,
        revisionCount: Object.keys(repository.revisions).length,
        snapshotCount: Object.keys(repository.snapshots).length,
        currentBranch: repository.currentBranch,
        sourceHash: repository.sourceHash,
      },
      null,
      2,
    ) + '\n',
  );
};

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
