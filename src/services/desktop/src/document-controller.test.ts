import { afterEach, describe, expect, it, vi } from 'vitest';
import { documentSessionIsDirty } from '@imagevc/project-persistence';

import {
  commitVerifiedImageRevision,
  createVerifiedImageBranch,
} from '../../../packages/editor-ui/src/verified-editor-model';
import { deferred, fixture, location } from '../test/document-fixtures';
import { DesktopDocumentController, desktopDocumentTitle } from './document-controller';
import { hashProjectBytes } from './ipc-codec';
import { NativePersistenceError } from './tauri-adapter';

const controllers: DesktopDocumentController[] = [];
const setup = async (delay?: number) => {
  const result = await fixture(delay);
  controllers.push(result.controller);
  return result;
};
afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.connect(null));
  vi.useRealTimers();
});
const dirty = (controller: DesktopDocumentController) =>
  documentSessionIsDirty(controller.getSnapshot().session);
const edit = async (f: Awaited<ReturnType<typeof fixture>>, brightness = 120) => {
  f.change({ workingEdits: { ...f.input().workingEdits, brightness } });
  await f.settled();
};

describe('desktop document ownership and captured saves', () => {
  it('tracks all portable history and branch changes independently of clean working edits', async () => {
    const f = await setup();
    expect(desktopDocumentTitle(f.controller.getSnapshot())).toBe('* fixture.png — ImageVC');
    expect(await f.controller.save()).toBe(true);
    expect(dirty(f.controller)).toBe(false);
    const repository = await commitVerifiedImageRevision(
      f.input().repository,
      { ...f.input().workingEdits, brightness: 120 },
      'Version',
      1_700_000_001_000,
    );
    f.change({ repository, workingEdits: { ...f.input().workingEdits, brightness: 120 } });
    await f.settled();
    expect(dirty(f.controller)).toBe(true);
    expect(await f.controller.requestClose()).toBe(false);
    expect(f.ask).toHaveBeenCalledOnce();
    await f.controller.save();
    f.change({ repository: createVerifiedImageBranch(repository, 'variant') });
    await f.settled();
    expect(dirty(f.controller)).toBe(true);
    expect(f.adapter.saveProject).toHaveBeenCalledOnce();
  });
  it('saves captured B while current C remains dirty and recovery is retained', async () => {
    const f = await setup();
    await f.controller.save();
    await edit(f);
    await f.controller.writeRecovery();
    const pending = deferred<Awaited<ReturnType<typeof f.adapter.saveProject>>>();
    f.adapter.saveProject.mockReturnValueOnce(pending.promise);
    const saving = f.controller.save();
    await vi.waitFor(() => expect(f.adapter.saveProject).toHaveBeenCalledOnce());
    const hashB = f.adapter.saveProject.mock.calls[0]![0].bundleHash;
    await edit(f, 130);
    pending.resolve({ location, fileHash: hashB, savedAtEpochMs: 31 });
    expect(await saving).toBe(true);
    expect(f.controller.getSnapshot().session.persistedBundleHash).toBe(hashB);
    expect(dirty(f.controller)).toBe(true);
    expect(f.controller.getSnapshot().session.recoveryId).toBe('recovery-1');
    expect(f.adapter.discardRecoveryCandidate).not.toHaveBeenCalled();
    expect(f.controller.getSnapshot().message).toContain('Newer changes');
  });
  it('retains pending serialization while a captured save completes', async () => {
    const f = await setup();
    const pending = deferred<Uint8Array>();
    const savingReceipt = deferred<Awaited<ReturnType<typeof f.adapter.saveProjectAs>>>();
    f.adapter.saveProjectAs.mockReturnValueOnce(savingReceipt.promise);
    const saving = f.controller.save();
    await vi.waitFor(() => expect(f.adapter.saveProjectAs).toHaveBeenCalledOnce());
    f.setSnapshot({ ...f.snapshot()!, identity: {}, serialize: () => pending.promise });
    savingReceipt.resolve({
      location,
      fileHash: await hashProjectBytes(f.bytes),
      savedAtEpochMs: 31,
    });
    expect(await saving).toBe(true);
    expect(f.controller.getSnapshot().session.bundleHashPending).toBe(true);
    expect(dirty(f.controller)).toBe(true);
    pending.resolve(f.bytes);
    await f.settled();
  });
  it('does not apply a write receipt to a replacement document', async () => {
    const f = await setup();
    const pending = deferred<Awaited<ReturnType<typeof f.adapter.saveProjectAs>>>();
    f.adapter.saveProjectAs.mockReturnValueOnce(pending.promise);
    const saving = f.controller.save();
    await vi.waitFor(() => expect(f.adapter.saveProjectAs).toHaveBeenCalledOnce());
    f.change({ sourceName: 'other.png' }, true);
    pending.resolve({ location, fileHash: await hashProjectBytes(f.bytes), savedAtEpochMs: 31 });
    expect(await saving).toBe(false);
    expect(f.controller.getSnapshot().session.location).toBeNull();
    expect(f.controller.getSnapshot().name).toBe('other.png');
  });
  it('serializes host operations and keeps cancelled Save As unowned', async () => {
    const f = await setup();
    const pending = deferred<null>();
    f.adapter.saveProjectAs.mockImplementationOnce(async () => pending.promise as never);
    const saving = f.controller.save(true);
    expect(await f.controller.open()).toBe(false);
    pending.resolve(null);
    expect(await saving).toBe(false);
    expect(dirty(f.controller)).toBe(true);
    expect(f.controller.getSnapshot().session.location).toBeNull();
    expect(f.controller.getSnapshot().session.activeOperation).toBeNull();
  });
  it('awaits target-specific overwrite approval and invalidates it on document replacement', async () => {
    const f = await setup();
    const answer = deferred<'replace'>();
    f.ask.mockReturnValueOnce(answer.promise);
    f.adapter.saveProjectAs.mockImplementationOnce(async (value) => {
      expect(
        await value.confirmOverwrite!({ location, fileHash: await hashProjectBytes(f.bytes) }),
      ).toBe(false);
      return null as never;
    });
    const saving = f.controller.save(true);
    await vi.waitFor(() => expect(f.ask).toHaveBeenCalledOnce());
    expect(f.ask.mock.calls[0]?.[0]).toBeDefined();
    f.change({}, true);
    answer.resolve('replace');
    expect(await saving).toBe(false);
  });
  it('keeps uncertain writes protected until inspection or Save As', async () => {
    const f = await setup();
    await f.controller.save();
    await edit(f);
    f.adapter.saveProject.mockRejectedValueOnce(new Error('Final verification failed'));
    expect(await f.controller.save()).toBe(false);
    expect(f.controller.getSnapshot().uncertain).toBe(true);
    expect(await f.controller.save()).toBe(false);
    expect(await f.controller.requestClose()).toBe(false);
    expect(await f.controller.inspect()).toBe(true);
    expect(f.controller.getSnapshot().uncertain).toBe(false);
    expect(await f.controller.save(true)).toBe(true);
  });
  it('does not lose acknowledged ownership when recovery deletion fails after save', async () => {
    const f = await setup();
    await f.controller.writeRecovery();
    f.adapter.discardRecoveryCandidate.mockRejectedValueOnce(new Error('Recovery is busy'));
    expect(await f.controller.save()).toBe(false);
    expect(dirty(f.controller)).toBe(false);
    expect(f.controller.getSnapshot().session.recoveryId).toBe('recovery-1');
    expect(f.controller.getSnapshot().uncertain).toBe(false);
    expect(f.controller.getSnapshot().message).toContain('cleanup was not acknowledged');
  });
  it('rejects empty/busy/replaced capture and reports serialization errors', async () => {
    const f = await setup();
    f.setBusy(true);
    expect(await f.controller.save()).toBe(false);
    f.setBusy(false);
    f.setSnapshot(null);
    expect(await f.controller.save()).toBe(false);
    f.setSnapshot({
      identity: {},
      documentGeneration: 3,
      sourceName: 'bad',
      serialize: async () => {
        throw new Error('Invalid bundle');
      },
    });
    expect(await f.controller.save()).toBe(false);
    expect(f.controller.getSnapshot().message).toBe('Invalid bundle');
    f.controller.reportError(null);
    expect(f.controller.getSnapshot().errorCode).toBe('operation-failed');
  });
});

