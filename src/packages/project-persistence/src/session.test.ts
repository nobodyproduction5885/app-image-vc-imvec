import { describe, expect, it } from 'vitest';

import {
  ProjectPersistenceError,
  beginPersistenceOperation,
  completeOpenProject,
  completeRecoveryDiscard,
  completeRecoveryWrite,
  completeSaveProject,
  createDocumentSessionState,
  documentSessionIsDirty,
  documentSessionNeedsCloseProtection,
  failPersistenceOperation,
  parseProjectContentHash,
  recordExternalModification,
  setCurrentBundleHash,
  validateProjectBytes,
  validateProjectLocation,
  type DocumentSessionState,
  type ProjectContentHash,
  type ProjectLocation,
} from './index.js';

const hash = (character: string): ProjectContentHash =>
  parseProjectContentHash(`sha256:${character.repeat(64)}`);
const location = (token = 'location-a', displayName = 'project.imagevc'): ProjectLocation => ({
  token,
  displayName,
  displayPath: `C:\\Projects\\${displayName}`,
});
const openSession = (
  fileHash: ProjectContentHash = hash('a'),
  target: ProjectLocation = location(),
): DocumentSessionState => {
  const begun = beginPersistenceOperation(createDocumentSessionState(), 'open');
  return completeOpenProject(begun.state, begun.capture, {
    location: target,
    fileHash,
    validatedBundleHash: fileHash,
    observedAtEpochMs: 10,
  }).state;
};
const receipt = (character = 'b', target = location()) => ({
  location: target,
  fileHash: hash(character),
  savedAtEpochMs: 30,
});

describe('project persistence contracts', () => {
  it('accepts only canonical lowercase SHA-256 project hashes', () => {
    expect(hash('a')).toBe(`sha256:${'a'.repeat(64)}`);
    expect(() => parseProjectContentHash(`sha256:${'A'.repeat(64)}`)).toThrowError(
      ProjectPersistenceError,
    );
    expect(() => parseProjectContentHash('sha256:short')).toThrowError(ProjectPersistenceError);
  });
  it('defensively copies bounded project bytes', () => {
    const input = Uint8Array.from([1, 2, 3]);
    const output = validateProjectBytes(input);
    input[0] = 9;
    expect([...output]).toEqual([1, 2, 3]);
    expect(() => validateProjectBytes(new Uint8Array())).toThrowError(ProjectPersistenceError);
  });
  it('normalizes display names without changing opaque location tokens or paths', () => {
    expect(
      validateProjectLocation({
        token: 'opaque-token',
        displayName: '  Example.imagevc  ',
        displayPath: 'C:\\Projects\\ Example.imagevc ',
      }),
    ).toEqual({
      token: 'opaque-token',
      displayName: 'Example.imagevc',
      displayPath: 'C:\\Projects\\ Example.imagevc ',
    });
  });
});

