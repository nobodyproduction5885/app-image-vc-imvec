import {
  editsEqual,
  isEditSettings,
  isImageRepositoryState,
  restorePendingImageMerge,
  type EditSettings,
  type ImageRepositoryState,
  type PendingImageMerge,
} from './editor-model';
import {
  migrateEditSettingsV1ToV2,
  migrateEditSettingsV2ToV3,
  migrateEditSettingsV3ToV4,
  migrateEditSettingsV4ToV5,
} from './verified-editor-model';
import {
  assertSourceHash,
  decodeSourceDataUrl,
  verifySourceHash,
  type DecodedSource,
  type SourceHash,
} from './source-integrity';

export interface ImageProjectFile {
  format: 'imagevc-project';
  version: 1;
  sourceName: string;
  sourceDataUrl: string;
  sourceHash: SourceHash;
  repository: ImageRepositoryState;
  workingEdits: EditSettings;
  pendingMerge?: PendingImageMerge;
}

export interface ParsedImageProjectFile extends ImageProjectFile {
  decodedSource: DecodedSource;
}

export const MAX_PROJECT_BYTES = 64 * 1024 * 1024;
export { MAX_SOURCE_BYTES } from './source-integrity';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength;

const normalizeStoredEdits = (value: unknown): EditSettings => {
  if (isEditSettings(value)) return { ...value };
  try {
    return migrateEditSettingsV4ToV5(value);
  } catch {
    try {
      return migrateEditSettingsV4ToV5(migrateEditSettingsV3ToV4(value));
    } catch {
      try {
        return migrateEditSettingsV4ToV5(
          migrateEditSettingsV3ToV4(migrateEditSettingsV2ToV3(value)),
        );
      } catch {
        return migrateEditSettingsV4ToV5(
          migrateEditSettingsV3ToV4(migrateEditSettingsV2ToV3(migrateEditSettingsV1ToV2(value))),
        );
      }
    }
  }
};

const normalizeLegacyRepository = (value: unknown): unknown => {
  if (!isRecord(value) || !isRecord(value.revisions)) return value;
  return {
    ...value,
    revisions: Object.fromEntries(
      Object.entries(value.revisions).map(([id, revision]) => [
        id,
        isRecord(revision)
          ? { ...revision, edits: normalizeStoredEdits(revision.edits) }
          : revision,
      ]),
    ),
  };
};

export const createProjectFile = (
  sourceName: string,
  sourceDataUrl: string,
  sourceHash: SourceHash,
  repository: ImageRepositoryState,
  workingEdits: EditSettings,
  pendingMerge?: PendingImageMerge,
): ImageProjectFile => ({
  format: 'imagevc-project',
  version: 1,
  sourceName,
  sourceDataUrl,
  sourceHash: assertSourceHash(sourceHash),
  repository,
  workingEdits: { ...workingEdits },
  ...(pendingMerge
    ? {
        pendingMerge: {
          ...pendingMerge,
          resolutions: Object.fromEntries(
            Object.entries(pendingMerge.resolutions).map(([key, resolution]) => [
              key,
              resolution ? { ...resolution } : resolution,
            ]),
          ) as PendingImageMerge['resolutions'],
          cropResolution: pendingMerge.cropResolution
            ? {
                choice: pendingMerge.cropResolution.choice,
                value: { ...pendingMerge.cropResolution.value },
              }
            : null,
          resizeResolution: pendingMerge.resizeResolution
            ? {
                choice: pendingMerge.resizeResolution.choice,
                value: { ...pendingMerge.resizeResolution.value },
              }
            : null,
          levelsResolution: pendingMerge.levelsResolution
            ? {
                choice: pendingMerge.levelsResolution.choice,
                value: { ...pendingMerge.levelsResolution.value },
              }
            : null,
          channelGainsResolution: pendingMerge.channelGainsResolution
            ? {
                choice: pendingMerge.channelGainsResolution.choice,
                value: { ...pendingMerge.channelGainsResolution.value },
              }
            : null,
        },
      }
    : {}),
});

export const parseProjectFile = async (text: string): Promise<ParsedImageProjectFile> => {
  if (utf8Bytes(text) > MAX_PROJECT_BYTES) {
    throw new Error('The ImageVC project exceeds the supported 64 MiB project-file limit.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error('The ImageVC project is not valid JSON.', { cause: error });
  }

  if (!isRecord(parsed) || parsed.format !== 'imagevc-project' || parsed.version !== 1) {
    throw new Error('This is not a supported ImageVC project file.');
  }
  if (parsed.sourceHash === undefined) {
    throw new Error(
      'This legacy ImageVC project has no sourceHash and requires migration before it can be opened.',
    );
  }
  const sourceHash = assertSourceHash(parsed.sourceHash);
  const normalizedRepository = normalizeLegacyRepository(parsed.repository);
  if (
    typeof parsed.sourceName !== 'string' ||
    parsed.sourceName.trim().length === 0 ||
    typeof parsed.sourceDataUrl !== 'string' ||
    !isImageRepositoryState(normalizedRepository)
  ) {
    throw new Error('The ImageVC project is incomplete, unsafe, or malformed.');
  }

  const repository = normalizedRepository;
  const normalizedWorkingEdits = normalizeStoredEdits(parsed.workingEdits);
  if (!isEditSettings(normalizedWorkingEdits)) {
    throw new Error('The project working edit settings are missing or out of range.');
  }
  const workingEdits = normalizedWorkingEdits;
  if (parsed.mergeSourceBranch !== undefined) {
    throw new Error('This project uses an unsupported legacy pending-merge representation.');
  }

  let pendingMerge: PendingImageMerge | undefined;
  if (parsed.pendingMerge !== undefined) {
    const normalizedPendingMerge = isRecord(parsed.pendingMerge)
      ? {
          ...parsed.pendingMerge,
          cropResolution: parsed.pendingMerge.cropResolution ?? null,
          resizeResolution: parsed.pendingMerge.resizeResolution ?? null,
          levelsResolution: parsed.pendingMerge.levelsResolution ?? null,
          channelGainsResolution: parsed.pendingMerge.channelGainsResolution ?? null,
        }
      : parsed.pendingMerge;
    const restored = restorePendingImageMerge(repository, normalizedPendingMerge);
    if (!editsEqual(restored.workingEdits, workingEdits)) {
      throw new Error('The project working edits do not match its pending merge decisions.');
    }
    pendingMerge = restored.pendingMerge;
  }

  let decodedSource: DecodedSource;
  try {
    decodedSource = decodeSourceDataUrl(parsed.sourceDataUrl);
  } catch (error) {
    throw new Error(
      `The ImageVC project embedded source is incomplete, unsafe, or malformed: ${
        error instanceof Error ? error.message : 'source decoding failed'
      }`,
      { cause: error },
    );
  }
  await verifySourceHash(decodedSource.bytes, sourceHash);

  return {
    format: 'imagevc-project',
    version: 1,
    sourceName: parsed.sourceName,
    sourceDataUrl: parsed.sourceDataUrl,
    sourceHash,
    decodedSource,
    repository,
    workingEdits: { ...workingEdits },
    ...(pendingMerge ? { pendingMerge } : {}),
  };
};

export const projectFilename = (sourceName: string): string => {
  const stem = sourceName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  return `${stem || 'image'}.imagevc.json`;
};

export const pngFilename = (sourceName: string, branch: string): string => {
  const stem = sourceName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const safeBranch = branch.replace(/[^a-zA-Z0-9_-]+/g, '-');
  return `${stem || 'image'}-${safeBranch || 'main'}.png`;
};
