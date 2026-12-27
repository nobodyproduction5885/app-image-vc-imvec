// Pure metadata-only helpers for the installed WebView2/Tauri IPC observer.
// Do not retain argument values, project contents, tokens, or paths.
export const nativeBinaryBytes = (value) => {
  if (value === null || typeof value !== 'object') return null;
  try {
    const count = value.byteLength;
    return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null;
  } catch {
    return null;
  }
};

export const nativeValueKind = (value) => {
  if (value === null) return 'Null';
  if (value === undefined) return 'Undefined';
  try {
    return Object.prototype.toString.call(value).slice(8, -1).slice(0, 40);
  } catch {
    return 'Unknown';
  }
};

export const nativeIpcEvidence = (records, command, field, minimumBytes) => {
  if (
    !Array.isArray(records) ||
    !['inputBytes', 'outputBytes'].includes(field) ||
    !Number.isSafeInteger(minimumBytes) ||
    minimumBytes < 1
  ) {
    throw new Error('INVALID_IPC_TELEMETRY_REQUEST');
  }
  const matchingCommand = records.filter((row) => row && row.command === command);
  const verified = matchingCommand.filter(
    (row) =>
      row.state === 'PASS' &&
      typeof row[field] === 'number' &&
      Number.isSafeInteger(row[field]) &&
      row[field] >= minimumBytes,
  );
  return {
    command,
    field,
    minimumBytes,
    status: verified.length > 0 ? 'PASS_MEASURED' : 'PARTIAL_NOT_MEASURED',
    observedCallCount: matchingCommand.length,
    verifiedCallCount: verified.length,
    matched: verified.map((row) => ({ bytes: row[field], latencyMs: row.latencyMs })),
    observed: matchingCommand.map((row) => ({
      state: row.state,
      inputBytes: row.inputBytes ?? null,
      outputBytes: row.outputBytes ?? null,
      inputKind: row.inputKind ?? null,
      outputKind: row.outputKind ?? null,
      latencyMs: row.latencyMs ?? null,
    })),
  };
};

/**
 * Attest that the observer actually saw known production commands during this
 * installed-app session. Replacing a global function is not itself proof that
 * app-originated native calls passed through that function.
 */
export const nativeObserverCoverage = (records, commands) => {
  if (
    !Array.isArray(records) ||
    !Array.isArray(commands) ||
    !commands.length ||
    commands.some((value) => typeof value !== 'string' || !value.length)
  ) {
    throw new Error('INVALID_NATIVE_OBSERVER_COVERAGE');
  }
  const observed = records.filter(
    (row) => row && typeof row.command === 'string' && typeof row.state === 'string',
  );
  const checks = commands.map((command) => ({
    command,
    observedCalls: observed.filter((row) => row.command === command).length,
    completedCalls: observed.filter((row) => row.command === command && row.state === 'PASS')
      .length,
  }));
  return {
    state: checks.every((check) => check.completedCalls > 0)
      ? 'PASS_PRODUCTION_COMMANDS_OBSERVED'
      : 'PARTIAL_PRODUCTION_COMMANDS_UNOBSERVED',
    checks,
  };
};

