import {
  ProjectPersistenceError,
  parseProjectContentHash,
  validatePersistenceTimestamp,
  validateProjectLocation,
  validateRecoveryIdentifier,
  type ProjectContentHash,
  type ProjectLocation,
  type SaveProjectResult,
  type ValidatedOpenProjectResult,
  type WriteRecoveryResult,
} from './contracts.js';

export type PersistenceOperationKind =
  | 'open'
  | 'save'
  | 'save-as'
  | 'replace-external'
  | 'write-recovery'
  | 'discard-recovery';

export interface ExternalModificationConflict {
  readonly locationToken: string;
  readonly expectedFileHash: ProjectContentHash;
  readonly actualFileHash: ProjectContentHash;
  readonly observedAtEpochMs: number;
}

export interface PersistenceOperationCapture {
  readonly id: number;
  readonly kind: PersistenceOperationKind;
  readonly generation: number;
  readonly observationGeneration: number;
  readonly currentBundleHash: ProjectContentHash | null;
  readonly locationToken: string | null;
  readonly observedFileHash: ProjectContentHash | null;
  readonly expectedFileHash: ProjectContentHash | null;
  readonly recoveryId: string | null;
}

export interface DocumentSessionState {
  readonly version: 1;
  readonly generation: number;
  readonly observationGeneration: number;
  readonly nextOperationId: number;
  readonly currentBundleHash: ProjectContentHash | null;
  readonly bundleHashPending: boolean;
  readonly location: ProjectLocation | null;
  readonly persistedBundleHash: ProjectContentHash | null;
  readonly observedFileHash: ProjectContentHash | null;
  readonly lastObservedAtEpochMs: number | null;
  readonly lastSavedAtEpochMs: number | null;
  readonly recoveryId: string | null;
  readonly externalModification: ExternalModificationConflict | null;
  readonly activeOperation: PersistenceOperationCapture | null;
}

export interface BegunPersistenceOperation {
  readonly state: DocumentSessionState;
  readonly capture: PersistenceOperationCapture;
}

export type PersistenceTransitionResult =
  | { readonly status: 'applied'; readonly state: DocumentSessionState }
  | { readonly status: 'stale'; readonly state: DocumentSessionState };

const nextSafeCounter = (value: number, label: string): number => {
  if (!Number.isSafeInteger(value) || value < 0 || value === Number.MAX_SAFE_INTEGER) {
    throw new ProjectPersistenceError(
      'operation-precondition',
      `${label} exhausted its safe-integer range. Restart the document session before continuing.`,
    );
  }
  return value + 1;
};

const nextGeneration = (state: DocumentSessionState): number =>
  nextSafeCounter(state.generation, 'Document-session generation');

const requireCurrentBundleHash = (state: DocumentSessionState): ProjectContentHash => {
  if (state.currentBundleHash === null || state.bundleHashPending) {
    throw new ProjectPersistenceError(
      'operation-precondition',
      'Serialize and hash the current editor state before this operation.',
    );
  }
  return state.currentBundleHash;
};

const requireOwnedLocation = (state: DocumentSessionState): ProjectLocation => {
  if (state.location === null || state.observedFileHash === null) {
    throw new ProjectPersistenceError(
      'operation-precondition',
      'Save requires a previously opened or successfully saved project location.',
    );
  }
  return state.location;
};

export const createDocumentSessionState = (
  currentBundleHash: ProjectContentHash | null = null,
): DocumentSessionState => ({
  version: 1,
  generation: 0,
  observationGeneration: 0,
  nextOperationId: 1,
  currentBundleHash: currentBundleHash === null ? null : parseProjectContentHash(currentBundleHash),
  bundleHashPending: false,
  location: null,
  persistedBundleHash: null,
  observedFileHash: null,
  lastObservedAtEpochMs: null,
  lastSavedAtEpochMs: null,
  recoveryId: null,
  externalModification: null,
  activeOperation: null,
});

export const documentSessionIsDirty = (state: DocumentSessionState): boolean =>
  state.bundleHashPending ||
  (state.currentBundleHash !== null && state.currentBundleHash !== state.persistedBundleHash);

export const documentSessionNeedsCloseProtection = (state: DocumentSessionState): boolean =>
  documentSessionIsDirty(state) ||
  state.activeOperation !== null ||
  state.recoveryId !== null ||
  state.externalModification !== null;

export const setCurrentBundleHash = (
  state: DocumentSessionState,
  currentBundleHash: ProjectContentHash | null,
): DocumentSessionState => {
  const parsed = currentBundleHash === null ? null : parseProjectContentHash(currentBundleHash);
  const pending = parsed === null;
  if (parsed === state.currentBundleHash && pending === state.bundleHashPending) return state;
  // Editing invalidates a read's authority to replace editor state, not a native write
  // already in flight. Keep its operation lease until its completion or failure arrives.
  return {
    ...state,
    generation: nextGeneration(state),
    currentBundleHash: parsed,
    bundleHashPending: pending,
  };
};

