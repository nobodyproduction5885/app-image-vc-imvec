import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  commitVerifiedImageRevision,
  createVerifiedImageRepository,
  getVerifiedCurrentRevision,
  getVerifiedCurrentSnapshot,
  type CropEditDifference,
  type ResizeEditDifference,
  type VerifiedImageMergePreview,
  type VerifiedPendingImageMerge,
} from './verified-editor-model';
import {
  canonicalCommitMessage,
  canonicalSourceName,
  captureEditorState,
  createParsedProjectReplacement,
  createVerifiedProjectExportInput,
  editedPngFilename,
  hasDeliberateCommitMessage,
  historyOperationLocksWorkingEdits,
  isCapturedEditorStateCurrent,
  isMetadataOnlyCommitEligible,
  isVerifiedWorkingTreeDirty,
  revisionIdPresentation,
  shortRevisionId,
  shortSnapshotId,
  snapshotIdPresentation,
} from './verified-editor-state';
import { summarizeMergePreparation } from './merge-preparation-summary';
import {
  VERIFIED_PROJECT_FORMAT,
  VERIFIED_PROJECT_VERSION,
  parseVerifiedProjectFile,
  type ParsedVerifiedImageProjectFile,
} from './verified-project-file';
import { hashSourceBytes, type SourceHash } from './source-integrity';

