import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';

import { hashProjectBytes } from '../../src/services/desktop/src/ipc-codec';
import { parseImageVcBundleBytes } from '../../src/packages/editor-ui/src/imagevc-bundle';

// Every fake native facility lives under tests. Production imports no harness module.
const files = new Map<string, Uint8Array>();
const recoveries = new Map<string, { bytes: Uint8Array; name: string; time: number }>();
const failures = new Map<string, string>();
const gates = new Map<string, { promise: Promise<void>; release(): void }>();
const calls: string[] = [];
let openTarget: string | null = null;
let saveTarget: string | null = 'project.imagevc';
let destroyed = 0;
let title = '';
let shownLocation: string | null = null;
let serial = 0;
let rejected = false;
const location = (token: string) => ({
  token,
  displayName: token,
  displayPath: `C:\\Fixtures\\${token}`,
});
const read = async (bytes: Uint8Array, time = 100) => {
  const result = new Uint8Array(49 + bytes.length);
  result.set(new TextEncoder().encode('IMAGEVCR'));
  result[8] = 1;
  new DataView(result.buffer).setBigUint64(9, BigInt(time), false);
  result.set(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))), 17);
  result.set(bytes, 49);
  return result.buffer;
};
const decodeWrite = (payload: unknown) => {
  if (!(payload instanceof Uint8Array)) throw new Error('Expected binary native request');
  if (new TextDecoder().decode(payload.subarray(0, 8)) !== 'IMAGEVCW')
    throw new Error('Bad request framing');
  const length = new DataView(payload.buffer, payload.byteOffset).getUint32(9, false);
  return {
    metadata: JSON.parse(new TextDecoder().decode(payload.subarray(13, 13 + length))) as Record<
      string,
      any
    >,
    bytes: payload.slice(13 + length),
  };
};
mockWindows('main');
mockIPC(
  async (command, raw) => {
    calls.push(command);
    const gate = gates.get(command);
    if (gate) await gate.promise;
    const failure = failures.get(command);
    if (failure) {
      failures.delete(command);
      throw { code: failure, message: 'Injected native failure: ' + failure };
    }
    const args = raw as Record<string, any>;
    if (command === 'plugin:window|set_title') {
      title = args.value;
      return;
    }
    if (command === 'plugin:window|destroy') {
      destroyed++;
      return;
    }
    if (command === 'choose_project_to_open') return openTarget ? location(openTarget) : null;
    if (command === 'choose_project_save_target') {
      if (saveTarget === null) return null;
      const bytes = files.get(saveTarget);
      return {
        location: location(saveTarget),
        exists: !!bytes,
        existingFileHash: bytes ? await hashProjectBytes(bytes) : null,
      };
    }
    if (command === 'read_selected_project') {
      const bytes = files.get(args.locationToken);
      if (!bytes) throw { code: 'not-found', message: 'Selected project is missing' };
      return read(bytes);
    }
    if (command === 'write_project_atomically') {
      const { metadata, bytes } = decodeWrite(raw);
      const previous = files.get(metadata.locationToken);
      const actual = previous ? await hashProjectBytes(previous) : null;
      if (actual !== metadata.expectedFileHash)
        throw { code: 'external-modification', message: 'Selected project changed before writing' };
      if ((await hashProjectBytes(bytes)) !== metadata.bundleHash)
        throw new Error('Bad write digest');
      files.set(metadata.locationToken, bytes);
      return {
        location: location(metadata.locationToken),
        fileHash: metadata.bundleHash,
        savedAtEpochMs: 200,
      };
    }
    if (command === 'write_recovery_atomically') {
      const { metadata, bytes } = decodeWrite(raw);
      const id = metadata.currentRecoveryId ?? `auto-${++serial}`;
      recoveries.set(id, { bytes, name: metadata.displayName, time: 100 });
      return { id, bundleHash: metadata.bundleHash, savedAtEpochMs: 100 };
    }
    if (command === 'list_recovery_candidates') {
      const offset = args.cursor === null ? 0 : Number(String(args.cursor).slice(1));
      const entries = [...recoveries.entries()].sort(([left], [right]) =>
        left.localeCompare(right),
      );
      const candidates = await Promise.all(
        entries.slice(offset, offset + 1).map(async ([id, record]) => ({
          id,
          displayName: record.name,
          sourceDisplayName: 'fixture.png',
          byteLength: record.bytes.length,
          bundleHash: await hashProjectBytes(record.bytes),
          createdAtEpochMs: record.time,
        })),
      );
      return {
        candidates,
        rejected:
          rejected && offset === 0 ? [{ entryName: 'orphan-record', code: 'incomplete' }] : [],
        nextCursor: offset + 1 < entries.length ? `p${offset + 1}` : null,
      };
    }
    if (command === 'read_recovery_candidate') {
      const record = recoveries.get(args.id);
      if (!record) throw new Error('Recovery disappeared');
      return read(record.bytes, record.time);
    }
    if (command === 'delete_recovery_candidate') {
      recoveries.delete(args.id);
      return;
    }
    if (command === 'show_project_location') {
      shownLocation = args.locationToken;
      return;
    }
    throw new Error('Unexpected IPC command: ' + command);
  },
  { shouldMockEvents: true },
);

const controls = {
  calls,
  files,
  recoveries,
  selectOpen: (token: string | null) => {
    openTarget = token;
  },
  selectSave: (token: string | null) => {
    saveTarget = token;
  },
  putFile: (token: string, bytes: number[]) => {
    files.set(token, Uint8Array.from(bytes));
  },
  copyFile: (from: string, to: string) => {
    files.set(to, Uint8Array.from(files.get(from)!));
  },
  corruptFile: (token: string) => {
    files.set(token, Uint8Array.of(1, 2, 3));
  },
  failNext: (command: string, code: string) => {
    failures.set(command, code);
  },
  pause: (command: string) => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    gates.set(command, { promise, release });
  },
  resume: (command: string) => {
    gates.get(command)?.release();
    gates.delete(command);
  },
  close: () => emit('tauri://close-requested'),
  getDestroyed: () => destroyed,
  getTitle: () => title,
  getShownLocation: () => shownLocation,
  project: async (token: string) =>
    (await parseImageVcBundleBytes(files.get(token)!)).parsedProject,
  seedRecovery: (token: string) => {
    recoveries.clear();
    recoveries.set('recovery-1', {
      bytes: Uint8Array.from(files.get(token)!),
      name: 'First recovery',
      time: 100,
    });
    recoveries.set('recovery-2', {
      bytes: Uint8Array.from(files.get(token)!),
      name: 'Second recovery',
      time: 100,
    });
    rejected = true;
  },
};
declare global {
  interface Window {
    imageVcNativeTest: typeof controls;
  }
}
window.imageVcNativeTest = controls;
await import('../../src/services/desktop/src/main');
