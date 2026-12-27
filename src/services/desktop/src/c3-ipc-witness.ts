// C3 diagnostic metadata only. Never enabled by the normal ImageVC build.
// Request/result bodies, file paths, tokens, content hashes, and errors are not retained.
export const C3_IPC_WITNESS_CONTRACT = 'imagevc-c3-app-adapter-ipc-witness-v1' as const;

export type C3IpcStage = 'DISPATCH' | 'PASS' | 'REJECTED';
export type C3IpcErrorCode =
  | 'external-modification'
  | 'save-outcome-uncertain'
  | 'target-exists'
  | 'replacement-precondition'
  | 'other'
  | null;

export interface C3IpcEvent {
  callId: number;
  command: string;
  stage: C3IpcStage;
  inputBytes: number | null;
  outputBytes: number | null;
  elapsedMs: number | null;
  errorCode: C3IpcErrorCode;
}

export type C3IpcObserver = (event: C3IpcEvent) => void;

const commands = new Set([
  'choose_project_to_open',
  'read_selected_project',
  'choose_project_save_target',
  'write_project_atomically',
  'list_recovery_candidates',
  'read_recovery_candidate',
  'write_recovery_atomically',
  'delete_recovery_candidate',
  'show_project_location',
]);

export const c3BinaryByteLength = (value: unknown): number | null => {
  if (value === null || typeof value !== 'object') return null;
  try {
    const length: unknown = (value as { byteLength?: unknown }).byteLength;
    return typeof length === 'number' && Number.isSafeInteger(length) && length >= 0
      ? length
      : null;
  } catch {
    return null;
  }
};

export const c3NativeErrorCode = (error: unknown): C3IpcErrorCode => {
  try {
    const code =
      error !== null && typeof error === 'object' && 'code' in error
        ? (error as { code: unknown }).code
        : null;
    return code === 'external-modification' ||
      code === 'save-outcome-uncertain' ||
      code === 'target-exists' ||
      code === 'replacement-precondition'
      ? code
      : 'other';
  } catch {
    return 'other';
  }
};

const safeCount = (value: number | null): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export const createC3IpcWitness = (limit = 128) => {
  if (!Number.isSafeInteger(limit) || limit < 2 || limit > 256)
    throw new Error('INVALID_C3_WITNESS_LIMIT');
  const records: Readonly<C3IpcEvent>[] = [];
  let overflow = false;
  const observe: C3IpcObserver = (event) => {
    if (records.length >= limit) {
      overflow = true;
      return;
    }
    // Snapshot reviewed fields only; never copy arbitrary observer properties.
    records.push(
      Object.freeze({
        callId: Number.isSafeInteger(event.callId) && event.callId > 0 ? event.callId : 0,
        command: commands.has(event.command) ? event.command : 'unknown',
        stage:
          event.stage === 'DISPATCH' || event.stage === 'PASS' || event.stage === 'REJECTED'
            ? event.stage
            : 'REJECTED',
        inputBytes: safeCount(event.inputBytes),
        outputBytes: safeCount(event.outputBytes),
        elapsedMs:
          typeof event.elapsedMs === 'number' &&
          Number.isFinite(event.elapsedMs) &&
          event.elapsedMs >= 0 &&
          event.elapsedMs <= 600_000
            ? event.elapsedMs
            : null,
        errorCode: event.errorCode === null ? null : c3NativeErrorCode({ code: event.errorCode }),
      }),
    );
  };
  const snapshot = () => ({
    contract: C3_IPC_WITNESS_CONTRACT,
    source: 'app-owned-tauri-adapter',
    overflow,
    records: records.map((row) => ({ ...row })),
  });
  return Object.freeze({ observe, snapshot });
};
