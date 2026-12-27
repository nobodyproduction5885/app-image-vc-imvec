// Pure C3 race-refusal evidence. A preserved file alone is not a verified native
// rejection, and manual UI intervention cannot be counted as unattended acceptance.
export const evaluateNativeConflictRace = (facts) => {
  if (!facts || typeof facts !== 'object') throw new Error('INVALID_RACE_EVIDENCE');
  const {
    expectedExternalHash,
    observedExternalHash,
    decisionVisible,
    conflictVisible,
    nativeWriteRejections,
    nativeObserverVerified,
    unexpectedSaveClicks,
  } = facts;
  if (
    typeof expectedExternalHash !== 'string' ||
    !expectedExternalHash ||
    typeof observedExternalHash !== 'string' ||
    !observedExternalHash ||
    typeof decisionVisible !== 'boolean' ||
    typeof conflictVisible !== 'boolean' ||
    typeof nativeObserverVerified !== 'boolean' ||
    !Number.isSafeInteger(nativeWriteRejections) ||
    nativeWriteRejections < 0 ||
    !Number.isSafeInteger(unexpectedSaveClicks) ||
    unexpectedSaveClicks < 0
  ) {
    throw new Error('INVALID_RACE_EVIDENCE');
  }
  if (unexpectedSaveClicks > 0)
    return {
      state: 'CONTAMINATED_OPERATOR_INPUT',
      reason: 'An unowned Save project click occurred during the native campaign.',
    };
  if (observedExternalHash !== expectedExternalHash)
    return {
      state: 'FAIL_EXTERNAL_DATA_CHANGED',
      reason: 'Task-owned external writer bytes were not preserved.',
    };
  if (decisionVisible)
    return {
      state: 'PARTIAL_DECISION_STILL_OPEN',
      reason: 'Native replacement decision has not completed.',
    };
  if (!conflictVisible)
    return {
      state: 'PARTIAL_CONFLICT_UI_NOT_VISIBLE',
      reason: 'File preserved, but conflicting application state was not confirmed.',
    };
  if (!nativeObserverVerified)
    return {
      state: 'PARTIAL_NATIVE_OBSERVER_UNVERIFIED',
      reason:
        'App data remained protected, but the IPC observer did not attest real production Open/Save calls.',
    };
  if (nativeWriteRejections === 0)
    return {
      state: 'PARTIAL_NATIVE_REFUSAL_NOT_OBSERVED',
      reason: 'File preserved and conflict visible, but no rejected native write was traced.',
    };
  return {
    state: 'PASS_NATIVE_RACE_REFUSED',
    reason:
      'Verified native refusal, preserved external bytes, closed decision, and visible conflict.',
  };
};

// A race must use three different legitimate project versions. Rewriting the
// persisted version is not a competing external change: an ensuing native
// reinspection may correctly clear the conflict, making a UI wait meaningless.
export const assertDistinctRaceVersions = ({ persisted, observed, intervening }) => {
  const versions = [persisted, observed, intervening];
  if (versions.some((value) => typeof value !== 'string' || !/^[0-9A-F]{64}$/u.test(value)))
    throw new Error('INVALID_PROJECT_VERSION_HASH');
  if (new Set(versions).size !== 3)
    throw new Error('RACE_REQUIRES_THREE_DISTINCT_PROJECT_VERSIONS');
  return Object.freeze({ persisted, observed, intervening });
};

/**
 * Classify only one specifically observed, three-version installed race.
 * A completed app-owned IPC trace with no dispatched write is a useful data
 * protection result, but MUST NOT be mislabeled as a Rust rejection.
 */
