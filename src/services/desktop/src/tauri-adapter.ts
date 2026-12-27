import { invoke } from '@tauri-apps/api/core';
import {
  MAX_PERSISTED_PROJECT_BYTES,
  MAX_PROJECT_DISPLAY_NAME_LENGTH,
  ProjectPersistenceError,
  parseProjectContentHash,
  validatePersistenceTimestamp,
  validateProjectLocation,
  validateRecoveryIdentifier,
  type ProjectPersistenceAdapter,
  type ProjectLocation,
  type OpenProjectResult,
  type ProjectPersistenceCapabilities,
  type RecoveryCandidate,
  type RecoveryPage,
  type RecoveryPageProvider,
  type SaveProjectResult,
} from '@imagevc/project-persistence';

import { encodeProjectWrite, parseProjectRead } from './ipc-codec';
import {
  c3BinaryByteLength,
  c3NativeErrorCode,
  type C3IpcObserver,
  type C3IpcStage,
} from './c3-ipc-witness';

export type InvokeCommand = <T>(
  command: string,
  args?: Record<string, unknown> | Uint8Array,
) => Promise<T>;
export type TauriProjectPersistenceAdapter = ProjectPersistenceAdapter &
  RecoveryPageProvider & {
    readProject(location: ProjectLocation): Promise<OpenProjectResult>;
  };

export const DESKTOP_PERSISTENCE_CAPABILITIES: ProjectPersistenceCapabilities = Object.freeze({
  mode: 'desktop-filesystem',
  durableLocation: true,
  nativeDialogs: true,
  atomicReplace: true,
  recovery: true,
  showLocation: true,
});

export class NativePersistenceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'NativePersistenceError';
  }
}
const violation = (message: string): never => {
  throw new ProjectPersistenceError('adapter-contract-violation', message);
};
const object = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return violation('The desktop bridge returned malformed metadata.');
  }
  return value as Record<string, unknown>;
};
const text = (value: unknown, maximum = MAX_PROJECT_DISPLAY_NAME_LENGTH): string => {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > maximum ||
    value.includes('\0')
  ) {
    return violation('The desktop bridge returned invalid text metadata.');
  }
  return value;
};
const cursorValue = (value: unknown): string | null => {
  if (value === null) return null;
  const cursor = text(value, 1024);
  if (/[\\/]/u.test(cursor)) return violation('Invalid recovery cursor.');
  return cursor;
};
const nativeLocation = (value: unknown) => {
  const location = object(value);
  return validateProjectLocation({
    token: text(location.token, 4096),
    displayName: text(location.displayName),
    displayPath: location.displayPath === null ? null : text(location.displayPath, 32_768),
  });
};
const saveResult = (value: unknown): SaveProjectResult => {
  const result = object(value);
  return {
    location: nativeLocation(result.location),
    fileHash: parseProjectContentHash(result.fileHash),
    savedAtEpochMs: validatePersistenceTimestamp(result.savedAtEpochMs),
  };
};
const candidate = (value: unknown): RecoveryCandidate => {
  const entry = object(value);
  if (
    typeof entry.byteLength !== 'number' ||
    !Number.isSafeInteger(entry.byteLength) ||
    entry.byteLength <= 0 ||
    entry.byteLength > MAX_PERSISTED_PROJECT_BYTES
  ) {
    return violation('Invalid recovery byte length.');
  }
  return {
    id: validateRecoveryIdentifier(entry.id),
    displayName: text(entry.displayName),
    sourceDisplayName: entry.sourceDisplayName === null ? null : text(entry.sourceDisplayName),
    bundleHash: parseProjectContentHash(entry.bundleHash),
    byteLength: entry.byteLength,
    createdAtEpochMs: validatePersistenceTimestamp(entry.createdAtEpochMs),
  };
};

