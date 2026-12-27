import { describe, expect, it, vi } from 'vitest';
import { ProjectPersistenceError, parseProjectContentHash } from '@imagevc/project-persistence';

import {
  createTauriProjectPersistenceAdapter,
  NativePersistenceError,
  type InvokeCommand,
} from './tauri-adapter';

const hash = parseProjectContentHash(`sha256:${'a'.repeat(64)}`);
const location = { token: 'opaque', displayName: 'Project.imagevc', displayPath: null };
const candidate = {
  id: 'recovery-1',
  displayName: 'Project',
  sourceDisplayName: 'image.png',
  bundleHash: hash,
  byteLength: 1,
  createdAtEpochMs: 0,
};
const adapterReturning = (value: unknown) =>
  createTauriProjectPersistenceAdapter((async () => value) as InvokeCommand);
const save = {
  suggestedName: 'Project.imagevc',
  bytes: Uint8Array.of(1),
  bundleHash: hash,
};

describe('native adapter validation and cancellation', () => {
  it.each([
    [],
    1,
    { token: '', displayName: 'Project', displayPath: null },
    { ...location, displayPath: 3 },
  ])('rejects malformed native location metadata', async (value) => {
    await expect(adapterReturning(value).openProject()).rejects.toThrow(ProjectPersistenceError);
  });
  it.each([
    { candidates: null, rejected: [], nextCursor: null },
    { candidates: [], rejected: null, nextCursor: null },
    { candidates: Array.from({ length: 257 }, () => candidate), rejected: [], nextCursor: null },
    { candidates: [{ ...candidate, byteLength: 0 }], rejected: [], nextCursor: null },
    { candidates: [{ ...candidate, byteLength: '1' }], rejected: [], nextCursor: null },
    { candidates: [{ ...candidate, byteLength: 134217729 }], rejected: [], nextCursor: null },
    { candidates: [], rejected: [], nextCursor: '../other' },
    { candidates: [], rejected: [{ entryName: '\0', code: 'invalid' }], nextCursor: null },
  ])('rejects unsafe recovery pages without projecting a partial success', async (value) => {
    await expect(adapterReturning(value).listRecoveryPage()).rejects.toThrow(
      ProjectPersistenceError,
    );
  });
  it('projects the compatibility first page and preserves source display names', async () => {
    expect(
      await adapterReturning({
        candidates: [candidate],
        rejected: [],
        nextCursor: null,
      }).listRecoveryCandidates(),
    ).toEqual([candidate]);
  });
  it('writes a new Save As target with no expected existing hash', async () => {
    const invoke = vi.fn(async (command: string, args: unknown) => {
      if (command === 'choose_project_save_target')
        return { location, exists: false, existingFileHash: null };
      const bytes = args as Uint8Array;
      const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
        9,
        false,
      );
      expect(JSON.parse(new TextDecoder().decode(bytes.subarray(13, 13 + length)))).toMatchObject({
        locationToken: location.token,
        expectedFileHash: null,
        conflictPolicy: 'fail-if-changed',
      });
      return { location, fileHash: hash, savedAtEpochMs: 1 };
    });
    expect(
      await createTauriProjectPersistenceAdapter(invoke as InvokeCommand).saveProjectAs(save),
    ).toMatchObject({ location, fileHash: hash });
  });
  it.each([
    { location, exists: true, existingFileHash: null },
    { location, exists: 'false', existingFileHash: null },
  ])('refuses inconsistent Save As target observations', async (value) => {
    await expect(adapterReturning(value).saveProjectAs(save)).rejects.toThrow(
      ProjectPersistenceError,
    );
  });
  it('passes only validated tokens and recovery identifiers to cleanup and reveal', async () => {
    const invoke = vi.fn(async () => undefined);
    const adapter = createTauriProjectPersistenceAdapter(invoke as InvokeCommand);
    await adapter.discardRecoveryCandidate('recovery-1');
    await adapter.showProjectLocation(location);
    expect(invoke).toHaveBeenNthCalledWith(1, 'delete_recovery_candidate', { id: 'recovery-1' });
    expect(invoke).toHaveBeenNthCalledWith(2, 'show_project_location', { locationToken: 'opaque' });
  });
  it('acknowledges recovery updates only from valid receipts', async () => {
    const adapter = adapterReturning({ id: 'new', bundleHash: hash, savedAtEpochMs: 0 });
    expect(
      await adapter.writeRecovery({
        currentRecoveryId: 'old',
        displayName: 'Project',
        sourceDisplayName: 'image.png',
        bytes: Uint8Array.of(1),
        bundleHash: hash,
      }),
    ).toMatchObject({ id: 'new' });
  });
  it('preserves Error objects and maps unstructured native failures to an actionable type', async () => {
    const original = new Error('disconnected');
    const adapter = createTauriProjectPersistenceAdapter((async () => {
      throw original;
    }) as InvokeCommand);
    await expect(adapter.openProject()).rejects.toBe(original);
    const unknown = createTauriProjectPersistenceAdapter((async () => {
      throw 'lost transport';
    }) as InvokeCommand);
    await expect(unknown.openProject()).rejects.toBeInstanceOf(NativePersistenceError);
    await expect(unknown.openProject()).rejects.toMatchObject({ code: 'native-error' });
  });
});
