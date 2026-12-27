import { describe, expect, it } from 'vitest';

import { parseLegacyRevisionId } from '../../../packages/engine/src/imageVersioning';
import {
  EDIT_SCHEMA_VERSION,
  parseRevisionId,
  parseSnapshotId,
  REVISION_IDENTITY_VERSION,
} from '../../../packages/engine/src/revisionIdentity';
import { IMAGE_EDIT_SEMANTICS_VERSION } from '../../../packages/engine/src/rgbaEdits';
import { VERIFIED_REPOSITORY_VERSION } from '../../../packages/engine/src/verifiedImageVersioning';
import {
  LEGACY_MIGRATION_CONTRACT,
  LEGACY_CROP_DEFAULTING_STATEMENT,
  LEGACY_RESIZE_DEFAULTING_STATEMENT,
  LEGACY_MIGRATION_REPORT_FORMAT,
  LEGACY_MIGRATION_REPORT_VERSION,
  type LegacyProjectMigrationResult,
} from './legacy-project-migration';
import {
  PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
  PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
} from './verified-project-v6-migration';
import {
  beginLegacyMigration,
  cancelLegacyMigration,
  completeLegacyMigration,
  createInitialLegacyMigrationWorkflowState,
  createLegacyMigrationReviewSummary,
  failLegacyMigration,
  isLegacyMigrationGenerationCurrent,
  legacyMigrationErrorMessage,
  legacyRevisionIdPresentation,
  nextLegacyMigrationGeneration,
  sourceHashPresentation,
  verifiedRevisionIdPresentation,
  verifiedSnapshotIdPresentation,
} from './legacy-migration-workflow';
import { assertSourceHash } from './source-integrity';
import { VERIFIED_PROJECT_FORMAT, VERIFIED_PROJECT_VERSION } from './verified-project-file';

const SOURCE_PROJECT_HASH = assertSourceHash(`sha256:${'1'.repeat(64)}`);
const SOURCE_HASH = assertSourceHash(`sha256:${'2'.repeat(64)}`);
const SNAPSHOT_ID = parseSnapshotId(`imagevc-snapshot-v1-sha256:${'3'.repeat(64)}`);
const ROOT_REVISION_ID = parseRevisionId(`imagevc-revision-v1-sha256:${'4'.repeat(64)}`);
const CHILD_REVISION_ID = parseRevisionId(`imagevc-revision-v1-sha256:${'5'.repeat(64)}`);
const LEGACY_ROOT_ID = parseLegacyRevisionId('rev-1111111111111111');
const LEGACY_CHILD_ID = parseLegacyRevisionId('rev-2222222222222222');
const DEFAULT_EDITS = {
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
  rotationQuarterTurns: 0,
  flipHorizontal: 0,
  flipVertical: 0,
  brightness: 100,
  contrast: 100,
  saturation: 100,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  hue: 0,
} as const;