export const beginPersistenceOperation = (
  state: DocumentSessionState,
  kind: PersistenceOperationKind,
): BegunPersistenceOperation => {
  if (state.activeOperation !== null) {
    throw new ProjectPersistenceError(
      'operation-in-progress',
      `Cannot begin ${kind} while ${state.activeOperation.kind} is active.`,
    );
  }
  let currentBundleHash = state.currentBundleHash;
  let locationToken = state.location?.token ?? null;
  let expectedFileHash: ProjectContentHash | null = null;
  let recoveryId = state.recoveryId;
  if (kind === 'save' || kind === 'replace-external') {
    currentBundleHash = requireCurrentBundleHash(state);
    locationToken = requireOwnedLocation(state).token;
    if (kind === 'save' && state.externalModification !== null) {
      throw new ProjectPersistenceError(
        'operation-precondition',
        'The project changed on disk. Use Save As, reopen, or an explicitly confirmed replacement.',
      );
    }
    if (kind === 'replace-external' && state.externalModification === null) {
      throw new ProjectPersistenceError(
        'operation-precondition',
        'An explicit replacement requires a current external-modification conflict.',
      );
    }
    expectedFileHash =
      kind === 'replace-external'
        ? state.externalModification!.actualFileHash
        : state.observedFileHash;
  } else if (kind === 'save-as' || kind === 'write-recovery') {
    currentBundleHash = requireCurrentBundleHash(state);
  } else if (kind === 'discard-recovery') {
    if (state.recoveryId === null) {
      throw new ProjectPersistenceError(
        'operation-precondition',
        'No recovery record is available.',
      );
    }
    recoveryId = validateRecoveryIdentifier(state.recoveryId);
  }
  const capture: PersistenceOperationCapture = Object.freeze({
    id: state.nextOperationId,
    kind,
    generation: state.generation,
    observationGeneration: state.observationGeneration,
    currentBundleHash,
    locationToken,
    observedFileHash: state.observedFileHash,
    expectedFileHash,
    recoveryId,
  });
  return {
    capture,
    state: {
      ...state,
      nextOperationId: nextSafeCounter(state.nextOperationId, 'Persistence operation ID'),
      activeOperation: capture,
    },
  };
};

// Captures are process-local leases, not serializable portable project data. Object
// identity also rejects completions from an older session whose counters restarted.
const ownsOperation = (
  state: DocumentSessionState,
  capture: PersistenceOperationCapture,
): boolean => state.activeOperation === capture;

export const isPersistenceOperationCurrent = (
  state: DocumentSessionState,
  capture: PersistenceOperationCapture,
): boolean =>
  ownsOperation(state, capture) &&
  state.generation === capture.generation &&
  state.currentBundleHash === capture.currentBundleHash &&
  (state.location?.token ?? null) === capture.locationToken &&
  state.observationGeneration === capture.observationGeneration &&
  state.recoveryId === capture.recoveryId;

const stale = (state: DocumentSessionState): PersistenceTransitionResult => ({
  status: 'stale',
  state,
});

export const completeOpenProject = (
  state: DocumentSessionState,
  capture: PersistenceOperationCapture,
  result: ValidatedOpenProjectResult,
): PersistenceTransitionResult => {
  if (!ownsOperation(state, capture)) return stale(state);
  if (capture.kind !== 'open') {
    throw new ProjectPersistenceError('adapter-contract-violation', 'An Open capture is required.');
  }
  if (!isPersistenceOperationCurrent(state, capture)) {
    return stale({ ...state, activeOperation: null });
  }
  const fileHash = parseProjectContentHash(result.fileHash);
  if (fileHash !== parseProjectContentHash(result.validatedBundleHash)) {
    throw new ProjectPersistenceError(
      'adapter-contract-violation',
      'The opened file hash does not match the fully validated bundle hash.',
    );
  }
  const observedAt = validatePersistenceTimestamp(result.observedAtEpochMs);
  return {
    status: 'applied',
    state: {
      ...state,
      generation: nextGeneration(state),
      observationGeneration: nextSafeCounter(state.observationGeneration, 'File observation'),
      currentBundleHash: fileHash,
      bundleHashPending: false,
      location: validateProjectLocation(result.location),
      persistedBundleHash: fileHash,
      observedFileHash: fileHash,
      lastObservedAtEpochMs: observedAt,
      lastSavedAtEpochMs: null,
      // A successful Open is not acknowledgment that old recovery bytes were deleted.
      externalModification: null,
      activeOperation: null,
    },
  };
};

