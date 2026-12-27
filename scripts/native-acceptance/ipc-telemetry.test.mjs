import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import {
  nativeBinaryBytes,
  nativeValueKind,
  nativeIpcEvidence,
  nativeObserverCoverage,
  nativeAppAdapterWitnessCoverage,
} from './ipc-telemetry.mjs';

test('measures cross-realm ArrayBuffer that fails instanceof', () => {
  const buffer = runInNewContext('new ArrayBuffer(20_127_445)');
  assert.equal(buffer instanceof ArrayBuffer, false);
  assert.equal(nativeBinaryBytes(buffer), 20_127_445);
  assert.equal(nativeValueKind(buffer), 'ArrayBuffer');
});
test('measures typed arrays and ignores unrelated data or unavailable byteLength', () => {
  assert.equal(nativeBinaryBytes(new Uint8Array(13)), 13);
  assert.equal(nativeBinaryBytes({ length: 99 }), null);
  assert.equal(nativeBinaryBytes({ byteLength: '99' }), null);
  assert.equal(nativeBinaryBytes(null), null);
  assert.equal(
    nativeBinaryBytes({
      get byteLength() {
        throw new Error('unavailable');
      },
    }),
    null,
  );
});
test('missing command instrumentation stays partial rather than becoming a false PASS', () => {
  const evidence = nativeIpcEvidence([], 'read_selected_project', 'outputBytes', 20_127_445);
  assert.equal(evidence.status, 'PARTIAL_NOT_MEASURED');
  assert.equal(evidence.observedCallCount, 0);
});
test('records only typed metadata when response length cannot be measured', () => {
  const evidence = nativeIpcEvidence(
    [
      {
        command: 'read_selected_project',
        outputBytes: null,
        outputKind: 'ArrayBuffer',
        state: 'PASS',
        latencyMs: 17,
        secret: 'never copy',
      },
    ],
    'read_selected_project',
    'outputBytes',
    20_127_445,
  );
  assert.equal(evidence.status, 'PARTIAL_NOT_MEASURED');
  assert.equal(evidence.observedCallCount, 1);
  assert.equal(JSON.stringify(evidence).includes('never copy'), false);
});
test('accepts a native binary response only with an actual sufficient byte count', () => {
  const evidence = nativeIpcEvidence(
    [
      {
        command: 'read_selected_project',
        outputBytes: 20_127_445,
        outputKind: 'ArrayBuffer',
        state: 'PASS',
        latencyMs: 21.4,
      },
    ],
    'read_selected_project',
    'outputBytes',
    20_127_445,
  );
  assert.equal(evidence.status, 'PASS_MEASURED');
  assert.equal(evidence.matched[0].bytes, 20_127_445);
});
test('rejects invalid fields and nonpositive thresholds', () => {
  assert.throws(() => nativeIpcEvidence([], 'read', 'bytes', 13));
  assert.throws(() => nativeIpcEvidence([], 'read', 'inputBytes', -1));
});

test('a wrapper without recorded app-originated commands is not a validated observer', () => {
  const coverage = nativeObserverCoverage(
    [],
    ['read_selected_project', 'write_project_atomically'],
  );
  assert.equal(coverage.state, 'PARTIAL_PRODUCTION_COMMANDS_UNOBSERVED');
  assert.equal(coverage.checks[0].observedCalls, 0);
  assert.equal(coverage.checks[1].completedCalls, 0);
});
test('a probe unrelated to the app cannot substitute for real Open and Save calls', () => {
  const coverage = nativeObserverCoverage(
    [{ command: 'list_recovery_candidates', state: 'PASS' }],
    ['read_selected_project', 'write_project_atomically'],
  );
  assert.equal(coverage.state, 'PARTIAL_PRODUCTION_COMMANDS_UNOBSERVED');
});
test('observer attestation requires both production Open and Save completion', () => {
  const coverage = nativeObserverCoverage(
    [
      { command: 'read_selected_project', state: 'PASS' },
      { command: 'write_project_atomically', state: 'REJECTED' },
      { command: 'write_project_atomically', state: 'PASS' },
    ],
    ['read_selected_project', 'write_project_atomically'],
  );
  assert.equal(coverage.state, 'PASS_PRODUCTION_COMMANDS_OBSERVED');
});

const validC3Witness = () => ({
  contract: 'imagevc-c3-app-adapter-ipc-witness-v1',
  source: 'app-owned-tauri-adapter',
  overflow: false,
  records: [
    {
      callId: 1,
      command: 'read_selected_project',
      stage: 'DISPATCH',
      inputBytes: null,
      outputBytes: null,
      elapsedMs: null,
      errorCode: null,
    },
    {
      callId: 1,
      command: 'read_selected_project',
      stage: 'PASS',
      inputBytes: null,
      outputBytes: 123,
      elapsedMs: 4,
      errorCode: null,
    },
    {
      callId: 2,
      command: 'write_project_atomically',
      stage: 'DISPATCH',
      inputBytes: 123,
      outputBytes: null,
      elapsedMs: null,
      errorCode: null,
    },
    {
      callId: 2,
      command: 'write_project_atomically',
      stage: 'PASS',
      inputBytes: 123,
      outputBytes: null,
      elapsedMs: 7,
      errorCode: null,
    },
  ],
});
const appCommands = ['read_selected_project', 'write_project_atomically'];