const SOURCE_BYTES = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>',
);
const SOURCE_DATA_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  new TextDecoder().decode(SOURCE_BYTES),
)}`;
const NOW = Date.parse('2026-07-26T12:00:00.000Z');
const REVISION_ID =
  `imagevc-revision-v1-sha256:${'a'.repeat(64)}` as VerifiedImageMergePreview['baseRevisionId'];
const DISABLED_CROP = {
  cropEnabled: 0 as const,
  cropX: 0,
  cropY: 0,
  cropWidth: 0,
  cropHeight: 0,
};
const CURRENT_CROP = {
  cropEnabled: 1 as const,
  cropX: 0,
  cropY: 0,
  cropWidth: 2,
  cropHeight: 2,
};
const INCOMING_CROP = {
  cropEnabled: 1 as const,
  cropX: 1,
  cropY: 1,
  cropWidth: 2,
  cropHeight: 2,
};
const CROP_DIFFERENCE: CropEditDifference = {
  base: DISABLED_CROP,
  current: CURRENT_CROP,
  incoming: DISABLED_CROP,
};
const CROP_CONFLICT: CropEditDifference = {
  base: DISABLED_CROP,
  current: CURRENT_CROP,
  incoming: INCOMING_CROP,
};
const RESIZE_DIFFERENCE: ResizeEditDifference = {
  base: { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 },
  current: { resizeEnabled: 1, resizeWidth: 320, resizeHeight: 200 },
  incoming: { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 },
};
const RESIZE_CONFLICT: ResizeEditDifference = {
  base: { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 },
  current: { resizeEnabled: 1, resizeWidth: 320, resizeHeight: 200 },
  incoming: { resizeEnabled: 1, resizeWidth: 640, resizeHeight: 400 },
};

const mergePreviewFixture = (
  overrides: Partial<VerifiedImageMergePreview> = {},
): VerifiedImageMergePreview => ({
  currentBranch: 'main',
  incomingBranch: 'topic',
  baseRevisionId: REVISION_ID,
  currentRevisionId: REVISION_ID,
  incomingRevisionId: REVISION_ID,
  differences: [],
  cropDifference: null,
  resizeDifference: null,
  levelsDifference: null,
  channelGainsDifference: null,
  mergedEdits: { ...DEFAULT_EDITS },
  conflicts: [],
  cropConflict: null,
  resizeConflict: null,
  levelsConflict: null,
  channelGainsConflict: null,
  ...overrides,
});

const repositoryFixture = async () => {
  const sourceHash = await hashSourceBytes(SOURCE_BYTES);
  const repository = await createVerifiedImageRepository({
    sourceHash,
    sourceName: 'fixture.svg',
    now: NOW,
  });
  return { repository, sourceHash };
};

describe('verified editor state helpers', () => {
  it.each(['commit', 'merge', 'project-export', 'bundle-export', 'patch-export'] as const)(
    'keeps working edits available during stale-safe %s work',
    (operation) => {
      expect(historyOperationLocksWorkingEdits(operation)).toBe(false);
    },
  );

  it.each(['new-source', 'project-import', 'bundle-import', 'patch-import'] as const)(
    'locks working edits during replacement-oriented %s work',
    (operation) => {
      expect(historyOperationLocksWorkingEdits(operation)).toBe(true);
    },
  );

  it('does not lock working edits while history operations are idle', () => {
    expect(historyOperationLocksWorkingEdits(null)).toBe(false);
  });

  describe('merge preparation summaries', () => {
    const scalarDifference = {
      key: 'brightness' as const,
      base: 100,
      current: 110,
      incoming: 100,
    };

    it('counts no changes as zero edit groups', () => {
      expect(summarizeMergePreparation(mergePreviewFixture())).toEqual({
        conflictCount: 0,
        changeGroupCount: 0,
        notice: 'Merge preview ready. 0 edit groups changed.',
      });
    });

    it('counts one scalar non-conflicting change as one edit group', () => {
      expect(
        summarizeMergePreparation(mergePreviewFixture({ differences: [scalarDifference] })),
      ).toEqual({
        conflictCount: 0,
        changeGroupCount: 1,
        notice: 'Merge preview ready. 1 edit group changed.',
      });
    });

    it('counts one crop-only non-conflicting change as one edit group', () => {
      expect(
        summarizeMergePreparation(mergePreviewFixture({ cropDifference: CROP_DIFFERENCE })),
      ).toEqual({
        conflictCount: 0,
        changeGroupCount: 1,
        notice: 'Merge preview ready. 1 edit group changed.',
      });
    });

    it('counts one resize-only non-conflicting change as one edit group', () => {
      expect(
        summarizeMergePreparation(mergePreviewFixture({ resizeDifference: RESIZE_DIFFERENCE })),
      ).toEqual({
        conflictCount: 0,
        changeGroupCount: 1,
        notice: 'Merge preview ready. 1 edit group changed.',
      });
    });

    it('counts one scalar conflict with singular wording', () => {
      expect(
        summarizeMergePreparation(
          mergePreviewFixture({
            differences: [scalarDifference],
            conflicts: [scalarDifference],
          }),
        ),
      ).toEqual({
        conflictCount: 1,
        changeGroupCount: 1,
        notice: 'Merge prepared with 1 unresolved conflict.',
      });
    });

    it('counts one crop-only conflict with singular wording', () => {
      expect(
        summarizeMergePreparation(
          mergePreviewFixture({
            cropDifference: CROP_CONFLICT,
            cropConflict: CROP_CONFLICT,
          }),
        ),
      ).toEqual({
        conflictCount: 1,
        changeGroupCount: 1,
        notice: 'Merge prepared with 1 unresolved conflict.',
      });
    });

    it('counts scalar and crop conflicts with plural wording', () => {
      expect(
        summarizeMergePreparation(
          mergePreviewFixture({
            differences: [scalarDifference],
            cropDifference: CROP_CONFLICT,
            conflicts: [scalarDifference],
            cropConflict: CROP_CONFLICT,
          }),
        ),
      ).toEqual({
        conflictCount: 2,
        changeGroupCount: 2,
        notice: 'Merge prepared with 2 unresolved conflicts.',
      });
    });

    it('counts crop and resize conflicts as independent atomic groups', () => {
      expect(
        summarizeMergePreparation(
          mergePreviewFixture({
            cropDifference: CROP_CONFLICT,
            cropConflict: CROP_CONFLICT,
            resizeDifference: RESIZE_CONFLICT,
            resizeConflict: RESIZE_CONFLICT,
          }),
        ),
      ).toEqual({
        conflictCount: 2,
        changeGroupCount: 2,
        notice: 'Merge prepared with 2 unresolved conflicts.',
      });
    });

    it('uses plural edit-group wording for scalar and crop changes', () => {
      expect(
        summarizeMergePreparation(
          mergePreviewFixture({
            differences: [scalarDifference],
            cropDifference: CROP_DIFFERENCE,
          }),
        ),
      ).toEqual({
        conflictCount: 0,
        changeGroupCount: 2,
        notice: 'Merge preview ready. 2 edit groups changed.',
      });
    });

    it('does not mutate the merge preview', () => {
      const preview = mergePreviewFixture({
        differences: [scalarDifference],
        cropDifference: CROP_CONFLICT,
        conflicts: [scalarDifference],
        cropConflict: CROP_CONFLICT,
      });
      const before = structuredClone(preview);

      summarizeMergePreparation(preview);

      expect(preview).toEqual(before);
    });
  });

  it('canonicalizes source names and rejects empty values', () => {
    expect(canonicalSourceName('  cafe\u0301.png  ')).toBe('café.png');
    expect(() => canonicalSourceName(' \t ')).toThrow(/must not be empty/);
  });

  it('canonicalizes deliberate and fallback commit messages', () => {
    expect(canonicalCommitMessage('  cafe\u0301 update  ', 'Update image')).toBe('café update');
    expect(canonicalCommitMessage(' \t ', 'Update image')).toBe('Update image');
    expect(hasDeliberateCommitMessage('  note  ')).toBe(true);
    expect(hasDeliberateCommitMessage(' \t ')).toBe(false);
  });

  it('builds a safe PNG filename without importing the version-1 project codec', () => {
    expect(editedPngFilename('café photo.png', 'feature/one')).toBe('caf-photo-feature-one.png');
    expect(editedPngFilename('.png', '')).toBe('image-main.png');
  });

  it('formats stable abbreviated IDs while retaining full accessibility metadata', async () => {
    const { repository } = await repositoryFixture();
    const revision = getVerifiedCurrentRevision(repository);
    const snapshot = getVerifiedCurrentSnapshot(repository);
    const revisionPresentation = revisionIdPresentation(revision.id);
    const snapshotPresentation = snapshotIdPresentation(snapshot.id);

    expect(shortRevisionId(revision.id)).toMatch(/^rev:[0-9a-f]{8}…[0-9a-f]{8}$/);
    expect(shortSnapshotId(snapshot.id)).toMatch(/^snap:[0-9a-f]{8}…[0-9a-f]{8}$/);
    expect(revisionPresentation).toEqual({
      visible: shortRevisionId(revision.id),
      title: revision.id,
      ariaLabel: `Revision ${revision.id}`,
    });
    expect(snapshotPresentation).toEqual({
      visible: shortSnapshotId(snapshot.id),
      title: snapshot.id,
      ariaLabel: `Snapshot ${snapshot.id}`,
    });
  });

  it('derives dirty and metadata-only eligibility from the current snapshot', async () => {
    const { repository } = await repositoryFixture();
    expect(isVerifiedWorkingTreeDirty(repository, DEFAULT_EDITS)).toBe(false);
    expect(isMetadataOnlyCommitEligible(repository, DEFAULT_EDITS, 'Document import')).toBe(true);
    expect(isMetadataOnlyCommitEligible(repository, DEFAULT_EDITS, '  ')).toBe(false);
    expect(isVerifiedWorkingTreeDirty(repository, { ...DEFAULT_EDITS, brightness: 101 })).toBe(
      true,
    );
  });

  it('creates a metadata-only revision that reuses the snapshot identity', async () => {
    const { repository } = await repositoryFixture();
    const beforeRevision = getVerifiedCurrentRevision(repository);
    const beforeSnapshot = getVerifiedCurrentSnapshot(repository);
    const next = await commitVerifiedImageRevision(
      repository,
      beforeSnapshot.edits,
      'Document import',
      NOW + 1,
    );
    const afterRevision = getVerifiedCurrentRevision(next);

    expect(afterRevision.id).not.toBe(beforeRevision.id);
    expect(afterRevision.snapshotId).toBe(beforeSnapshot.id);
  });

  it('detects stale project, source, head, and working-edit captures', async () => {
    const { repository, sourceHash } = await repositoryFixture();
    const revision = getVerifiedCurrentRevision(repository);
    const pendingMerge: VerifiedPendingImageMerge = {
      currentBranch: 'main',
      incomingBranch: 'feature',
      expectedCurrentRevisionId: revision.id,
      expectedIncomingRevisionId: revision.id,
      expectedBaseRevisionId: revision.id,
      resolutions: {
        brightness: { choice: 'custom', value: 110 },
      },
      cropResolution: null,
      resizeResolution: null,
      levelsResolution: {
        choice: 'custom',
        value: {
          levelsEnabled: 1,
          inputBlack: 10,
          inputWhite: 245,
          outputBlack: 0,
          outputWhite: 255,
        },
      },
      channelGainsResolution: null,
    };
    const captured = captureEditorState(
      1,
      'fixture.svg',
      SOURCE_DATA_URL,
      sourceHash,
      repository,
      DEFAULT_EDITS,
      pendingMerge,
    );
    expect(isCapturedEditorStateCurrent(captured, structuredClone(captured))).toBe(true);
    expect(isCapturedEditorStateCurrent(captured, { ...captured, projectGeneration: 2 })).toBe(
      false,
    );
    expect(
      isCapturedEditorStateCurrent(captured, {
        ...captured,
        sourceName: 'replacement.svg',
      }),
    ).toBe(false);
    expect(
      isCapturedEditorStateCurrent(captured, {
        ...captured,
        pendingMerge: {
          ...pendingMerge,
          levelsResolution: {
            choice: 'custom',
            value: { ...pendingMerge.levelsResolution!.value, inputBlack: 11 },
          },
        },
      }),
    ).toBe(false);
    expect(
      isCapturedEditorStateCurrent(captured, {
        ...captured,
        sourceDataUrl: `${SOURCE_DATA_URL}#replacement`,
      }),
    ).toBe(false);
    expect(
      isCapturedEditorStateCurrent(captured, {
        ...captured,
        sourceHash: `sha256:${'0'.repeat(64)}` as SourceHash,
      }),
    ).toBe(false);
    expect(
      isCapturedEditorStateCurrent(captured, {
        ...captured,
        workingEdits: { ...DEFAULT_EDITS, contrast: 101 },
      }),
    ).toBe(false);
    expect(
      isCapturedEditorStateCurrent(captured, {
        ...captured,
        headRevisionId: null,
      }),
    ).toBe(false);
    expect(
      isCapturedEditorStateCurrent(captured, {
        ...captured,
        pendingMerge: {
          ...pendingMerge,
          resolutions: {
            brightness: { choice: 'custom', value: 111 },
          },
        },
      }),
    ).toBe(false);
  });

  it('constructs a defensive project-export snapshot', async () => {
    const { repository, sourceHash } = await repositoryFixture();
    const input = createVerifiedProjectExportInput(
      'fixture.svg',
      SOURCE_DATA_URL,
      sourceHash,
      repository,
      DEFAULT_EDITS,
      null,
    );
    const rootSnapshot = Object.values(repository.snapshots)[0]!;
    const exportedSnapshot = Object.values(input.repository.snapshots)[0]!;

    repository.currentBranch = 'mutated';
    rootSnapshot.edits.brightness = 1;
    expect(input.repository.currentBranch).toBe('main');
    expect(exportedSnapshot.edits.brightness).toBe(100);
  });

  it('constructs a prevalidated v2 replacement without recomputation', async () => {
    const { repository, sourceHash } = await repositoryFixture();
    const parsed: ParsedVerifiedImageProjectFile = {
      format: VERIFIED_PROJECT_FORMAT,
      version: VERIFIED_PROJECT_VERSION,
      repositoryVersion: repository.repositoryVersion,
      identityVersion: repository.identityVersion,
      editSchemaVersion: repository.editSchemaVersion,
      rendererSemanticsVersion: repository.rendererSemanticsVersion,
      sourceName: 'fixture.svg',
      sourceDataUrl: SOURCE_DATA_URL,
      sourceHash,
      repository,
      workingEdits: { ...DEFAULT_EDITS, hue: 12 },
      stashes: [],
      decodedSource: {
        bytes: Uint8Array.from(SOURCE_BYTES),
        mimeType: 'image/svg+xml',
      },
      imageInfo: {
        originalWidth: 1,
        originalHeight: 1,
        workingWidth: 1,
        workingHeight: 1,
      },
    };
    const replacement = createParsedProjectReplacement(parsed, 'fixture.imagevc.v7.json');

    expect(replacement.repository).not.toBe(parsed.repository);
    expect(replacement.workingEdits).toEqual(parsed.workingEdits);
    expect(replacement.imageInfo).toEqual(parsed.imageInfo);
    expect(replacement.notice).toContain('Opened fixture.imagevc.v7.json on branch main');
  });

  it('propagates the explicit version-1 migration-required result', async () => {
    await expect(
      parseVerifiedProjectFile(
        JSON.stringify({
          format: VERIFIED_PROJECT_FORMAT,
          version: 1,
        }),
      ),
    ).rejects.toThrow(/version-1.*prototype history.*explicit migration/i);
  });

  it('keeps the live page free of prototype history and project codec APIs', async () => {
    const pageSource = await readFile(new URL('./page.tsx', import.meta.url), 'utf8');
    expect(pageSource).not.toMatch(/from ['"]\.\/editor-model['"]/);
    expect(pageSource).not.toMatch(/from ['"]\.\/project-file['"]/);
    expect(pageSource).not.toMatch(
      /\b(createImageRepository|commitImageRevision|commitImageMerge|parseProjectFile|createProjectFile|ImageRepositoryState|PendingImageMerge)\b/,
    );
    expect(pageSource).toContain('createVerifiedImageRepository');
    expect(pageSource).toContain('parseVerifiedProjectFile');
  });

  it('keeps normal project opening and explicit older-project migration separate', async () => {
    const pageSource = await readFile(new URL('./page.tsx', import.meta.url), 'utf8');
    const importStart = pageSource.indexOf('const importProject = async');
    const importEnd = pageSource.indexOf('const handleProjectInput', importStart);
    const migrationStart = pageSource.indexOf('const migrateOrientationInput = async');
    const migrationEnd = pageSource.indexOf(
      'const handleOrientationMigrationInput',
      migrationStart,
    );

    expect(importStart).toBeGreaterThan(-1);
    expect(importEnd).toBeGreaterThan(importStart);
    expect(migrationStart).toBeGreaterThan(importEnd);
    expect(migrationEnd).toBeGreaterThan(migrationStart);

    const importHandler = pageSource.slice(importStart, importEnd);
    expect(importHandler).toContain('parseVerifiedProjectFile(await file.text())');
    expect(importHandler).not.toContain('migrateLegacyProjectV1');

    const migrationHandler = pageSource.slice(migrationStart, migrationEnd);
    expect(migrationHandler).toContain("new TextDecoder('utf-8', { fatal: true }).decode(bytes)");
    expect(migrationHandler).toContain('migrateLegacyProjectV1(text)');
    expect(migrationHandler).not.toContain('parseVerifiedProjectFile');
    expect(migrationHandler).not.toContain('serializeVerifiedProjectFile');
    expect(migrationHandler).not.toContain('serializeLegacyMigrationReport');
  });

  it('keeps bundle, project, and migration handlers format-specific', async () => {
    const pageSource = await readFile(new URL('./page.tsx', import.meta.url), 'utf8');
    const exportProjectStart = pageSource.indexOf('const exportProject = async');
    const exportBundleStart = pageSource.indexOf('const exportBundle = async');
    const exportBundleEnd = pageSource.indexOf('const importProject = async', exportBundleStart);
    const importProjectStart = exportBundleEnd;
    const importProjectEnd = pageSource.indexOf('const handleProjectInput', importProjectStart);
    const importBundleStart = pageSource.indexOf('const importBundle = async', importProjectEnd);
    const importBundleEnd = pageSource.indexOf('const handleBundleInput', importBundleStart);
    const migrationStart = pageSource.indexOf(
      'const migrateOrientationInput = async',
      importBundleEnd,
    );

    expect(exportProjectStart).toBeGreaterThan(-1);
    expect(exportBundleStart).toBeGreaterThan(exportProjectStart);
    expect(exportBundleEnd).toBeGreaterThan(exportBundleStart);
    expect(importProjectStart).toBeGreaterThan(exportBundleStart);
    expect(importProjectEnd).toBeGreaterThan(importProjectStart);
    expect(importBundleStart).toBeGreaterThan(importProjectEnd);
    expect(importBundleEnd).toBeGreaterThan(importBundleStart);
    expect(migrationStart).toBeGreaterThan(importBundleEnd);

    const exportProjectHandler = pageSource.slice(exportProjectStart, exportBundleStart);
    expect(exportProjectHandler).toContain('createVerifiedProjectFile(input)');
    expect(exportProjectHandler).toContain('serializeVerifiedProjectFile(project)');
    expect(exportProjectHandler).not.toContain('createImageVcBundleBytes');
    expect(exportProjectHandler).not.toContain('serializeImageVcBundle');

    const exportBundleHandler = pageSource.slice(exportBundleStart, exportBundleEnd);
    expect(exportBundleHandler).toContain('createImageVcBundleBytes(input)');
    expect(exportBundleHandler).not.toContain('serializeImageVcBundle');
    expect(exportBundleHandler).not.toContain('serializeVerifiedProjectFile');

    const importProjectHandler = pageSource.slice(importProjectStart, importProjectEnd);
    expect(importProjectHandler).toContain('parseVerifiedProjectFile(await file.text())');
    expect(importProjectHandler).not.toContain('parseImageVcBundleBytes');
    expect(importProjectHandler).not.toContain('migrateLegacyProjectV1');

    const importBundleHandler = pageSource.slice(importBundleStart, importBundleEnd);
    expect(importBundleHandler).toContain('parseImageVcBundleBytes(bytes)');
    expect(importBundleHandler).toContain('invalidateProjectGeneration: advanceProjectGeneration');
    expect(importBundleHandler).not.toContain('parseVerifiedProjectFile');
    expect(importBundleHandler).not.toContain('migrateLegacyProjectV1');

    const migrationHandler = pageSource.slice(migrationStart);
    expect(migrationHandler).toContain("new TextDecoder('utf-8', { fatal: true }).decode(bytes)");
    expect(migrationHandler).toContain('migrateLegacyProjectV1(text)');
    expect(migrationHandler).not.toContain('parseImageVcBundleBytes');
    expect(pageSource).not.toMatch(
      /\b(serializeImageVcBundle|IMAGEVCB|DataView|setUint16|setUint32)\b/,
    );
  });

  it('abbreviates branch-from-history text and locks the message only for commits and merges', async () => {
    const pageSource = await readFile(new URL('./page.tsx', import.meta.url), 'utf8');

    expect(pageSource).toContain('const visibleRevisionId = shortRevisionId(revision.id)');
    expect(pageSource).toContain("window.prompt(`Branch from ${visibleRevisionId}`, 'experiment')");
    expect(pageSource).toContain(
      'setNotice(`Created ${next.currentBranch} from ${visibleRevisionId}.`)',
    );
    expect(pageSource).not.toMatch(/Branch from \$\{revision\.id\}/);
    expect(pageSource).not.toMatch(/Created \$\{next\.currentBranch\} from \$\{revision\.id\}/);
    expect(pageSource).toContain(
      "disabled={historyOperation === 'commit' || historyOperation === 'merge'}",
    );
  });
});