export const completeSaveProject = (
  state: DocumentSessionState,
  capture: PersistenceOperationCapture,
  result: SaveProjectResult,
): PersistenceTransitionResult => {
  if (!ownsOperation(state, capture)) return stale(state);
  if (!['save', 'save-as', 'replace-external'].includes(capture.kind)) {
    throw new ProjectPersistenceError('adapter-contract-violation', 'A Save capture is required.');
  }
  const fileHash = parseProjectContentHash(result.fileHash);
  if (fileHash !== capture.currentBundleHash) {
    throw new ProjectPersistenceError(
      'adapter-contract-violation',
      'The persisted file hash does not match the captured ImageVC bundle hash.',
    );
  }
  const location = validateProjectLocation(result.location);
  if (capture.kind !== 'save-as' && location.token !== capture.locationToken) {
    throw new ProjectPersistenceError(
      'adapter-contract-violation',
      'Save returned a different location without using Save As.',
    );
  }
  const savedAt = validatePersistenceTimestamp(result.savedAtEpochMs);
  const laterObservation =
    location.token === capture.locationToken &&
    state.observationGeneration !== capture.observationGeneration;
  const observedHash = laterObservation ? state.observedFileHash : fileHash;
  const observedAt = laterObservation ? state.lastObservedAtEpochMs : savedAt;
  return {
    status: 'applied',
    state: {
      ...state,
      generation: nextGeneration(state),
      location,
      // Persisted B must be remembered even when the editor already contains C.
      // Never replace currentBundleHash or clear bundleHashPending from this receipt.
      persistedBundleHash: fileHash,
      observedFileHash: observedHash,
      lastObservedAtEpochMs: observedAt,
      lastSavedAtEpochMs: savedAt,
      externalModification:
        observedHash !== null && observedHash !== fileHash
          ? {
              locationToken: location.token,
              expectedFileHash: fileHash,
              actualFileHash: observedHash,
              observedAtEpochMs: observedAt!,
            }
          : null,
      // Keep the recovery handle until the adapter explicitly confirms deletion.
      activeOperation: null,
    },
  };
};

export const completeRecoveryWrite = (
  state: DocumentSessionState,
  capture: PersistenceOperationCapture,
  result: WriteRecoveryResult,
): PersistenceTransitionResult => {
  if (!ownsOperation(state, capture)) return stale(state);
  if (capture.kind !== 'write-recovery' || capture.currentBundleHash === null) {
    throw new ProjectPersistenceError(
      'adapter-contract-violation',
      'A recovery capture is required.',
    );
  }
  if (parseProjectContentHash(result.bundleHash) !== capture.currentBundleHash) {
    throw new ProjectPersistenceError(
      'adapter-contract-violation',
      'The recovery record does not match the captured ImageVC bundle hash.',
    );
  }
  validatePersistenceTimestamp(result.savedAtEpochMs);
  return {
    status: 'applied',
    state: {
      ...state,
      generation: nextGeneration(state),
      recoveryId: validateRecoveryIdentifier(result.id),
      activeOperation: null,
    },
  };
};

export const completeRecoveryDiscard = (
  state: DocumentSessionState,
  capture: PersistenceOperationCapture,
): PersistenceTransitionResult => {
  if (!ownsOperation(state, capture)) return stale(state);
  if (capture.kind !== 'discard-recovery') {
    throw new ProjectPersistenceError(
      'adapter-contract-violation',
      'A discard capture is required.',
    );
  }
  return {
    status: 'applied',
    state: { ...state, generation: nextGeneration(state), recoveryId: null, activeOperation: null },
  };
};

export const failPersistenceOperation = (
  state: DocumentSessionState,
  capture: PersistenceOperationCapture,
): PersistenceTransitionResult => {
  if (!ownsOperation(state, capture)) return stale(state);
  return {
    status: 'applied',
    state: { ...state, generation: nextGeneration(state), activeOperation: null },
  };
};

export const recordExternalModification = (
  state: DocumentSessionState,
  actualFileHash: ProjectContentHash,
  observedAtEpochMs: number,
): DocumentSessionState => {
  if (state.location === null || state.persistedBundleHash === null) {
    throw new ProjectPersistenceError(
      'operation-precondition',
      'External modification checks require an owned persisted project.',
    );
  }
  const actual = parseProjectContentHash(actualFileHash);
  const observedAt = validatePersistenceTimestamp(observedAtEpochMs);
  return {
    ...state,
    generation: nextGeneration(state),
    observationGeneration: nextSafeCounter(state.observationGeneration, 'File observation'),
    observedFileHash: actual,
    lastObservedAtEpochMs: observedAt,
    externalModification:
      actual === state.persistedBundleHash
        ? null
        : {
            locationToken: state.location.token,
            expectedFileHash: state.persistedBundleHash,
            actualFileHash: actual,
            observedAtEpochMs: observedAt,
          },
  };
};