describe('document session state', () => {
  it('treats an unpersisted serialized project as dirty', () => {
    const state = createDocumentSessionState(hash('a'));
    expect(documentSessionIsDirty(state)).toBe(true);
    expect(documentSessionNeedsCloseProtection(state)).toBe(true);
  });
  it('opens only a fully validated bundle and starts a clean owned session', () => {
    const state = openSession();
    expect(state.location).toEqual(location());
    expect(state.currentBundleHash).toBe(hash('a'));
    expect(state.persistedBundleHash).toBe(hash('a'));
    expect(state.observedFileHash).toBe(hash('a'));
    expect(state.lastObservedAtEpochMs).toBe(10);
    expect(state.lastSavedAtEpochMs).toBeNull();
    expect(documentSessionIsDirty(state)).toBe(false);
  });
  it('rejects an opened file whose validated bundle hash differs', () => {
    const begun = beginPersistenceOperation(createDocumentSessionState(), 'open');
    expect(() =>
      completeOpenProject(begun.state, begun.capture, {
        location: location(),
        fileHash: hash('a'),
        validatedBundleHash: hash('b'),
        observedAtEpochMs: 10,
      }),
    ).toThrowError(ProjectPersistenceError);
  });
  it('remembers successful Save but retains recovery until deletion is acknowledged', () => {
    const recovery = beginPersistenceOperation(
      setCurrentBundleHash(openSession(), hash('b')),
      'write-recovery',
    );
    const recovered = completeRecoveryWrite(recovery.state, recovery.capture, {
      id: 'recovery-1',
      bundleHash: hash('b'),
      savedAtEpochMs: 20,
    });
    const save = beginPersistenceOperation(recovered.state, 'save');
    const completed = completeSaveProject(save.state, save.capture, receipt());
    expect(completed.status).toBe('applied');
    expect(completed.state.persistedBundleHash).toBe(hash('b'));
    expect(completed.state.recoveryId).toBe('recovery-1');
    expect(completed.state.lastSavedAtEpochMs).toBe(30);
    expect(documentSessionIsDirty(completed.state)).toBe(false);
    const discard = beginPersistenceOperation(completed.state, 'discard-recovery');
    expect(completeRecoveryDiscard(discard.state, discard.capture).state.recoveryId).toBeNull();
  });
  it('rejects an adapter result whose bytes do not match the captured bundle', () => {
    const save = beginPersistenceOperation(setCurrentBundleHash(openSession(), hash('b')), 'save');
    expect(() => completeSaveProject(save.state, save.capture, receipt('c'))).toThrowError(
      ProjectPersistenceError,
    );
  });
  it('reconciles persisted B while preserving edited C and the in-flight lease', () => {
    const save = beginPersistenceOperation(setCurrentBundleHash(openSession(), hash('b')), 'save');
    const edited = setCurrentBundleHash(save.state, hash('c'));
    expect(() => beginPersistenceOperation(edited, 'save')).toThrowError(ProjectPersistenceError);
    expect(() => beginPersistenceOperation(edited, 'open')).toThrowError(ProjectPersistenceError);
    const completed = completeSaveProject(edited, save.capture, receipt());
    expect(completed.status).toBe('applied');
    expect(completed.state.currentBundleHash).toBe(hash('c'));
    expect(completed.state.persistedBundleHash).toBe(hash('b'));
    expect(completed.state.observedFileHash).toBe(hash('b'));
    expect(documentSessionIsDirty(completed.state)).toBe(true);
    expect(beginPersistenceOperation(completed.state, 'save').capture.expectedFileHash).toBe(
      hash('b'),
    );
  });
  it('keeps unknown current bytes dirty while serialization is pending', () => {
    const save = beginPersistenceOperation(setCurrentBundleHash(openSession(), hash('b')), 'save');
    const pending = setCurrentBundleHash(save.state, null);
    const completed = completeSaveProject(pending, save.capture, receipt());
    expect(documentSessionIsDirty(completed.state)).toBe(true);
    expect(() => beginPersistenceOperation(completed.state, 'save')).toThrowError(
      ProjectPersistenceError,
    );
  });
  it('preserves the owned path until Save As succeeds, even when editing continues', () => {
    const save = beginPersistenceOperation(
      setCurrentBundleHash(openSession(), hash('b')),
      'save-as',
    );
    expect(save.state.location?.token).toBe('location-a');
    const edited = setCurrentBundleHash(save.state, hash('c'));
    const completed = completeSaveProject(
      edited,
      save.capture,
      receipt('b', location('location-b', 'copy.imagevc')),
    );
    expect(completed.status).toBe('applied');
    expect(completed.state.location?.token).toBe('location-b');
    expect(completed.state.currentBundleHash).toBe(hash('c'));
    expect(completed.state.persistedBundleHash).toBe(hash('b'));
    expect(documentSessionIsDirty(completed.state)).toBe(true);
  });
  it('blocks ordinary Save after an external change and captures explicit replacement', () => {
    const conflicted = recordExternalModification(
      setCurrentBundleHash(openSession(), hash('b')),
      hash('c'),
      50,
    );
    expect(conflicted.externalModification).toEqual({
      locationToken: 'location-a',
      expectedFileHash: hash('a'),
      actualFileHash: hash('c'),
      observedAtEpochMs: 50,
    });
    expect(() => beginPersistenceOperation(conflicted, 'save')).toThrowError(
      ProjectPersistenceError,
    );
    const replacement = beginPersistenceOperation(conflicted, 'replace-external');
    expect(replacement.capture.expectedFileHash).toBe(hash('c'));
    const completed = completeSaveProject(replacement.state, replacement.capture, receipt());
    expect(completed.state.externalModification).toBeNull();
    expect(completed.state.observedFileHash).toBe(hash('b'));
  });
  it('does not erase a later independent disk observation when Save completes', () => {
    const save = beginPersistenceOperation(setCurrentBundleHash(openSession(), hash('b')), 'save');
    const observed = recordExternalModification(save.state, hash('d'), 40);
    const completed = completeSaveProject(observed, save.capture, receipt());
    expect(completed.state.persistedBundleHash).toBe(hash('b'));
    expect(completed.state.observedFileHash).toBe(hash('d'));
    expect(completed.state.externalModification?.expectedFileHash).toBe(hash('b'));
    expect(() => beginPersistenceOperation(completed.state, 'save')).toThrowError(
      ProjectPersistenceError,
    );
  });
  it('releases failed write leases after later edits without mutating disk knowledge', () => {
    const save = beginPersistenceOperation(setCurrentBundleHash(openSession(), hash('b')), 'save');
    const failed = failPersistenceOperation(
      setCurrentBundleHash(save.state, hash('c')),
      save.capture,
    );
    expect(failed.status).toBe('applied');
    expect(failed.state.currentBundleHash).toBe(hash('c'));
    expect(failed.state.persistedBundleHash).toBe(hash('a'));
    expect(failed.state.activeOperation).toBeNull();
  });
  it('rejects stale Open replacement but releases its completed read lease', () => {
    const open = beginPersistenceOperation(openSession(), 'open');
    const result = completeOpenProject(setCurrentBundleHash(open.state, hash('c')), open.capture, {
      location: location('other'),
      fileHash: hash('b'),
      validatedBundleHash: hash('b'),
      observedAtEpochMs: 30,
    });
    expect(result.status).toBe('stale');
    expect(result.state.currentBundleHash).toBe(hash('c'));
    expect(result.state.location?.token).toBe('location-a');
    expect(result.state.activeOperation).toBeNull();
  });
  it('rejects replay and captures from another session with equal counters', () => {
    const first = beginPersistenceOperation(setCurrentBundleHash(openSession(), hash('b')), 'save');
    const second = beginPersistenceOperation(
      setCurrentBundleHash(openSession(), hash('b')),
      'save',
    );
    expect(completeSaveProject(second.state, first.capture, receipt()).status).toBe('stale');
    const saved = completeSaveProject(first.state, first.capture, receipt());
    expect(completeSaveProject(saved.state, first.capture, receipt()).status).toBe('stale');
  });
  it('serializes recovery writes and retains their receipt across later edits', () => {
    const recovery = beginPersistenceOperation(
      setCurrentBundleHash(openSession(), hash('b')),
      'write-recovery',
    );
    expect(() => beginPersistenceOperation(recovery.state, 'save')).toThrowError(
      ProjectPersistenceError,
    );
    const completed = completeRecoveryWrite(
      setCurrentBundleHash(recovery.state, hash('c')),
      recovery.capture,
      {
        id: 'recovery-1',
        bundleHash: hash('b'),
        savedAtEpochMs: 20,
      },
    );
    expect(completed.status).toBe('applied');
    expect(completed.state.recoveryId).toBe('recovery-1');
    expect(completed.state.currentBundleHash).toBe(hash('c'));
    const discard = beginPersistenceOperation(completed.state, 'discard-recovery');
    expect(completeRecoveryDiscard(discard.state, discard.capture).state.recoveryId).toBeNull();
  });
});
