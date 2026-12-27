import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  DEFAULT_EDITS,
  checkoutImageBranch,
  commitImageMerge,
  commitImageRevision,
  computeLegacyRevisionId,
  createImageBranch,
  createImageRepository,
  createPendingImageMerge,
  getCurrentRevision,
  previewImageBranchMerge,
  restorePendingImageMerge,
  type EditSettings,
  type ImageRepositoryState,
  type ImageRevision,
  type LegacyRevisionId,
  type PendingImageMerge,
} from '../../src/packages/engine/src/imageVersioning';
import { createProjectFile, type ImageProjectFile } from '../../src/services/ui/app/project-file';
import type { LegacyProjectMigrationResult } from '../../src/services/ui/app/legacy-project-migration';
import { hashSourceDataUrl, type SourceHash } from '../../src/services/ui/app/source-integrity';

const ROOT_TIME = Date.parse('2026-07-27T12:00:00.000Z');
const MAIN_TIME = Date.parse('2026-07-27T12:01:00.000Z');
const INCOMING_TIME = Date.parse('2026-07-27T12:02:00.000Z');
const MERGE_TIME = Date.parse('2026-07-27T12:03:00.000Z');

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4AWMUMgn7H8x/+iQADOUDkyeKZ+MAAAAASUVORK5CYII=';
const JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRQBAwQEBQQFCQUFCRQNCw0UFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFP/AABEIAAEAAgMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/AOi8Gf8AIn6F/wBeEH/ota/i3Hf73V/xS/Nn8YeKP/Je5/8A9hmJ/wDT0z//2Q==';
const SVG_SOURCE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"><rect width="2" height="1" fill="#123456"/></svg>',
)}`;

export const LEGACY_E2E_SOURCES = {
  png: {
    sourceName: 'legacy-fixture.png',
    sourceDataUrl: `data:image/png;base64,${PNG_BASE64}`,
  },
  jpeg: {
    sourceName: 'legacy-fixture.jpg',
    sourceDataUrl: `data:image/jpeg;base64,${JPEG_BASE64}`,
  },
  svg: {
    sourceName: 'legacy-demo.svg',
    sourceDataUrl: SVG_SOURCE,
  },
} as const;

export type LegacyE2eSourceKind = keyof typeof LEGACY_E2E_SOURCES;

export interface LegacyE2eTextFixture {
  inputFilename: string;
  text: string;
}

export interface LegacyE2eProjectFixture extends LegacyE2eTextFixture {
  project: ImageProjectFile;
  sourceHash: SourceHash;
}

const edits = (overrides: Partial<EditSettings> = {}): EditSettings => ({
  ...DEFAULT_EDITS,
  ...overrides,
});

const copyProject = (project: ImageProjectFile): ImageProjectFile => structuredClone(project);

const serializeFixture = (
  inputFilename: string,
  project: ImageProjectFile,
  sourceHash: SourceHash,
): LegacyE2eProjectFixture => ({
  inputFilename,
  project,
  sourceHash,
  text: JSON.stringify(project),
});

const fixtureFromRepository = async (
  repository: ImageRepositoryState,
  options: {
    inputFilename: string;
    sourceName: string;
    sourceDataUrl: string;
    sourceHash?: SourceHash;
    workingEdits?: EditSettings;
    pendingMerge?: PendingImageMerge;
  },
): Promise<LegacyE2eProjectFixture> => {
  const sourceHash = options.sourceHash ?? (await hashSourceDataUrl(options.sourceDataUrl));
  const project = createProjectFile(
    options.sourceName,
    options.sourceDataUrl,
    sourceHash,
    repository,
    options.workingEdits ?? DEFAULT_EDITS,
    options.pendingMerge,
  );
  return serializeFixture(options.inputFilename, project, sourceHash);
};

const createRootState = async (
  kind: LegacyE2eSourceKind,
  sourceName: string = LEGACY_E2E_SOURCES[kind].sourceName,
): Promise<{
  repository: ImageRepositoryState;
  sourceDataUrl: string;
  sourceHash: SourceHash;
}> => {
  const sourceDataUrl = LEGACY_E2E_SOURCES[kind].sourceDataUrl;
  const sourceHash = await hashSourceDataUrl(sourceDataUrl);
  return {
    repository: createImageRepository(sourceName, ROOT_TIME, sourceHash),
    sourceDataUrl,
    sourceHash,
  };
};

const createDivergentState = async (): Promise<{
  repository: ImageRepositoryState;
  sourceDataUrl: string;
  sourceHash: SourceHash;
}> => {
  const rootState = await createRootState('png');
  const rootId = rootState.repository.branches.main;
  if (!rootId) throw new Error('The deterministic legacy root has no main branch head.');

  const main = commitImageRevision(
    rootState.repository,
    edits({ brightness: 120, contrast: 130 }),
    'Advance main',
    MAIN_TIME,
  );
  const incomingBranch = createImageBranch(main, 'incoming', rootId);
  const incoming = commitImageRevision(
    incomingBranch,
    edits({ brightness: 80, contrast: 70 }),
    'Advance incoming',
    INCOMING_TIME,
  );
  return {
    repository: checkoutImageBranch(incoming, 'main'),
    sourceDataUrl: rootState.sourceDataUrl,
    sourceHash: rootState.sourceHash,
  };
};

const replaceRevision = (
  repository: ImageRepositoryState,
  originalId: string,
  replacement: ImageRevision,
): void => {
  delete repository.revisions[originalId];
  repository.revisions[replacement.id] = replacement;
  for (const [branch, head] of Object.entries(repository.branches)) {
    if (head === originalId) repository.branches[branch] = replacement.id;
  }
  for (const revision of Object.values(repository.revisions)) {
    if (revision.parentId === originalId) revision.parentId = replacement.id;
    if (revision.mergeParentId === originalId) revision.mergeParentId = replacement.id;
  }
};

export const legacyRootFixture = async (
  kind: LegacyE2eSourceKind,
): Promise<LegacyE2eProjectFixture> => {
  const source = LEGACY_E2E_SOURCES[kind];
  const state = await createRootState(kind);
  return fixtureFromRepository(state.repository, {
    inputFilename: `root-${kind}.imagevc.json`,
    sourceName: source.sourceName,
    sourceDataUrl: state.sourceDataUrl,
    sourceHash: state.sourceHash,
  });
};

export const legacyOrdinaryFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const state = await createRootState('png');
  const repository = commitImageRevision(
    state.repository,
    edits({ hue: 15 }),
    'Hue shift',
    MAIN_TIME,
  );
  return fixtureFromRepository(repository, {
    inputFilename: 'ordinary-history.imagevc.json',
    sourceName: LEGACY_E2E_SOURCES.png.sourceName,
    sourceDataUrl: state.sourceDataUrl,
    sourceHash: state.sourceHash,
    workingEdits: edits({ hue: 15 }),
  });
};

export const legacyDivergentFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const state = await createDivergentState();
  return fixtureFromRepository(state.repository, {
    inputFilename: 'divergent-history.imagevc.json',
    sourceName: LEGACY_E2E_SOURCES.png.sourceName,
    sourceDataUrl: state.sourceDataUrl,
    sourceHash: state.sourceHash,
    workingEdits: edits({ brightness: 120, contrast: 130 }),
  });
};

export const legacyDivergentDirtyFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const state = await createDivergentState();
  return fixtureFromRepository(state.repository, {
    inputFilename: 'dirty-divergent-history.imagevc.json',
    sourceName: LEGACY_E2E_SOURCES.png.sourceName,
    sourceDataUrl: state.sourceDataUrl,
    sourceHash: state.sourceHash,
    workingEdits: edits({ brightness: 121, contrast: 130 }),
  });
};

export const legacyPendingMergeFixture = async (
  complete: boolean,
): Promise<LegacyE2eProjectFixture> => {
  const state = await createDivergentState();
  const preview = previewImageBranchMerge(state.repository, 'incoming');
  const pendingMerge = createPendingImageMerge(
    preview,
    complete
      ? {
          brightness: { choice: 'incoming', value: 80 },
          contrast: { choice: 'custom', value: 105 },
        }
      : {
          brightness: { choice: 'current', value: 120 },
        },
  );
  const restored = restorePendingImageMerge(state.repository, pendingMerge);
  return fixtureFromRepository(state.repository, {
    inputFilename: `${complete ? 'complete' : 'partial'}-pending-merge.imagevc.json`,
    sourceName: LEGACY_E2E_SOURCES.png.sourceName,
    sourceDataUrl: state.sourceDataUrl,
    sourceHash: state.sourceHash,
    workingEdits: restored.workingEdits,
    pendingMerge,
  });
};

export const legacyOrderedMergeFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const pending = await legacyPendingMergeFixture(true);
  if (!pending.project.pendingMerge) {
    throw new Error('The deterministic complete pending merge is missing.');
  }
  const repository = commitImageMerge(
    pending.project.repository,
    'incoming',
    pending.project.workingEdits,
    'Merge incoming into main',
    pending.project.pendingMerge,
    MERGE_TIME,
  );
  return fixtureFromRepository(repository, {
    inputFilename: 'ordered-merge-history.imagevc.json',
    sourceName: pending.project.sourceName,
    sourceDataUrl: pending.project.sourceDataUrl,
    sourceHash: pending.sourceHash,
    workingEdits: pending.project.workingEdits,
  });
};

export const legacyMetadataNormalizationFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const sourceName = '  Cafe\u0301.PNG  ';
  const state = await createRootState('png', sourceName);
  const committed = commitImageRevision(
    state.repository,
    edits({ saturation: 85 }),
    'Temporary canonical metadata',
    MAIN_TIME,
  );
  const original = getCurrentRevision(committed);
  const rawMessage = 'Cafe\u0301 adjustment';
  const rawTimestamp = '2026-07-27T07:01:00.000-05:00';
  const replacementId = computeLegacyRevisionId({
    parentId: original.parentId as LegacyRevisionId,
    mergeParentId: null,
    branch: original.branch,
    message: rawMessage,
    edits: original.edits,
    createdAt: rawTimestamp,
    identitySalt: '',
  });
  replaceRevision(committed, original.id, {
    ...original,
    id: replacementId,
    message: rawMessage,
    createdAt: rawTimestamp,
    edits: { ...original.edits },
  });
  return fixtureFromRepository(committed, {
    inputFilename: 'metadata-normalization.imagevc.json',
    sourceName,
    sourceDataUrl: state.sourceDataUrl,
    sourceHash: state.sourceHash,
    workingEdits: edits({ saturation: 85 }),
  });
};

export const legacyTamperedRevisionIdFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const fixture = await legacyOrdinaryFixture();
  const project = copyProject(fixture.project);
  const current = getCurrentRevision(project.repository);
  replaceRevision(project.repository, current.id, {
    ...current,
    id: 'rev-aaaaaaaaaaaaaaaa',
    edits: { ...current.edits },
  });
  return serializeFixture('tampered-revision-id.imagevc.json', project, fixture.sourceHash);
};

export const legacyMultipleRootsFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const fixture = await legacyRootFixture('png');
  const project = copyProject(fixture.project);
  const secondId = computeLegacyRevisionId({
    parentId: null,
    mergeParentId: null,
    branch: 'unrelated',
    message: 'Import unrelated.png',
    edits: DEFAULT_EDITS,
    createdAt: '2026-07-27T13:00:00.000Z',
    identitySalt: fixture.sourceHash,
  });
  project.repository.revisions[secondId] = {
    id: secondId,
    parentId: null,
    branch: 'unrelated',
    message: 'Import unrelated.png',
    edits: { ...DEFAULT_EDITS },
    createdAt: '2026-07-27T13:00:00.000Z',
  };
  project.repository.branches.unrelated = secondId;
  return serializeFixture('multiple-roots.imagevc.json', project, fixture.sourceHash);
};

export const legacyStalePendingMergeFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const fixture = await legacyPendingMergeFixture(false);
  const project = copyProject(fixture.project);
  if (!project.pendingMerge) {
    throw new Error('The deterministic partial pending merge is missing.');
  }
  project.pendingMerge.expectedIncomingRevisionId = project.pendingMerge.expectedCurrentRevisionId;
  return serializeFixture('stale-pending-merge.imagevc.json', project, fixture.sourceHash);
};

export const legacyEventCollapseFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const fixture = await legacyRootFixture('png');
  const project = copyProject(fixture.project);
  const root = getCurrentRevision(project.repository);
  const siblingEdits = edits({ hue: 25 });
  const siblingInput = {
    parentId: root.id as LegacyRevisionId,
    mergeParentId: null,
    message: 'Same branch-independent event',
    edits: siblingEdits,
    createdAt: '2026-07-27T12:01:00.000Z',
    identitySalt: '',
  } as const;
  const mainId = computeLegacyRevisionId({
    ...siblingInput,
    branch: 'main',
  });
  const alternateId = computeLegacyRevisionId({
    ...siblingInput,
    branch: 'alternate',
  });
  project.repository.revisions[mainId] = {
    id: mainId,
    parentId: root.id,
    branch: 'main',
    message: siblingInput.message,
    createdAt: siblingInput.createdAt,
    edits: { ...siblingEdits },
  };
  project.repository.revisions[alternateId] = {
    id: alternateId,
    parentId: root.id,
    branch: 'alternate',
    message: siblingInput.message,
    createdAt: siblingInput.createdAt,
    edits: { ...siblingEdits },
  };
  project.repository.branches = {
    main: mainId,
    alternate: alternateId,
  };
  project.repository.currentBranch = 'main';
  project.workingEdits = { ...siblingEdits };
  return serializeFixture('event-collapse.imagevc.json', project, fixture.sourceHash);
};

export const legacyHashlessFixture = async (): Promise<LegacyE2eTextFixture> => {
  const fixture = await legacyRootFixture('png');
  const project = structuredClone(fixture.project) as unknown as Record<string, unknown>;
  delete project.sourceHash;
  return {
    inputFilename: 'hashless-v1.imagevc.json',
    text: JSON.stringify(project),
  };
};

export const legacySourceHashMismatchFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const fixture = await legacyRootFixture('png');
  const project = copyProject(fixture.project);
  project.sourceHash = `sha256:${'0'.repeat(64)}` as SourceHash;
  return serializeFixture('source-hash-mismatch.imagevc.json', project, project.sourceHash);
};

export const legacyMalformedSourceFixture = async (): Promise<LegacyE2eProjectFixture> => {
  const fixture = await legacyRootFixture('png');
  const project = copyProject(fixture.project);
  project.sourceDataUrl = 'data:image/png;base64,!!!!';
  return serializeFixture('malformed-source.imagevc.json', project, fixture.sourceHash);
};

export const legacyInvalidJsonFixture = (): LegacyE2eTextFixture => ({
  inputFilename: 'invalid-json.imagevc.json',
  text: '{',
});

export const legacyVersionTwoFixture = (): LegacyE2eTextFixture => ({
  inputFilename: 'already-v2.imagevc.v2.json',
  text: JSON.stringify({
    format: 'imagevc-project',
    version: 2,
  }),
});

const repositoryRoot = process.cwd();
const tsxCli = join(
  repositoryRoot,
  'src',
  'packages',
  'cli',
  'node_modules',
  'tsx',
  'dist',
  'cli.mjs',
);
const uiTsconfig = join(repositoryRoot, 'src', 'services', 'ui', 'tsconfig.json');
const migrationModuleUrl = pathToFileURL(
  join(repositoryRoot, 'src', 'services', 'ui', 'app', 'legacy-project-migration.ts'),
).href;
const EXPECTED_MIGRATION_SCRIPT = `
const chunks = [];
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', async () => {
  try {
    const imported = await import(process.env.IMAGEVC_MIGRATION_MODULE_URL);
    const migration = imported.migrateLegacyProjectV1 ?? imported.default?.migrateLegacyProjectV1;
    if (typeof migration !== 'function') {
      throw new Error('The source migration API was not exported.');
    }
    const result = await migration(chunks.join(''), {
      validateDimensions: async () => ({
        originalWidth: 1,
        originalHeight: 1,
        workingWidth: 1,
        workingHeight: 1,
      }),
    });
    process.stdout.write(JSON.stringify(result), () => process.exit(0));
  } catch (error) {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  }
});
`;

export const migrateLegacyFixtureForExpectation = (
  fixture: LegacyE2eTextFixture | string,
): Promise<LegacyProjectMigrationResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tsxCli, '-e', EXPECTED_MIGRATION_SCRIPT], {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        TSX_TSCONFIG_PATH: uiTsconfig,
        IMAGEVC_MIGRATION_MODULE_URL: migrationModuleUrl,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (exitCode) => {
      if (exitCode !== 0) {
        reject(
          new Error(
            `Source migration expectation process failed with exit code ${String(
              exitCode,
            )}: ${stderr.trim() || 'no error output'}`,
          ),
        );
        return;
      }
      try {
        resolve(JSON.parse(stdout) as LegacyProjectMigrationResult);
      } catch (error) {
        reject(
          new Error('Source migration expectation process returned malformed JSON.', {
            cause: error,
          }),
        );
      }
    });
    child.stdin.end(typeof fixture === 'string' ? fixture : fixture.text);
  });
