import {
  parseLegacyRevisionId,
  type LegacyRevisionId,
} from '../../../packages/engine/src/imageVersioning';
import {
  parseRevisionId,
  parseSnapshotId,
  type RevisionId,
  type SnapshotId,
} from '../../../packages/engine/src/revisionIdentity';
import type {
  LegacyMetadataNormalization,
  LegacyProjectMigrationResult,
} from './legacy-project-migration';
import { assertSourceHash, type SourceHash } from './source-integrity';

export interface LegacyMigrationReviewSummary {
  inputFilename: string;
  sourceName: string;
  sourceProjectHash: SourceHash;
  sourceHash: SourceHash;
  targetProjectVersion: number;
  targetEditSchemaVersion: number;
  targetRendererSemanticsVersion: string;
  legacyRevisionCount: number;
  verifiedRevisionCount: number;
  verifiedSnapshotCount: number;
  branchCount: number;
  currentBranch: string;
  pendingMergePresent: boolean;
  pendingResolutionCount: number;
  normalizationCount: number;
  normalizations: LegacyMetadataNormalization[];
  warnings: string[];
  verifiedProjectFilename: string;
  reportFilename: string;
}

export type LegacyMigrationWorkflowState =
  | { status: 'idle'; generation: number }
  | {
      status: 'migrating';
      generation: number;
      inputFilename: string;
    }
  | {
      status: 'ready';
      generation: number;
      inputFilename: string;
      result: LegacyProjectMigrationResult;
      summary: LegacyMigrationReviewSummary;
    }
  | {
      status: 'error';
      generation: number;
      inputFilename: string;
      message: string;
    };

export interface LegacyMigrationIdentifierPresentation {
  short: string;
  full: string;
  title: string;
  ariaLabel: string;
}

const assertGeneration = (generation: number): number => {
  if (!Number.isSafeInteger(generation) || generation < 0) {
    throw new Error('Legacy migration generation must be a non-negative safe integer.');
  }
  return generation;
};

const assertInputFilename = (inputFilename: string): string => {
  if (typeof inputFilename !== 'string' || inputFilename.trim().length === 0) {
    throw new Error('Legacy migration input filename must not be empty.');
  }
  return inputFilename;
};

const presentIdentifier = (
  fullValue: string,
  prefix: string,
  visiblePrefix: string,
  label: string,
  leadingLength = 8,
  trailingLength = 8,
): LegacyMigrationIdentifierPresentation => {
  const value = fullValue.slice(prefix.length);
  return {
    short: `${visiblePrefix}:${value.slice(0, leadingLength)}…${value.slice(-trailingLength)}`,
    full: fullValue,
    title: fullValue,
    ariaLabel: `${label} ${fullValue}`,
  };
};

export const sourceHashPresentation = (value: unknown): LegacyMigrationIdentifierPresentation => {
  const sourceHash = assertSourceHash(value);
  return presentIdentifier(sourceHash, 'sha256:', 'sha256', 'SHA-256');
};

export const legacyRevisionIdPresentation = (
  value: unknown,
): LegacyMigrationIdentifierPresentation => {
  const revisionId = parseLegacyRevisionId(value);
  return presentIdentifier(revisionId, 'rev-', 'legacy', 'Legacy revision', 6, 6);
};

export const verifiedRevisionIdPresentation = (
  value: unknown,
): LegacyMigrationIdentifierPresentation => {
  const revisionId = parseRevisionId(value);
  return presentIdentifier(revisionId, 'imagevc-revision-v1-sha256:', 'rev', 'Verified revision');
};

export const verifiedSnapshotIdPresentation = (
  value: unknown,
): LegacyMigrationIdentifierPresentation => {
  const snapshotId = parseSnapshotId(value);
  return presentIdentifier(snapshotId, 'imagevc-snapshot-v1-sha256:', 'snap', 'Verified snapshot');
};

export const createLegacyMigrationReviewSummary = (
  result: LegacyProjectMigrationResult,
  inputFilename: string,
): LegacyMigrationReviewSummary => {
  const canonicalInputFilename = assertInputFilename(inputFilename);
  const { report, verifiedProject } = result;

  return {
    inputFilename: canonicalInputFilename,
    sourceName: report.sourceName.canonical,
    sourceProjectHash: report.sourceProjectSha256,
    sourceHash: report.sourceHash,
    targetProjectVersion: report.targetProjectVersion,
    targetEditSchemaVersion: report.targetEditSchemaVersion,
    targetRendererSemanticsVersion: report.targetRendererSemanticsVersion,
    legacyRevisionCount: report.revisionMappings.length,
    verifiedRevisionCount: Object.keys(verifiedProject.repository.revisions).length,
    verifiedSnapshotCount: Object.keys(verifiedProject.repository.snapshots).length,
    branchCount: Object.keys(verifiedProject.repository.branches).length,
    currentBranch: verifiedProject.repository.currentBranch,
    pendingMergePresent: report.pendingMerge.present,
    pendingResolutionCount: report.pendingMerge.resolutionKeys.length,
    normalizationCount: report.metadataNormalizations.length,
    normalizations: report.metadataNormalizations.map((normalization) => ({
      ...normalization,
    })),
    warnings: [...report.warnings],
    verifiedProjectFilename: result.verifiedProjectFilename,
    reportFilename: result.reportFilename,
  };
};

export const createInitialLegacyMigrationWorkflowState = (): LegacyMigrationWorkflowState => ({
  status: 'idle',
  generation: 0,
});

export const nextLegacyMigrationGeneration = (currentGeneration: number): number => {
  const current = assertGeneration(currentGeneration);
  if (current === Number.MAX_SAFE_INTEGER) {
    throw new Error('Legacy migration generation cannot be advanced safely.');
  }
  return current + 1;
};

export const isLegacyMigrationGenerationCurrent = (
  currentGeneration: number,
  candidateGeneration: number,
): boolean => assertGeneration(currentGeneration) === assertGeneration(candidateGeneration);

export const beginLegacyMigration = (
  state: LegacyMigrationWorkflowState,
  inputFilename: string,
): LegacyMigrationWorkflowState => ({
  status: 'migrating',
  generation: nextLegacyMigrationGeneration(state.generation),
  inputFilename: assertInputFilename(inputFilename),
});

export const cancelLegacyMigration = (
  state: LegacyMigrationWorkflowState,
): LegacyMigrationWorkflowState => ({
  status: 'idle',
  generation: nextLegacyMigrationGeneration(state.generation),
});

export const completeLegacyMigration = (
  state: LegacyMigrationWorkflowState,
  generation: number,
  result: LegacyProjectMigrationResult,
): LegacyMigrationWorkflowState => {
  if (
    state.status !== 'migrating' ||
    !isLegacyMigrationGenerationCurrent(state.generation, generation)
  ) {
    return state;
  }

  return {
    status: 'ready',
    generation,
    inputFilename: state.inputFilename,
    result,
    summary: createLegacyMigrationReviewSummary(result, state.inputFilename),
  };
};

export const legacyMigrationErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'The legacy project could not be migrated.';

export const failLegacyMigration = (
  state: LegacyMigrationWorkflowState,
  generation: number,
  error: unknown,
): LegacyMigrationWorkflowState => {
  if (
    state.status !== 'migrating' ||
    !isLegacyMigrationGenerationCurrent(state.generation, generation)
  ) {
    return state;
  }

  return {
    status: 'error',
    generation,
    inputFilename: state.inputFilename,
    message: legacyMigrationErrorMessage(error),
  };
};

export type { LegacyRevisionId, RevisionId, SnapshotId };