// A diagnostic snapshot alone cannot prove it came from an installed Tauri
// binary. Require exact executable provenance and real Open/Save UI evidence
// outside this pure classifier before interpreting a native rejection.
export const nativeAppAdapterWitnessCoverage = (snapshot, commands, sinceCallId = 0) => {
  if (!Number.isSafeInteger(sinceCallId) || sinceCallId < 0)
    throw new Error('INVALID_APP_WITNESS_RACE_BOUNDARY');
  if (
    !Array.isArray(commands) ||
    !commands.length ||
    commands.some((command) => typeof command !== 'string' || !command.length)
  ) {
    throw new Error('INVALID_APP_WITNESS_COMMANDS');
  }
  const partial = (state) => ({
    state,
    nativeWriteRejections: 0,
    checks: commands.map((command) => ({
      command,
      dispatchedCalls: 0,
      completedCalls: 0,
    })),
  });
  if (
    !snapshot ||
    snapshot.contract !== 'imagevc-c3-app-adapter-ipc-witness-v1' ||
    snapshot.source !== 'app-owned-tauri-adapter' ||
    typeof snapshot.overflow !== 'boolean' ||
    !Array.isArray(snapshot.records) ||
    snapshot.records.length > 256
  ) {
    return partial('PARTIAL_APP_WITNESS_UNVERIFIED');
  }
  if (snapshot.overflow) return partial('PARTIAL_APP_WITNESS_OVERFLOW');
  const started = new Map();
  const finished = new Map();
  for (const row of snapshot.records) {
    if (
      !row ||
      !Number.isSafeInteger(row.callId) ||
      row.callId <= 0 ||
      typeof row.command !== 'string' ||
      !row.command.length ||
      !['DISPATCH', 'PASS', 'REJECTED'].includes(row.stage) ||
      (row.inputBytes !== null && (!Number.isSafeInteger(row.inputBytes) || row.inputBytes < 0)) ||
      (row.outputBytes !== null &&
        (!Number.isSafeInteger(row.outputBytes) || row.outputBytes < 0)) ||
      (row.elapsedMs !== null &&
        (typeof row.elapsedMs !== 'number' ||
          !Number.isFinite(row.elapsedMs) ||
          row.elapsedMs < 0 ||
          row.elapsedMs > 600_000)) ||
      (row.errorCode !== null &&
        ![
          'external-modification',
          'save-outcome-uncertain',
          'target-exists',
          'replacement-precondition',
          'other',
        ].includes(row.errorCode))
    ) {
      return partial('PARTIAL_APP_WITNESS_INVALID_RECORD');
    }
    if (row.stage === 'DISPATCH') {
      if (
        started.has(row.callId) ||
        row.outputBytes !== null ||
        row.elapsedMs !== null ||
        row.errorCode !== null
      ) {
        return partial('PARTIAL_APP_WITNESS_INVALID_RECORD');
      }
      started.set(row.callId, row);
    } else {
      const earlier = started.get(row.callId);
      if (
        !earlier ||
        earlier.command !== row.command ||
        earlier.inputBytes !== row.inputBytes ||
        finished.has(row.callId) ||
        row.elapsedMs === null ||
        (row.stage === 'PASS' && row.errorCode !== null) ||
        (row.stage === 'REJECTED' && (row.errorCode === null || row.outputBytes !== null))
      ) {
        return partial('PARTIAL_APP_WITNESS_INVALID_RECORD');
      }
      finished.set(row.callId, row);
    }
  }
  const checks = commands.map((command) => ({
    command,
    dispatchedCalls: [...started.values()].filter((row) => row.command === command).length,
    completedCalls: [...finished.values()].filter(
      (row) => row.command === command && row.stage === 'PASS',
    ).length,
  }));
  // Scope a race to the calls after its decision boundary. A rejection
  // from an earlier external-modification check is NOT evidence for this race.
  const writesDispatchedSince = [...started.values()].filter(
    (row) => row.command === 'write_project_atomically' && row.callId > sinceCallId,
  ).length;
  const nativeWriteRejections = [...finished.values()].filter(
    (row) =>
      row.callId > sinceCallId &&
      row.command === 'write_project_atomically' &&
      row.stage === 'REJECTED' &&
      row.errorCode === 'external-modification',
  ).length;
  const inFlightCalls = started.size - finished.size;
  const state =
    checks.every((c) => c.completedCalls > 0) && inFlightCalls === 0
      ? 'PASS_APP_ADAPTER_RECORDS_COMPLETE'
      : 'PARTIAL_APP_PRODUCTION_COMMANDS_MISSING';
  return {
    state,
    nativeWriteRejections:
      state === 'PASS_APP_ADAPTER_RECORDS_COMPLETE' ? nativeWriteRejections : 0,
    writesDispatchedSince:
      state === 'PASS_APP_ADAPTER_RECORDS_COMPLETE' ? writesDispatchedSince : 0,
    sinceCallId,
    latestCallId: Math.max(0, ...started.keys()),
    checks,
    inFlightCalls,
  };
};