describe('validated Open and conflict decisions', () => {
  it('validates a complete portable bundle before asking to replace and owns only the opened location', async () => {
    const f = await setup();
    f.ask.mockResolvedValueOnce('discard');
    expect(await f.controller.open()).toBe(true);
    await f.settled();
    expect(f.applied).toHaveBeenCalledOnce();
    expect(f.controller.getSnapshot().session.location).toEqual(location);
    expect(dirty(f.controller)).toBe(false);
    expect(await f.controller.showLocation()).toBe(true);
    expect(f.adapter.showProjectLocation).toHaveBeenCalledWith(location);
    f.selectImage.mockClear();
    f.controller.selectImage();
    expect(f.selectImage).toHaveBeenCalledOnce();
    expect(await f.controller.exportPng()).toBe(true);
    expect(f.exportPng).toHaveBeenCalledOnce();
  });
  it.each(['corrupt', 'wrong-receipt', 'cancel'] as const)(
    'leaves the editor untouched on %s Open',
    async (mode) => {
      const f = await setup();
      const original = f.snapshot();
      f.setOpened(
        mode === 'cancel'
          ? null
          : {
              location,
              bytes: mode === 'corrupt' ? Uint8Array.of(1, 2) : f.bytes,
              fileHash: await hashProjectBytes(Uint8Array.of(1, 2)),
              observedAtEpochMs: 21,
            },
      );
      expect(await f.controller.open()).toBe(false);
      expect(f.snapshot()).toBe(original);
      expect(f.ask).not.toHaveBeenCalled();
      expect(f.applied).not.toHaveBeenCalled();
      expect(f.controller.getSnapshot().session.activeOperation).toBeNull();
    },
  );
  it('rejects an Open that finishes after an edit or editor operation starts', async () => {
    const f = await setup();
    const pending = deferred<Awaited<ReturnType<typeof f.adapter.openProject>>>();
    f.adapter.openProject.mockReturnValueOnce(pending.promise);
    const opening = f.controller.open();
    await vi.waitFor(() => expect(f.adapter.openProject).toHaveBeenCalledOnce());
    await edit(f);
    pending.resolve({
      location,
      bytes: f.bytes,
      fileHash: await hashProjectBytes(f.bytes),
      observedAtEpochMs: 22,
    });
    expect(await opening).toBe(false);
    expect(f.applied).not.toHaveBeenCalled();
    f.setBusy(true);
    expect(await f.controller.open()).toBe(false);
    expect(await f.controller.exportPng()).toBe(false);
    f.controller.selectImage();
    expect(f.selectImage).not.toHaveBeenCalled();
  });
  it('requires an awaited unsaved decision and preserves state on cancellation', async () => {
    const f = await setup();
    expect(await f.controller.open()).toBe(false);
    expect(f.applied).not.toHaveBeenCalled();
    f.ask.mockResolvedValueOnce('save');
    expect(await f.controller.open()).toBe(true);
    expect(f.adapter.saveProjectAs).toHaveBeenCalledOnce();
  });
  it('detects external modification, rejects normal Save, and binds confirmed replacement to its observed hash', async () => {
    const f = await setup();
    await f.controller.save();
    await edit(f);
    const changedBytes = await f.snapshot()!.serialize();
    const externalHash = await hashProjectBytes(changedBytes);
    f.setOpened({ location, bytes: changedBytes, fileHash: externalHash, observedAtEpochMs: 40 });
    f.adapter.saveProject.mockRejectedValueOnce(
      new NativePersistenceError('external-modification', 'Changed'),
    );
    expect(await f.controller.save()).toBe(false);
    expect(f.controller.getSnapshot().session.externalModification?.actualFileHash).toBe(
      externalHash,
    );
    expect(await f.controller.save()).toBe(false);
    expect(await f.controller.replaceExternal()).toBe(false);
    f.ask.mockResolvedValueOnce('replace');
    expect(await f.controller.replaceExternal()).toBe(true);
    expect(f.adapter.saveProject.mock.calls.at(-1)![0]).toMatchObject({
      expectedFileHash: externalHash,
      conflictPolicy: 'replace-after-confirmation',
    });
    expect(f.controller.getSnapshot().session.externalModification).toBeNull();
  });
  it('refuses a confirmed external replacement after editor identity changes while awaiting consent', async () => {
    const f = await setup();
    expect(await f.controller.save()).toBe(true);
    await edit(f, 125);
    const externalBytes = await f.snapshot()!.serialize();
    const externalHash = await hashProjectBytes(externalBytes);
    f.setOpened({ location, bytes: externalBytes, fileHash: externalHash, observedAtEpochMs: 40 });
    f.adapter.saveProject.mockRejectedValueOnce(
      new NativePersistenceError('external-modification', 'Changed'),
    );
    expect(await f.controller.save()).toBe(false);
    expect(f.controller.getSnapshot().session.externalModification?.actualFileHash).toBe(
      externalHash,
    );

    const pending = deferred<'replace'>();
    f.ask.mockReturnValueOnce(pending.promise);
    f.adapter.saveProject.mockClear();
    const replacing = f.controller.replaceExternal();
    await vi.waitFor(() => expect(f.ask).toHaveBeenCalledOnce());
    // A fresh, unsaved editor identity invalidates even an affirmative decision.
    // The safe refusal happens *before* the native atomic writer is invoked.
    await edit(f, 130);
    pending.resolve('replace');

    expect(await replacing).toBe(false);
    expect(f.adapter.saveProject).not.toHaveBeenCalled();
    expect(f.controller.getSnapshot().session.externalModification?.actualFileHash).toBe(
      externalHash,
    );
    expect(dirty(f.controller)).toBe(true);
  });
  it('reopens the owned location without a picker and handles inspection failures or stale reads', async () => {
    const f = await setup();
    expect(await f.controller.reopen()).toBe(false);
    expect(await f.controller.inspect()).toBe(false);
    expect(await f.controller.showLocation()).toBe(false);
    expect(await f.controller.replaceExternal()).toBe(false);
    await f.controller.save();
    expect(await f.controller.reopen()).toBe(true);
    expect(f.adapter.openProject).not.toHaveBeenCalled();
    await f.settled();
    f.adapter.readProject.mockRejectedValueOnce(new Error('File missing'));
    expect(await f.controller.inspect()).toBe(false);
    expect(f.controller.getSnapshot().uncertain).toBe(true);
    const pending = deferred<Awaited<ReturnType<typeof f.adapter.readProject>>>();
    f.adapter.readProject.mockReturnValueOnce(pending.promise);
    const inspection = f.controller.inspect();
    await vi.waitFor(() => expect(f.adapter.readProject).toHaveBeenCalledTimes(3));
    f.change({}, true);
    pending.reject(new Error('Old read failed'));
    expect(await inspection).toBe(false);
    expect(f.controller.getSnapshot().uncertain).toBe(false);
  });
});

