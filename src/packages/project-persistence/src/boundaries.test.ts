import { describe, expect, it } from 'vitest';

import {
  MAX_PERSISTED_PROJECT_BYTES,
  ProjectPersistenceError,
  beginPersistenceOperation,
  completeOpenProject,
  completeRecoveryDiscard,
  completeRecoveryWrite,
  completeSaveProject,
  createDocumentSessionState,
  documentSessionNeedsCloseProtection,
  failPersistenceOperation,
  parseProjectContentHash,
  recordExternalModification,
  setCurrentBundleHash,
  validatePersistenceTimestamp,
  validateProjectBytes,
  validateProjectLocation,
  validateRecoveryIdentifier,
  type ProjectLocation,
} from './index.js';

const hash = parseProjectContentHash(`sha256:${'a'.repeat(64)}`);
const location: ProjectLocation = {
  token: 'opaque',
  displayName: 'Project.imagevc',
  displayPath: null,
};
const opened = { location, fileHash: hash, validatedBundleHash: hash, observedAtEpochMs: 0 };
const receipt = { location, fileHash: hash, savedAtEpochMs: 1 };
const recovery = { id: 'record', bundleHash: hash, savedAtEpochMs: 1 };

describe('untrusted persistence metadata boundaries', () => {
  it.each([null, 4, '', ' ', 'x\0y', 'x'.repeat(4097)])(
    'rejects an invalid location token: %s',
    (token) => {
      expect(() => validateProjectLocation({ ...location, token } as ProjectLocation)).toThrow(
        ProjectPersistenceError,
      );
    },
  );
  it('enforces independent name and display-path limits', () => {
    expect(validateProjectLocation(location).displayPath).toBeNull();
    expect(() => validateProjectLocation({ ...location, displayName: 'x'.repeat(513) })).toThrow(
      ProjectPersistenceError,
    );
    expect(() => validateProjectLocation({ ...location, displayPath: 'x'.repeat(32769) })).toThrow(
      ProjectPersistenceError,
    );
    expect(() => validateProjectLocation({ ...location, displayPath: '\0' })).toThrow(
      ProjectPersistenceError,
    );
  });
  it.each([null, '', ' ', 'x\0y', 'x'.repeat(257)])(
    'rejects invalid recovery identifiers: %s',
    (id) => {
      expect(() => validateRecoveryIdentifier(id)).toThrow(ProjectPersistenceError);
    },
  );
  it.each(['0', null, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects unsafe timestamp %s',
    (value) => {
      expect(() => validatePersistenceTimestamp(value)).toThrow(ProjectPersistenceError);
    },
  );
  it('accepts zero and maximum safe timestamps without rounding', () => {
    expect(validatePersistenceTimestamp(0)).toBe(0);
    expect(validatePersistenceTimestamp(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });
  it('rejects non-binary and oversized payloads before making defensive copies', () => {
    expect(() => validateProjectBytes([1] as unknown as Uint8Array)).toThrow(
      ProjectPersistenceError,
    );
    expect(() => validateProjectBytes(new Uint8Array(MAX_PERSISTED_PROJECT_BYTES + 1))).toThrow(
      ProjectPersistenceError,
    );
    expect(() => parseProjectContentHash(null)).toThrow(ProjectPersistenceError);
  });
});

describe('document operation lease boundaries', () => {
  it('requires a serialized project, an owned path, and a real conflict for overwrite', () => {
    const empty = createDocumentSessionState();
    expect(documentSessionNeedsCloseProtection(empty)).toBe(false);
    expect(() => beginPersistenceOperation(empty, 'save-as')).toThrow(ProjectPersistenceError);
    const serialized = createDocumentSessionState(hash);
    expect(() => beginPersistenceOperation(serialized, 'save')).toThrow(ProjectPersistenceError);
    expect(() => beginPersistenceOperation(serialized, 'discard-recovery')).toThrow(
      ProjectPersistenceError,
    );
    expect(() => recordExternalModification(serialized, hash, 0)).toThrow(ProjectPersistenceError);
    const open = beginPersistenceOperation(empty, 'open');
    const owned = completeOpenProject(open.state, open.capture, opened).state;
    expect(() => beginPersistenceOperation(owned, 'replace-external')).toThrow(
      ProjectPersistenceError,
    );
    expect(documentSessionNeedsCloseProtection({ ...owned, recoveryId: 'retained' })).toBe(true);
    expect(setCurrentBundleHash(owned, hash)).toBe(owned);
    expect(recordExternalModification(owned, hash, 1).externalModification).toBeNull();
  });
  it('protects an outstanding read and refuses counter exhaustion', () => {
    const empty = createDocumentSessionState();
    const open = beginPersistenceOperation(empty, 'open');
    expect(documentSessionNeedsCloseProtection(open.state)).toBe(true);
    expect(() =>
      beginPersistenceOperation({ ...empty, nextOperationId: Number.MAX_SAFE_INTEGER }, 'open'),
    ).toThrow(ProjectPersistenceError);
    expect(() => setCurrentBundleHash({ ...empty, generation: -1 }, hash)).toThrow(
      ProjectPersistenceError,
    );
  });
  it('rejects a receipt delivered to the wrong operation without changing its lease', () => {
    const open = beginPersistenceOperation(createDocumentSessionState(hash), 'open');
    expect(() => completeSaveProject(open.state, open.capture, receipt)).toThrow(
      ProjectPersistenceError,
    );
    expect(() => completeRecoveryWrite(open.state, open.capture, recovery)).toThrow(
      ProjectPersistenceError,
    );
    expect(() => completeRecoveryDiscard(open.state, open.capture)).toThrow(
      ProjectPersistenceError,
    );
    const save = beginPersistenceOperation(createDocumentSessionState(hash), 'save-as');
    expect(() => completeOpenProject(save.state, save.capture, opened)).toThrow(
      ProjectPersistenceError,
    );
    const write = beginPersistenceOperation(createDocumentSessionState(hash), 'write-recovery');
    expect(() =>
      completeRecoveryWrite(write.state, write.capture, {
        ...recovery,
        bundleHash: parseProjectContentHash(`sha256:${'b'.repeat(64)}`),
      }),
    ).toThrow(ProjectPersistenceError);
  });
  it('ignores late old-session receipts, including recovery deletion and failures', () => {
    const previous = beginPersistenceOperation(createDocumentSessionState(hash), 'write-recovery');
    const current = createDocumentSessionState(hash);
    expect(completeOpenProject(current, previous.capture, opened)).toEqual({
      status: 'stale',
      state: current,
    });
    expect(completeRecoveryWrite(current, previous.capture, recovery)).toEqual({
      status: 'stale',
      state: current,
    });
    expect(completeRecoveryDiscard(current, previous.capture)).toEqual({
      status: 'stale',
      state: current,
    });
    expect(failPersistenceOperation(current, previous.capture)).toEqual({
      status: 'stale',
      state: current,
    });
  });
});
