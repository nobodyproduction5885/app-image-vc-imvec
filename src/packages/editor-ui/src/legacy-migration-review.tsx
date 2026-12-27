import type { RefObject } from 'react';

import {
  legacyRevisionIdPresentation,
  sourceHashPresentation,
  type LegacyMigrationIdentifierPresentation,
  type LegacyMigrationWorkflowState,
} from './legacy-migration-workflow';

interface LegacyMigrationReviewProps {
  state: LegacyMigrationWorkflowState;
  errorRef: RefObject<HTMLDivElement>;
  onChooseFile: () => void;
  onDownloadVerifiedProject: () => void;
  onDownloadReport: () => void;
  onCancel: () => void;
}

const NORMALIZATION_LABELS = {
  sourceName: 'Source name',
  revisionMessage: 'Revision message',
  revisionTimestamp: 'Revision timestamp',
} as const;

const AccessibleIdentifier = ({
  presentation,
}: {
  presentation: LegacyMigrationIdentifierPresentation;
}) => (
  <code
    className="legacy-migration__identifier"
    title={presentation.title}
    aria-label={presentation.ariaLabel}
  >
    <span aria-hidden="true">{presentation.short}</span>
    <span className="visually-hidden">{presentation.full}</span>
  </code>
);

export const LegacyMigrationReview = ({
  state,
  errorRef,
  onChooseFile,
  onDownloadVerifiedProject,
  onDownloadReport,
  onCancel,
}: LegacyMigrationReviewProps) => (
  <section
    className="legacy-migration"
    aria-label="Legacy project migration"
    aria-live="polite"
    aria-busy={state.status === 'migrating'}
  >
    {state.status === 'migrating' && (
      <div className="legacy-migration__panel">
        <div>
          <p className="eyebrow">Version-1 conversion</p>
          <h2>Migrating version-1 project…</h2>
          <p>
            Validating <strong>{state.inputFilename}</strong> without changing the open editor.
          </p>
        </div>
        <div className="legacy-migration__actions">
          <button type="button" className="button button--quiet" onClick={onCancel}>
            Cancel migration review
          </button>
        </div>
      </div>
    )}

    {state.status === 'error' && (
      <div
        ref={errorRef}
        className="legacy-migration__panel legacy-migration__panel--error"
        role="alert"
        tabIndex={-1}
      >
        <div>
          <p className="eyebrow">Version-1 conversion</p>
          <h2>Migration could not be completed</h2>
          <p>
            <strong>{state.inputFilename}</strong>
          </p>
          <p>{state.message}</p>
        </div>
        <div className="legacy-migration__actions">
          <button type="button" className="button" onClick={onChooseFile}>
            Choose another version-1 project
          </button>
          <button type="button" className="button button--quiet" onClick={onCancel}>
            Cancel migration review
          </button>
        </div>
      </div>
    )}

    {state.status === 'ready' && (
      <div className="legacy-migration__panel">
        <div className="legacy-migration__heading">
          <div>
            <p className="eyebrow">Version-1 conversion</p>
            <h2>Migration ready</h2>
            <p>
              Review the provenance below. Nothing has been downloaded or applied to the open
              editor.
            </p>
          </div>
          <span className="migration-badge">READY</span>
        </div>

        <dl className="legacy-migration__summary">
          <div>
            <dt>Legacy project</dt>
            <dd>{state.summary.inputFilename}</dd>
          </div>
          <div>
            <dt>Canonical source</dt>
            <dd>{state.summary.sourceName}</dd>
          </div>
          <div>
            <dt>Exact-input project SHA-256</dt>
            <dd>
              <AccessibleIdentifier
                presentation={sourceHashPresentation(state.summary.sourceProjectHash)}
              />
            </dd>
          </div>
          <div>
            <dt>Source image SHA-256</dt>
            <dd>
              <AccessibleIdentifier
                presentation={sourceHashPresentation(state.summary.sourceHash)}
              />
            </dd>
          </div>
          <div>
            <dt>Target contracts</dt>
            <dd>
              Project {state.summary.targetProjectVersion} · edit schema{' '}
              {state.summary.targetEditSchemaVersion} ·{' '}
              {state.summary.targetRendererSemanticsVersion}
            </dd>
          </div>
          <div>
            <dt>Legacy revisions</dt>
            <dd>{state.summary.legacyRevisionCount}</dd>
          </div>
          <div>
            <dt>Verified revisions</dt>
            <dd>{state.summary.verifiedRevisionCount}</dd>
          </div>
          <div>
            <dt>Verified snapshots</dt>
            <dd>{state.summary.verifiedSnapshotCount}</dd>
          </div>
          <div>
            <dt>Branches</dt>
            <dd>{state.summary.branchCount}</dd>
          </div>
          <div>
            <dt>Current branch</dt>
            <dd>{state.summary.currentBranch}</dd>
          </div>
          <div>
            <dt>Pending merge</dt>
            <dd>
              {state.summary.pendingMergePresent
                ? `Present · ${state.summary.pendingResolutionCount} resolution${
                    state.summary.pendingResolutionCount === 1 ? '' : 's'
                  }`
                : 'Absent'}
            </dd>
          </div>
          <div>
            <dt>Metadata normalizations</dt>
            <dd>{state.summary.normalizationCount}</dd>
          </div>
        </dl>

        <section className="legacy-migration__details" aria-labelledby="migration-normalizations">
          <h3 id="migration-normalizations">Normalization details</h3>
          {state.summary.normalizations.length === 0 ? (
            <p>No metadata normalizations</p>
          ) : (
            <ol aria-label="Migration metadata normalizations">
              {state.summary.normalizations.map((normalization, index) => (
                <li
                  key={`${normalization.field}-${normalization.legacyRevisionId ?? 'source'}-${index}`}
                >
                  <div className="legacy-migration__detail-heading">
                    <strong>{NORMALIZATION_LABELS[normalization.field]}</strong>
                    {normalization.legacyRevisionId && (
                      <AccessibleIdentifier
                        presentation={legacyRevisionIdPresentation(normalization.legacyRevisionId)}
                      />
                    )}
                  </div>
                  <dl>
                    <div>
                      <dt>Original</dt>
                      <dd>
                        <code>{normalization.original}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Canonical</dt>
                      <dd>
                        <code>{normalization.canonical}</code>
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="legacy-migration__details" aria-labelledby="migration-warnings">
          <h3 id="migration-warnings">Migration warnings</h3>
          {state.summary.warnings.length === 0 ? (
            <p>No migration warnings</p>
          ) : (
            <ul aria-label="Migration warnings">
              {state.summary.warnings.map((warning, index) => (
                <li key={`${warning}-${index}`}>{warning}</li>
              ))}
            </ul>
          )}
        </section>

        <dl className="legacy-migration__outputs">
          <div>
            <dt>Verified project filename</dt>
            <dd>
              <code>{state.summary.verifiedProjectFilename}</code>
            </dd>
          </div>
          <div>
            <dt>Migration-report filename</dt>
            <dd>
              <code>{state.summary.reportFilename}</code>
            </dd>
          </div>
        </dl>

        <div className="legacy-migration__actions">
          <button
            type="button"
            className="button button--primary"
            onClick={onDownloadVerifiedProject}
          >
            Download verified project
          </button>
          <button type="button" className="button" onClick={onDownloadReport}>
            Download migration report
          </button>
          <button type="button" className="button button--quiet" onClick={onCancel}>
            Cancel migration review
          </button>
        </div>
      </div>
    )}
  </section>
);
