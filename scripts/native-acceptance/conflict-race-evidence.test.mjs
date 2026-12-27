import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateNativeConflictRace,
  assertDistinctRaceVersions,
  evaluateAppObservedConflictRace,
} from './conflict-race-evidence.mjs';

const facts = {
  expectedExternalHash: 'A'.repeat(64),
  observedExternalHash: 'A'.repeat(64),
  decisionVisible: false,
  conflictVisible: true,
  nativeWriteRejections: 1,
  nativeObserverVerified: true,
  unexpectedSaveClicks: 0,
};
test('requires actual native rejection, preserved external bytes and retained conflict', () => {
  assert.equal(evaluateNativeConflictRace(facts).state, 'PASS_NATIVE_RACE_REFUSED');
});
test('manual Save project intervention invalidates unattended acceptance even when bytes survived', () => {
  assert.equal(
    evaluateNativeConflictRace({ ...facts, unexpectedSaveClicks: 1 }).state,
    'CONTAMINATED_OPERATOR_INPUT',
  );
});
test('changed external bytes are an explicit failure', () => {
  assert.equal(
    evaluateNativeConflictRace({
      ...facts,
      observedExternalHash: 'B'.repeat(64),
    }).state,
    'FAIL_EXTERNAL_DATA_CHANGED',
  );
});
test('decision still open and conflict missing cannot pass', () => {
  assert.equal(
    evaluateNativeConflictRace({ ...facts, decisionVisible: true }).state,
    'PARTIAL_DECISION_STILL_OPEN',
  );
  assert.equal(
    evaluateNativeConflictRace({ ...facts, conflictVisible: false }).state,
    'PARTIAL_CONFLICT_UI_NOT_VISIBLE',
  );
});
test('native write not observed remains partial, never false PASS', () => {
  assert.equal(
    evaluateNativeConflictRace({ ...facts, nativeWriteRejections: 0 }).state,
    'PARTIAL_NATIVE_REFUSAL_NOT_OBSERVED',
  );
});
test('rejects incomplete or invalid telemetry facts', () => {
  assert.throws(() => evaluateNativeConflictRace({ ...facts, unexpectedSaveClicks: -1 }));
  assert.throws(() => evaluateNativeConflictRace(null));
});

test('three genuine project versions are required for an external-writer race', () => {
  const persisted = 'A'.repeat(64);
  const observed = 'B'.repeat(64);
  const intervening = 'C'.repeat(64);
  assert.deepEqual(assertDistinctRaceVersions({ persisted, observed, intervening }), {
    persisted,
    observed,
    intervening,
  });
});
test('race fixture refuses a return to persisted bytes', () => {
  const persisted = 'A'.repeat(64);
  const observed = 'B'.repeat(64);
  assert.throws(
    () =>
      assertDistinctRaceVersions({
        persisted,
        observed,
        intervening: persisted,
      }),
    /THREE_DISTINCT/,
  );
});
test('race fixture refuses a no-op second external writer and malformed hashes', () => {
  const persisted = 'A'.repeat(64);
  const observed = 'B'.repeat(64);
  assert.throws(
    () =>
      assertDistinctRaceVersions({
        persisted,
        observed,
        intervening: observed,
      }),
    /THREE_DISTINCT/,
  );
  assert.throws(
    () =>
      assertDistinctRaceVersions({
        persisted,
        observed,
        intervening: 'C',
      }),
    /INVALID_PROJECT_VERSION_HASH/,
  );
});

test('preserved external bytes cannot establish native rejection without an attested app observer', () => {
  const outcome = evaluateNativeConflictRace({ ...facts, nativeObserverVerified: false });
  assert.equal(outcome.state, 'PARTIAL_NATIVE_OBSERVER_UNVERIFIED');
});
test('observer attestation is required explicitly rather than silently assumed', () => {
  assert.throws(
    () =>
      evaluateNativeConflictRace({
        ...facts,
        nativeObserverVerified: undefined,
      }),
    /INVALID_RACE_EVIDENCE/,
  );
});