export const evaluateAppObservedConflictRace = (facts) => {
  if (!facts || typeof facts !== 'object') throw new Error('INVALID_APP_RACE_EVIDENCE');
  const {
    persistedHash,
    observedHash,
    interveningHash,
    actualTargetHash,
    nativeSessionVerified,
    confirmationSubmitted,
    decisionVisible,
    conflictVisible,
    unexpectedSaveClicks,
    ipc,
  } = facts;
  assertDistinctRaceVersions({
    persisted: persistedHash,
    observed: observedHash,
    intervening: interveningHash,
  });
  if (
    typeof actualTargetHash !== 'string' ||
    !/^[0-9A-F]{64}$/u.test(actualTargetHash) ||
    typeof nativeSessionVerified !== 'boolean' ||
    typeof confirmationSubmitted !== 'boolean' ||
    typeof decisionVisible !== 'boolean' ||
    typeof conflictVisible !== 'boolean' ||
    !Number.isSafeInteger(unexpectedSaveClicks) ||
    unexpectedSaveClicks < 0 ||
    !ipc ||
    typeof ipc !== 'object'
  ) {
    throw new Error('INVALID_APP_RACE_EVIDENCE');
  }
  if (unexpectedSaveClicks > 0)
    return {
      state: 'CONTAMINATED_OPERATOR_INPUT',
      reason: 'Unowned Save project input invalidates the race observation.',
    };
  if (actualTargetHash !== interveningHash)
    return {
      state: 'FAIL_EXTERNAL_DATA_CHANGED',
      reason: 'Intervening external bytes were not preserved.',
    };
  if (!nativeSessionVerified)
    return {
      state: 'PARTIAL_APP_RUNTIME_PROVENANCE_UNVERIFIED',
      reason: 'A diagnostic snapshot without the exact native process identity is not sufficient.',
    };
  if (!confirmationSubmitted || decisionVisible || !conflictVisible)
    return {
      state: 'PARTIAL_RACE_DECISION_NOT_ATTESTED',
      reason: 'A completed Replace decision and continuing conflict have not both been observed.',
    };
  if (
    ipc.state !== 'PASS_APP_ADAPTER_RECORDS_COMPLETE' ||
    !Number.isSafeInteger(ipc.sinceCallId) ||
    ipc.sinceCallId < 0 ||
    !Number.isSafeInteger(ipc.writesDispatchedSince) ||
    ipc.writesDispatchedSince < 0 ||
    !Number.isSafeInteger(ipc.nativeWriteRejections) ||
    ipc.nativeWriteRejections < 0 ||
    ipc.nativeWriteRejections > ipc.writesDispatchedSince ||
    !Number.isSafeInteger(ipc.latestCallId) ||
    ipc.latestCallId < ipc.sinceCallId ||
    !Array.isArray(ipc.checks) ||
    !['read_selected_project', 'write_project_atomically'].every((command) =>
      ipc.checks.some(
        (row) =>
          row?.command === command &&
          Number.isSafeInteger(row.dispatchedCalls) &&
          row.dispatchedCalls > 0 &&
          Number.isSafeInteger(row.completedCalls) &&
          row.completedCalls > 0 &&
          row.completedCalls <= row.dispatchedCalls,
      ),
    ) ||
    ipc.inFlightCalls !== 0
  )
    return {
      state: 'PARTIAL_APP_RACE_IPC_UNATTESTED',
      reason:
        'Paired, unoverflowed app-owned Open/Save IPC is required for this decision interval.',
    };
  if (ipc.writesDispatchedSince === 0)
    return {
      state: 'PASS_NO_NATIVE_WRITE_EXTERNAL_PRESERVED',
      reason: 'The completed UI decision did not dispatch a native write; external bytes survived.',
    };
  if (ipc.writesDispatchedSince === 1 && ipc.nativeWriteRejections === 1)
    return {
      state: 'PASS_NATIVE_WRITE_REJECTED_EXTERNAL_PRESERVED',
      reason:
        'The single dispatched native write rejected the stale expected hash; external bytes survived.',
    };
  return {
    state: 'PARTIAL_NATIVE_RACE_OUTCOME_UNRESOLVED',
    reason: 'Native dispatch occurred without one unambiguous corresponding rejection.',
  };
};