test('the app-owned witness requires paired actual adapter Open and Save completions', () => {
  const coverage = nativeAppAdapterWitnessCoverage(validC3Witness(), appCommands);
  assert.equal(coverage.state, 'PASS_APP_ADAPTER_RECORDS_COMPLETE');
  assert.equal(coverage.nativeWriteRejections, 0);
  assert.equal(coverage.inFlightCalls, 0);
  assert.deepEqual(
    coverage.checks.map((c) => c.completedCalls),
    [1, 1],
  );
});
test('a paired rejected native adapter write is counted without retaining its cause message', () => {
  const witness = validC3Witness();
  witness.records.push(
    {
      callId: 3,
      command: 'write_project_atomically',
      stage: 'DISPATCH',
      inputBytes: 123,
      outputBytes: null,
      elapsedMs: null,
      errorCode: null,
    },
    {
      callId: 3,
      command: 'write_project_atomically',
      stage: 'REJECTED',
      inputBytes: 123,
      outputBytes: null,
      elapsedMs: 9,
      errorCode: 'external-modification',
    },
  );
  const coverage = nativeAppAdapterWitnessCoverage(witness, appCommands);
  assert.equal(coverage.state, 'PASS_APP_ADAPTER_RECORDS_COMPLETE');
  assert.equal(coverage.nativeWriteRejections, 1);
  assert.equal(JSON.stringify(coverage).includes('secret'), false);
});
test('missing coverage, overflow, or wrong contract never qualify', () => {
  const witness = validC3Witness();
  witness.overflow = true;
  assert.equal(
    nativeAppAdapterWitnessCoverage(witness, appCommands).state,
    'PARTIAL_APP_WITNESS_OVERFLOW',
  );
  witness.overflow = false;
  witness.contract = 'other';
  assert.equal(
    nativeAppAdapterWitnessCoverage(witness, appCommands).state,
    'PARTIAL_APP_WITNESS_UNVERIFIED',
  );
  witness.contract = 'imagevc-c3-app-adapter-ipc-witness-v1';
  witness.records.splice(2);
  assert.equal(
    nativeAppAdapterWitnessCoverage(witness, appCommands).state,
    'PARTIAL_APP_PRODUCTION_COMMANDS_MISSING',
  );
});
test('orphaned or forged completions are refused', () => {
  const witness = validC3Witness();
  witness.records.splice(2, 1);
  assert.equal(
    nativeAppAdapterWitnessCoverage(witness, appCommands).state,
    'PARTIAL_APP_WITNESS_INVALID_RECORD',
  );
  const replaced = validC3Witness();
  replaced.records[3].inputBytes = 987;
  assert.equal(
    nativeAppAdapterWitnessCoverage(replaced, appCommands).state,
    'PARTIAL_APP_WITNESS_INVALID_RECORD',
  );
  const unrelated = validC3Witness();
  unrelated.records = unrelated.records.filter((row) => row.command !== 'read_selected_project');
  assert.equal(
    nativeAppAdapterWitnessCoverage(unrelated, appCommands).state,
    'PARTIAL_APP_PRODUCTION_COMMANDS_MISSING',
  );
});

test('a pending request cannot certify absence or presence of native rejection', () => {
  const witness = validC3Witness();
  witness.records.push({
    callId: 3,
    command: 'write_project_atomically',
    stage: 'DISPATCH',
    inputBytes: 123,
    outputBytes: null,
    elapsedMs: null,
    errorCode: null,
  });
  const coverage = nativeAppAdapterWitnessCoverage(witness, appCommands);
  assert.equal(coverage.state, 'PARTIAL_APP_PRODUCTION_COMMANDS_MISSING');
  assert.equal(coverage.inFlightCalls, 1);
  assert.equal(coverage.nativeWriteRejections, 0);
});
test('a later race cannot reuse an earlier rejected write as proof', () => {
  const witness = validC3Witness();
  witness.records.push(
    {
      callId: 3,
      command: 'write_project_atomically',
      stage: 'DISPATCH',
      inputBytes: 123,
      outputBytes: null,
      elapsedMs: null,
      errorCode: null,
    },
    {
      callId: 3,
      command: 'write_project_atomically',
      stage: 'REJECTED',
      inputBytes: 123,
      outputBytes: null,
      elapsedMs: 5,
      errorCode: 'external-modification',
    },
  );
  const prior = nativeAppAdapterWitnessCoverage(witness, appCommands, 2);
  assert.equal(prior.state, 'PASS_APP_ADAPTER_RECORDS_COMPLETE');
  assert.equal(prior.nativeWriteRejections, 1);
  assert.equal(prior.writesDispatchedSince, 1);
  assert.equal(prior.latestCallId, 3);
  const later = nativeAppAdapterWitnessCoverage(witness, appCommands, 3);
  assert.equal(later.state, 'PASS_APP_ADAPTER_RECORDS_COMPLETE');
  assert.equal(later.nativeWriteRejections, 0);
  assert.equal(later.writesDispatchedSince, 0);
  assert.throws(
    () => nativeAppAdapterWitnessCoverage(witness, appCommands, -1),
    /INVALID_APP_WITNESS_RACE_BOUNDARY/u,
  );
});