const observedRace = {
  persistedHash: 'A'.repeat(64),
  observedHash: 'B'.repeat(64),
  interveningHash: 'C'.repeat(64),
  actualTargetHash: 'C'.repeat(64),
  nativeSessionVerified: true,
  confirmationSubmitted: true,
  decisionVisible: false,
  conflictVisible: true,
  unexpectedSaveClicks: 0,
  ipc: {
    state: 'PASS_APP_ADAPTER_RECORDS_COMPLETE',
    sinceCallId: 7,
    latestCallId: 8,
    writesDispatchedSince: 1,
    nativeWriteRejections: 1,
    inFlightCalls: 0,
    checks: [
      { command: 'read_selected_project', dispatchedCalls: 1, completedCalls: 1 },
      { command: 'write_project_atomically', dispatchedCalls: 1, completedCalls: 1 },
    ],
  },
};

test('app-owned runtime proves a single rejected native write without overwriting external bytes', () => {
  assert.equal(
    evaluateAppObservedConflictRace(observedRace).state,
    'PASS_NATIVE_WRITE_REJECTED_EXTERNAL_PRESERVED',
  );
});
test('early protection preserves external bytes without falsely claiming native rejection', () => {
  const noWrite = {
    ...observedRace,
    ipc: {
      ...observedRace.ipc,
      writesDispatchedSince: 0,
      nativeWriteRejections: 0,
    },
  };
  assert.equal(
    evaluateAppObservedConflictRace(noWrite).state,
    'PASS_NO_NATIVE_WRITE_EXTERNAL_PRESERVED',
  );
});
test('a different or overwritten external file fails the race', () => {
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      actualTargetHash: observedRace.observedHash,
    }).state,
    'FAIL_EXTERNAL_DATA_CHANGED',
  );
});
test('no completed confirmation, missing conflict, or manual click cannot count', () => {
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      confirmationSubmitted: false,
    }).state,
    'PARTIAL_RACE_DECISION_NOT_ATTESTED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      conflictVisible: false,
    }).state,
    'PARTIAL_RACE_DECISION_NOT_ATTESTED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      unexpectedSaveClicks: 1,
    }).state,
    'CONTAMINATED_OPERATOR_INPUT',
  );
});
test('missing runtime identity or incomplete/overflowed IPC stays partial', () => {
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      nativeSessionVerified: false,
    }).state,
    'PARTIAL_APP_RUNTIME_PROVENANCE_UNVERIFIED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      ipc: {
        ...observedRace.ipc,
        state: 'PARTIAL_APP_WITNESS_OVERFLOW',
      },
    }).state,
    'PARTIAL_APP_RACE_IPC_UNATTESTED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      ipc: { ...observedRace.ipc, inFlightCalls: 1 },
    }).state,
    'PARTIAL_APP_RACE_IPC_UNATTESTED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      ipc: { ...observedRace.ipc, latestCallId: 2 },
    }).state,
    'PARTIAL_APP_RACE_IPC_UNATTESTED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      ipc: { ...observedRace.ipc, checks: [] },
    }).state,
    'PARTIAL_APP_RACE_IPC_UNATTESTED',
  );
});
test('multiple native writes or an unmatched native outcome stay partial', () => {
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      ipc: {
        ...observedRace.ipc,
        writesDispatchedSince: 2,
        nativeWriteRejections: 1,
      },
    }).state,
    'PARTIAL_NATIVE_RACE_OUTCOME_UNRESOLVED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      ipc: {
        ...observedRace.ipc,
        nativeWriteRejections: 0,
      },
    }).state,
    'PARTIAL_NATIVE_RACE_OUTCOME_UNRESOLVED',
  );
  assert.equal(
    evaluateAppObservedConflictRace({
      ...observedRace,
      ipc: {
        ...observedRace.ipc,
        nativeWriteRejections: 2,
      },
    }).state,
    'PARTIAL_APP_RACE_IPC_UNATTESTED',
  );
});
test('three genuinely different complete project hashes remain mandatory', () => {
  assert.throws(
    () =>
      evaluateAppObservedConflictRace({
        ...observedRace,
        interveningHash: observedRace.persistedHash,
      }),
    /THREE_DISTINCT/,
  );
  assert.throws(
    () =>
      evaluateAppObservedConflictRace({
        ...observedRace,
        actualTargetHash: 'short',
      }),
    /INVALID_APP_RACE_EVIDENCE/,
  );
});