const migrationResultFixture = (): LegacyProjectMigrationResult => ({
  verifiedProject: {
    format: VERIFIED_PROJECT_FORMAT,
    version: VERIFIED_PROJECT_VERSION,
    repositoryVersion: VERIFIED_REPOSITORY_VERSION,
    identityVersion: REVISION_IDENTITY_VERSION,
    editSchemaVersion: EDIT_SCHEMA_VERSION,
    rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceName: 'café.png',
    sourceDataUrl: 'data:image/png;base64,fixture',
    sourceHash: SOURCE_HASH,
    repository: {
      repositoryVersion: VERIFIED_REPOSITORY_VERSION,
      identityVersion: REVISION_IDENTITY_VERSION,
      editSchemaVersion: EDIT_SCHEMA_VERSION,
      rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
      sourceHash: SOURCE_HASH,
      currentBranch: 'main',
      branches: {
        main: CHILD_REVISION_ID,
        feature: ROOT_REVISION_ID,
      },
      snapshots: {
        [SNAPSHOT_ID]: {
          id: SNAPSHOT_ID,
          edits: { ...DEFAULT_EDITS },
        },
      },
      revisions: {
        [ROOT_REVISION_ID]: {
          id: ROOT_REVISION_ID,
          snapshotId: SNAPSHOT_ID,
          parentId: null,
          mergeParentId: null,
          message: 'Import café.png',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        [CHILD_REVISION_ID]: {
          id: CHILD_REVISION_ID,
          snapshotId: SNAPSHOT_ID,
          parentId: ROOT_REVISION_ID,
          mergeParentId: null,
          message: 'Metadata only',
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      },
    },
    workingEdits: { ...DEFAULT_EDITS },
    stashes: [],
    pendingMerge: {
      currentBranch: 'main',
      incomingBranch: 'feature',
      expectedCurrentRevisionId: CHILD_REVISION_ID,
      expectedIncomingRevisionId: ROOT_REVISION_ID,
      expectedBaseRevisionId: ROOT_REVISION_ID,
      resolutions: {
        brightness: {
          choice: 'current',
          value: 100,
        },
      },
      cropResolution: null,
      resizeResolution: null,
      levelsResolution: null,
      channelGainsResolution: null,
    },
  },
  verifiedProjectText: '{"format":"imagevc-project","version":7}',
  verifiedProjectFilename: 'café.imagevc.v7.json',
  report: {
    format: LEGACY_MIGRATION_REPORT_FORMAT,
    version: LEGACY_MIGRATION_REPORT_VERSION,
    migrationContract: LEGACY_MIGRATION_CONTRACT,
    sourceProjectSha256: SOURCE_PROJECT_HASH,
    sourceProjectFormat: VERIFIED_PROJECT_FORMAT,
    sourceProjectVersion: 1,
    targetProjectFormat: VERIFIED_PROJECT_FORMAT,
    targetProjectVersion: VERIFIED_PROJECT_VERSION,
    targetEditSchemaVersion: EDIT_SCHEMA_VERSION,
    targetRendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
    sourceHash: SOURCE_HASH,
    sourceName: {
      original: 'café.png',
      canonical: 'café.png',
    },
    topologicalLegacyRevisionIds: [LEGACY_ROOT_ID, LEGACY_CHILD_ID],
    revisionMappings: [
      {
        legacyRevisionId: LEGACY_ROOT_ID,
        legacyBranch: 'main',
        verifiedSnapshotId: SNAPSHOT_ID,
        verifiedRevisionId: ROOT_REVISION_ID,
      },
      {
        legacyRevisionId: LEGACY_CHILD_ID,
        legacyBranch: 'main',
        verifiedSnapshotId: SNAPSHOT_ID,
        verifiedRevisionId: CHILD_REVISION_ID,
      },
    ],
    metadataNormalizations: [
      {
        field: 'sourceName',
        legacyRevisionId: null,
        original: 'café.png',
        canonical: 'café.png',
      },
      {
        field: 'revisionTimestamp',
        legacyRevisionId: LEGACY_CHILD_ID,
        original: '2026-01-01T19:00:00.000-05:00',
        canonical: '2026-01-02T00:00:00.000Z',
      },
    ],
    cropDefaulting: LEGACY_CROP_DEFAULTING_STATEMENT,
    resizeDefaulting: LEGACY_RESIZE_DEFAULTING_STATEMENT,
    levelsDefaulting: PROJECT_V6_LEVELS_DEFAULTING_STATEMENT,
    channelGainsDefaulting: PROJECT_V6_CHANNEL_GAINS_DEFAULTING_STATEMENT,
    pendingMerge: {
      present: true,
      expectedCurrent: {
        legacyRevisionId: LEGACY_CHILD_ID,
        verifiedRevisionId: CHILD_REVISION_ID,
      },
      expectedIncoming: {
        legacyRevisionId: LEGACY_ROOT_ID,
        verifiedRevisionId: ROOT_REVISION_ID,
      },
      expectedBase: {
        legacyRevisionId: LEGACY_ROOT_ID,
        verifiedRevisionId: ROOT_REVISION_ID,
      },
      resolutionKeys: ['brightness'],
    },
    warnings: ['Review normalized metadata before downloading.'],
  },
  reportText: '{"format":"imagevc-migration-report","version":1}',
  reportFilename: 'café.imagevc.migration-report.json',
  legacyRevisionMap: {
    [LEGACY_ROOT_ID]: ROOT_REVISION_ID,
    [LEGACY_CHILD_ID]: CHILD_REVISION_ID,
  },
  legacySnapshotMap: {
    [LEGACY_ROOT_ID]: SNAPSHOT_ID,
    [LEGACY_CHILD_ID]: SNAPSHOT_ID,
  },
});

describe('legacy migration workflow helpers', () => {
  it('derives a complete review summary from the migration result and report', () => {
    const result = migrationResultFixture();
    const summary = createLegacyMigrationReviewSummary(result, 'legacy-project.json');

    expect(summary).toEqual({
      inputFilename: 'legacy-project.json',
      sourceName: 'café.png',
      sourceProjectHash: SOURCE_PROJECT_HASH,
      sourceHash: SOURCE_HASH,
      legacyRevisionCount: 2,
      verifiedRevisionCount: 2,
      verifiedSnapshotCount: 1,
      branchCount: 2,
      currentBranch: 'main',
      pendingMergePresent: true,
      pendingResolutionCount: 1,
      normalizationCount: 2,
      normalizations: result.report.metadataNormalizations,
      warnings: result.report.warnings,
      targetProjectVersion: 7,
      targetEditSchemaVersion: 5,
      targetRendererSemanticsVersion: 'imagevc-rgba-v5',
      verifiedProjectFilename: 'café.imagevc.v7.json',
      reportFilename: 'café.imagevc.migration-report.json',
    });
  });

  it('copies normalization and warning arrays for review', () => {
    const result = migrationResultFixture();
    const summary = createLegacyMigrationReviewSummary(result, 'legacy-project.json');

    summary.normalizations[0]!.canonical = 'mutated.png';
    summary.normalizations.push({
      field: 'revisionMessage',
      legacyRevisionId: LEGACY_ROOT_ID,
      original: 'old',
      canonical: 'new',
    });
    summary.warnings.push('mutated');

    expect(result.report.metadataNormalizations).toHaveLength(2);
    expect(result.report.metadataNormalizations[0]!.canonical).toBe('café.png');
    expect(result.report.warnings).toEqual(['Review normalized metadata before downloading.']);
  });

  it('reports an absent pending merge with no resolutions', () => {
    const result = migrationResultFixture();
    result.report.pendingMerge = {
      present: false,
      expectedCurrent: null,
      expectedIncoming: null,
      expectedBase: null,
      resolutionKeys: [],
    };
    delete result.verifiedProject.pendingMerge;

    const summary = createLegacyMigrationReviewSummary(result, 'legacy-project.json');
    expect(summary.pendingMergePresent).toBe(false);
    expect(summary.pendingResolutionCount).toBe(0);
  });

  it('invalidates cancelled and superseded generations before accepting a result', () => {
    const initial = createInitialLegacyMigrationWorkflowState();
    const first = beginLegacyMigration(initial, 'first.json');
    const second = beginLegacyMigration(first, 'second.json');

    expect(first).toMatchObject({ status: 'migrating', generation: 1 });
    expect(second).toMatchObject({
      status: 'migrating',
      generation: 2,
      inputFilename: 'second.json',
    });
    expect(completeLegacyMigration(second, 1, migrationResultFixture())).toBe(second);

    const ready = completeLegacyMigration(second, 2, migrationResultFixture());
    expect(ready).toMatchObject({
      status: 'ready',
      generation: 2,
      inputFilename: 'second.json',
    });

    const cancelled = cancelLegacyMigration(second);
    expect(cancelled).toEqual({ status: 'idle', generation: 3 });
    expect(completeLegacyMigration(cancelled, 2, migrationResultFixture())).toBe(cancelled);
  });

  it('records only current failures and gives unknown failures a safe message', () => {
    const migrating = beginLegacyMigration(createInitialLegacyMigrationWorkflowState(), 'bad.json');

    expect(failLegacyMigration(migrating, 0, new Error('stale'))).toBe(migrating);
    expect(failLegacyMigration(migrating, 1, new Error('Invalid legacy graph.'))).toEqual({
      status: 'error',
      generation: 1,
      inputFilename: 'bad.json',
      message: 'Invalid legacy graph.',
    });
    expect(legacyMigrationErrorMessage('not-an-error')).toBe(
      'The legacy project could not be migrated.',
    );
  });

  it('advances and compares only non-negative safe generations', () => {
    expect(nextLegacyMigrationGeneration(0)).toBe(1);
    expect(isLegacyMigrationGenerationCurrent(7, 7)).toBe(true);
    expect(isLegacyMigrationGenerationCurrent(7, 8)).toBe(false);
    expect(() => nextLegacyMigrationGeneration(-1)).toThrow(/non-negative safe integer/);
    expect(() => nextLegacyMigrationGeneration(Number.MAX_SAFE_INTEGER)).toThrow(
      /cannot be advanced safely/,
    );
  });

  it('formats strict hashes and IDs with complete accessible metadata', () => {
    expect(sourceHashPresentation(SOURCE_HASH)).toEqual({
      short: `sha256:${'2'.repeat(8)}…${'2'.repeat(8)}`,
      full: SOURCE_HASH,
      title: SOURCE_HASH,
      ariaLabel: `SHA-256 ${SOURCE_HASH}`,
    });
    expect(legacyRevisionIdPresentation(LEGACY_CHILD_ID)).toEqual({
      short: 'legacy:222222…222222',
      full: LEGACY_CHILD_ID,
      title: LEGACY_CHILD_ID,
      ariaLabel: `Legacy revision ${LEGACY_CHILD_ID}`,
    });
    expect(verifiedRevisionIdPresentation(CHILD_REVISION_ID).short).toBe(
      `rev:${'5'.repeat(8)}…${'5'.repeat(8)}`,
    );
    expect(verifiedRevisionIdPresentation(CHILD_REVISION_ID).full).toBe(CHILD_REVISION_ID);
    expect(verifiedSnapshotIdPresentation(SNAPSHOT_ID).short).toBe(
      `snap:${'3'.repeat(8)}…${'3'.repeat(8)}`,
    );

    expect(() => sourceHashPresentation(`sha256:${'A'.repeat(64)}`)).toThrow(/strict sha256/);
    expect(() => legacyRevisionIdPresentation('rev-invalid')).toThrow(/Legacy revision ID/);
    expect(() => verifiedRevisionIdPresentation('rev-1111111111111111')).toThrow(
      /Expected a revision ID/,
    );
  });

  it('rejects missing filenames before starting or summarizing migration', () => {
    const initial = createInitialLegacyMigrationWorkflowState();
    expect(() => beginLegacyMigration(initial, '  ')).toThrow(/filename must not be empty/);
    expect(() => createLegacyMigrationReviewSummary(migrationResultFixture(), '')).toThrow(
      /filename must not be empty/,
    );
  });
});