export const createTauriProjectPersistenceAdapter = (
  invokeCommand: InvokeCommand = invoke as InvokeCommand,
  observer?: C3IpcObserver,
): TauriProjectPersistenceAdapter => {
  let nextCallId = 0;
  const native = async <T>(
    command: string,
    args?: Record<string, unknown> | Uint8Array,
  ): Promise<T> => {
    const callId = observer ? ++nextCallId : 0;
    let started = 0;
    try {
      if (observer) started = performance.now();
    } catch {
      // A diagnostic clock failure cannot block native storage.
    }
    const inputBytes = observer ? c3BinaryByteLength(args) : null;
    const observe = (stage: C3IpcStage, output: unknown = null, error: unknown = null) => {
      if (!observer) return;
      try {
        const elapsedMs =
          stage === 'DISPATCH'
            ? null
            : Math.round(Math.max(0, performance.now() - started) * 10) / 10;
        observer({
          callId,
          command,
          stage,
          inputBytes,
          outputBytes: stage === 'PASS' ? c3BinaryByteLength(output) : null,
          elapsedMs,
          errorCode: stage === 'REJECTED' ? c3NativeErrorCode(error) : null,
        });
      } catch {
        // Metadata-only diagnostics must never change persistence behavior.
      }
    };
    observe('DISPATCH');
    try {
      const output = await invokeCommand<T>(command, args);
      observe('PASS', output);
      return output;
    } catch (error) {
      observe('REJECTED', null, error);
      if (error instanceof Error) throw error;
      if (error !== null && typeof error === 'object' && 'code' in error && 'message' in error) {
        throw new NativePersistenceError(text(error.code, 128), text(error.message, 4096));
      }
      throw new NativePersistenceError('native-error', 'The native persistence operation failed.');
    }
  };
  const listRecoveryPage = async (cursor: string | null = null): Promise<RecoveryPage> => {
    const currentCursor = cursorValue(cursor);
    const page = object(await native('list_recovery_candidates', { cursor: currentCursor }));
    if (
      !Array.isArray(page.candidates) ||
      !Array.isArray(page.rejected) ||
      page.candidates.length + page.rejected.length > 256
    ) {
      return violation('Invalid bounded recovery page.');
    }
    const nextCursor = cursorValue(page.nextCursor);
    if (nextCursor !== null && currentCursor !== null && nextCursor <= currentCursor) {
      return violation('The recovery cursor did not advance.');
    }
    return {
      candidates: page.candidates.map(candidate),
      rejected: page.rejected.map((value: unknown) => {
        const rejected = object(value);
        return { entryName: text(rejected.entryName, 1024), code: text(rejected.code, 128) };
      }),
      nextCursor,
    };
  };
  const readProject = async (selected: ProjectLocation): Promise<OpenProjectResult> => {
    const location = validateProjectLocation(selected);
    const result = await parseProjectRead(
      await native('read_selected_project', { locationToken: location.token }),
    );
    return { location, ...result };
  };
  return {
    capabilities: DESKTOP_PERSISTENCE_CAPABILITIES,
    readProject,
    async openProject() {
      const selected = await native<unknown>('choose_project_to_open');
      if (selected === null) return null;
      return readProject(nativeLocation(selected));
    },
    async saveProject(input) {
      const location = validateProjectLocation(input.location);
      return saveResult(
        await native(
          'write_project_atomically',
          encodeProjectWrite(
            {
              locationToken: location.token,
              bundleHash: parseProjectContentHash(input.bundleHash),
              expectedFileHash: parseProjectContentHash(input.expectedFileHash),
              conflictPolicy: input.conflictPolicy,
            },
            input.bytes,
          ),
        ),
      );
    },
    async saveProjectAs(input) {
      const selected = await native<unknown>('choose_project_save_target', {
        suggestedName: input.suggestedName,
      });
      if (selected === null) return null;
      const target = object(selected);
      const location = nativeLocation(target.location);
      const existingHash =
        target.existingFileHash === null ? null : parseProjectContentHash(target.existingFileHash);
      if (typeof target.exists !== 'boolean' || target.exists !== (existingHash !== null)) {
        return violation('Inconsistent Save As target metadata.');
      }
      if (existingHash !== null && input.confirmOverwrite === undefined) {
        throw new ProjectPersistenceError(
          'operation-precondition',
          'The selected destination exists without replacement confirmation.',
        );
      }
      if (
        existingHash !== null &&
        !(await input.confirmOverwrite!(
          Object.freeze({
            location: Object.freeze({ ...location }),
            fileHash: existingHash,
          }),
        ))
      )
        return null;
      const result = saveResult(
        await native(
          'write_project_atomically',
          encodeProjectWrite(
            {
              locationToken: location.token,
              bundleHash: parseProjectContentHash(input.bundleHash),
              expectedFileHash: existingHash,
              conflictPolicy:
                existingHash !== null ? 'replace-after-confirmation' : 'fail-if-changed',
            },
            input.bytes,
          ),
        ),
      );
      if (result.location.token !== location.token)
        return violation('Save As returned a different destination.');
      return result;
    },
    listRecoveryPage,
    // Compatibility projection for existing callers. The desktop recovery UI uses
    // listRecoveryPage so rejected entries and additional pages are never hidden.
    async listRecoveryCandidates() {
      return (await listRecoveryPage()).candidates;
    },
    async readRecoveryCandidate(id) {
      const result = await parseProjectRead(
        await native('read_recovery_candidate', { id: validateRecoveryIdentifier(id) }),
      );
      return {
        bytes: result.bytes,
        bundleHash: result.fileHash,
        createdAtEpochMs: result.observedAtEpochMs,
      };
    },
    async writeRecovery(input) {
      const result = object(
        await native(
          'write_recovery_atomically',
          encodeProjectWrite(
            {
              currentRecoveryId:
                input.currentRecoveryId === null
                  ? null
                  : validateRecoveryIdentifier(input.currentRecoveryId),
              displayName: input.displayName,
              sourceDisplayName: input.sourceDisplayName,
              bundleHash: parseProjectContentHash(input.bundleHash),
            },
            input.bytes,
          ),
        ),
      );
      return {
        id: validateRecoveryIdentifier(result.id),
        bundleHash: parseProjectContentHash(result.bundleHash),
        savedAtEpochMs: validatePersistenceTimestamp(result.savedAtEpochMs),
      };
    },
    async discardRecoveryCandidate(id) {
      await native('delete_recovery_candidate', { id: validateRecoveryIdentifier(id) });
    },
    async showProjectLocation(location) {
      await native('show_project_location', {
        locationToken: validateProjectLocation(location).token,
      });
    },
  };
};