describe('awaited close and recovery', () => {
  it.each(['save', 'discard', 'cancel'] as const)(
    'awaits %s before closing an unsaved project',
    async (answer) => {
      const f = await setup();
      const decision = deferred<typeof answer>();
      f.ask.mockReturnValueOnce(decision.promise);
      const closing = f.controller.requestClose();
      await vi.waitFor(() => expect(f.ask).toHaveBeenCalledOnce());
      expect(f.controller.getSnapshot().busy).toBe(true);
      decision.resolve(answer);
      expect(await closing).toBe(answer !== 'cancel');
      expect(f.adapter.saveProjectAs).toHaveBeenCalledTimes(answer === 'save' ? 1 : 0);
    },
  );
  it('waits for an active save before closing a now-clean project', async () => {
    const f = await setup();
    const pending = deferred<Awaited<ReturnType<typeof f.adapter.saveProjectAs>>>();
    f.adapter.saveProjectAs.mockReturnValueOnce(pending.promise);
    const saving = f.controller.save();
    const closing = f.controller.requestClose();
    await vi.waitFor(() => expect(f.adapter.saveProjectAs).toHaveBeenCalledOnce());
    expect(f.ask).not.toHaveBeenCalled();
    pending.resolve({ location, fileHash: await hashProjectBytes(f.bytes), savedAtEpochMs: 30 });
    expect(await saving).toBe(true);
    expect(await closing).toBe(true);
  });
  it('does not close if work changes during the decision, save, or recovery cleanup', async () => {
    const f = await setup();
    const decision = deferred<'discard'>();
    f.ask.mockReturnValueOnce(decision.promise);
    const closing = f.controller.requestClose();
    await vi.waitFor(() => expect(f.ask).toHaveBeenCalledOnce());
    await edit(f);
    decision.resolve('discard');
    expect(await closing).toBe(false);
    await f.controller.writeRecovery();
    const cleanup = deferred<void>();
    f.adapter.discardRecoveryCandidate.mockReturnValueOnce(cleanup.promise);
    f.ask.mockResolvedValueOnce('discard');
    const next = f.controller.requestClose();
    await vi.waitFor(() => expect(f.adapter.discardRecoveryCandidate).toHaveBeenCalledOnce());
    await edit(f, 140);
    cleanup.resolve();
    expect(await next).toBe(false);
    expect(dirty(f.controller)).toBe(true);
  });
  it('keeps failed or cancelled Save-on-close open and refuses a busy editor', async () => {
    const f = await setup();
    f.setBusy(true);
    expect(await f.controller.requestClose()).toBe(false);
    f.setBusy(false);
    f.ask.mockResolvedValueOnce('save');
    f.adapter.saveProjectAs.mockRejectedValueOnce(new Error('Disk unavailable'));
    expect(await f.controller.requestClose()).toBe(false);
    f.ask.mockResolvedValueOnce('save-as');
    f.adapter.saveProjectAs.mockResolvedValueOnce(null as never);
    expect(await f.controller.requestClose()).toBe(false);
  });
  it('passes the current recovery identity when a newer edit rotates recovery', async () => {
    const f = await setup();
    f.adapter.writeRecovery
      .mockImplementationOnce(async (value) => ({
        id: 'recovery-1',
        bundleHash: value.bundleHash,
        savedAtEpochMs: 30,
      }))
      .mockImplementationOnce(async (value) => ({
        id: 'recovery-2',
        bundleHash: value.bundleHash,
        savedAtEpochMs: 31,
      }));

    expect(await f.controller.writeRecovery()).toBe(true);
    expect(f.adapter.writeRecovery.mock.calls[0]![0].currentRecoveryId).toBeNull();
    await edit(f, 130);
    expect(await f.controller.writeRecovery()).toBe(true);
    expect(f.adapter.writeRecovery.mock.calls[1]![0].currentRecoveryId).toBe('recovery-1');
    expect(f.controller.getSnapshot().session.recoveryId).toBe('recovery-2');
  });

  it('writes recovery for captured data, keeps it on failure, and requires acknowledged discard', async () => {
    const f = await setup();
    expect(await f.controller.writeRecovery()).toBe(true);
    expect(f.controller.getSnapshot().session.recoveryId).toBe('recovery-1');
    f.adapter.writeRecovery.mockRejectedValueOnce(new Error('Recovery write failed'));
    expect(await f.controller.writeRecovery()).toBe(false);
    expect(f.controller.getSnapshot().session.recoveryId).toBe('recovery-1');
    await f.controller.refreshRecovery();
    expect(await f.controller.discardRecovery('unknown')).toBe(false);
    expect(await f.controller.discardRecovery('recovery-1')).toBe(false);
    f.ask.mockResolvedValueOnce('discard');
    f.adapter.discardRecoveryCandidate.mockRejectedValueOnce(new Error('Still busy'));
    expect(await f.controller.discardRecovery('recovery-1')).toBe(false);
    expect(f.controller.getSnapshot().session.recoveryId).toBe('recovery-1');
    f.ask.mockResolvedValueOnce('discard');
    expect(await f.controller.discardRecovery('recovery-1')).toBe(true);
    expect(f.controller.getSnapshot().session.recoveryId).toBeNull();
    expect(dirty(f.controller)).toBe(true);
  });
  it('paginates without losing rejected records and reviews before restoring as unowned', async () => {
    const f = await setup();
    f.adapter.listRecoveryPage.mockResolvedValueOnce({
      candidates: [f.candidate],
      rejected: [],
      nextCursor: 'page-two',
    });
    expect(await f.controller.refreshRecovery(false)).toBe(true);
    expect(f.controller.getSnapshot().recoveryOpen).toBe(true);
    expect(await f.controller.previousRecoveryPage()).toBe(false);
    expect(await f.controller.nextRecoveryPage()).toBe(true);
    expect(f.adapter.listRecoveryPage).toHaveBeenLastCalledWith('page-two');
    expect(await f.controller.nextRecoveryPage()).toBe(false);
    expect(await f.controller.previousRecoveryPage()).toBe(true);
    expect(await f.controller.restoreRecovery()).toBe(false);
    expect(await f.controller.reviewRecovery('missing')).toBe(false);
    expect(await f.controller.reviewRecovery('recovery-1')).toBe(true);
    expect(f.controller.getSnapshot().review).toMatchObject({
      revisionCount: 1,
      branches: ['main'],
      hasPendingWork: false,
    });
    expect(await f.controller.restoreRecovery()).toBe(false);
    f.ask.mockResolvedValueOnce('discard');
    expect(await f.controller.restoreRecovery()).toBe(true);
    await f.settled();
    expect(f.controller.getSnapshot().session.location).toBeNull();
    expect(f.controller.getSnapshot().session.recoveryId).toBe('recovery-1');
    expect(dirty(f.controller)).toBe(true);
    await f.controller.save();
    expect(f.adapter.saveProjectAs).toHaveBeenCalledOnce();
    expect(f.adapter.discardRecoveryCandidate).toHaveBeenCalledWith('recovery-1');
    f.controller.hideRecovery();
    expect(f.controller.getSnapshot().recoveryOpen).toBe(false);
  });
  it.each(['hash', 'size', 'time', 'bytes'] as const)(
    'rejects %s changes in recovery without replacing or deleting',
    async (change) => {
      const f = await setup();
      await f.controller.refreshRecovery();
      f.adapter.readRecoveryCandidate.mockResolvedValueOnce({
        bytes:
          change === 'size'
            ? Uint8Array.of(1)
            : change === 'bytes'
              ? Uint8Array.from(f.bytes, (b, i) => (i ? b : b + 1))
              : f.bytes,
        bundleHash:
          change === 'hash' ? await hashProjectBytes(Uint8Array.of(1)) : f.candidate.bundleHash,
        createdAtEpochMs: change === 'time' ? 21 : 20,
      });
      expect(await f.controller.reviewRecovery('recovery-1')).toBe(false);
      expect(f.controller.getSnapshot().review).toBeNull();
      expect(f.applied).not.toHaveBeenCalled();
      expect(f.adapter.discardRecoveryCandidate).not.toHaveBeenCalled();
    },
  );
  it('deletes a listed noncurrent recovery only after confirmation', async () => {
    const f = await setup();
    await f.controller.refreshRecovery();
    await f.controller.reviewRecovery('recovery-1');
    f.ask.mockResolvedValueOnce('discard');
    expect(await f.controller.discardRecovery('recovery-1')).toBe(true);
    expect(f.controller.getSnapshot().review).toBeNull();
    expect(f.controller.getSnapshot().recovery.candidates).toEqual([]);
    expect(f.applied).not.toHaveBeenCalled();
  });
  it('debounces recovery and does not retry a failed identity automatically', async () => {
    const f = await setup();
    vi.useFakeTimers();
    await edit(f);
    f.adapter.writeRecovery.mockRejectedValueOnce(new Error('Full'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.adapter.writeRecovery).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.adapter.writeRecovery).toHaveBeenCalledOnce();
    expect(f.controller.getSnapshot().session.activeOperation).toBeNull();
  });
});
