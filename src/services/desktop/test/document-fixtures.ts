import { vi } from 'vitest';
import type { EditorProjectSnapshot } from '@imagevc/editor-ui';
import type {
  OpenProjectResult,
  RecoveryCandidate,
  SaveProjectAsInput,
  SaveProjectInput,
  WriteRecoveryInput,
} from '@imagevc/project-persistence';

import {
  createEditorDocumentBridge,
  createEditorProjectSnapshot,
} from '../../../packages/editor-ui/src/editor-document';
import {
  createVerifiedImageRepository,
  DEFAULT_EDITS,
} from '../../../packages/editor-ui/src/verified-editor-model';
import { hashSourceDataUrl } from '../../../packages/editor-ui/src/source-integrity';
import type { CreateVerifiedProjectFileInput } from '../../../packages/editor-ui/src/verified-project-file';
import {
  DesktopDocumentController,
  type DocumentDecision,
  type DocumentQuestion,
} from '../src/document-controller';
import { hashProjectBytes } from '../src/ipc-codec';
import {
  DESKTOP_PERSISTENCE_CAPABILITIES,
  type TauriProjectPersistenceAdapter,
} from '../src/tauri-adapter';

export const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
export const dimensions = {
  validateDimensions: async () => ({
    originalWidth: 1,
    originalHeight: 1,
    workingWidth: 1,
    workingHeight: 1,
  }),
};
export const projectInput = async (): Promise<CreateVerifiedProjectFileInput> => {
  const sourceDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAAASUVORK5CYII=';
  const sourceHash = await hashSourceDataUrl(sourceDataUrl);
  return {
    sourceName: 'fixture.png',
    sourceDataUrl,
    sourceHash,
    workingEdits: { ...DEFAULT_EDITS },
    repository: await createVerifiedImageRepository({
      sourceName: 'fixture.png',
      sourceHash,
      now: 1_700_000_000_000,
    }),
  };
};
export const location = {
  token: 'location-1',
  displayName: 'project.imagevc',
  displayPath: 'C:\\Projects\\project.imagevc',
};
export const fixture = async (delay = 60_000) => {
  let input = await projectInput();
  let generation = 0;
  let snapshot: EditorProjectSnapshot | null = createEditorProjectSnapshot(
    generation,
    input,
    dimensions,
  );
  let editorBusy = false;
  const applied = vi.fn();
  const selectImage = vi.fn();
  const exportPng = vi.fn(async () => {});
  const bridge = createEditorDocumentBridge(
    {
      capture: () => snapshot,
      isBusy: () => editorBusy,
      selectImage,
      exportPng,
      apply: (replacement) => {
        applied(replacement);
        input = {
          sourceName: replacement.sourceName,
          sourceDataUrl: replacement.sourceDataUrl,
          sourceHash: replacement.sourceHash,
          repository: replacement.repository,
          workingEdits: replacement.workingEdits,
          stashes: replacement.stashes,
          ...(replacement.pendingMerge ? { pendingMerge: replacement.pendingMerge } : {}),
          ...(replacement.pendingPatch ? { pendingPatch: replacement.pendingPatch } : {}),
        };
        snapshot = createEditorProjectSnapshot(++generation, input, dimensions);
      },
    },
    dimensions,
  );
  const bytes = await snapshot.serialize();
  let opened: OpenProjectResult | null = {
    location,
    bytes,
    fileHash: await hashProjectBytes(bytes),
    observedAtEpochMs: 20,
  };
  const candidate: RecoveryCandidate = {
    id: 'recovery-1',
    displayName: 'Recovered project',
    sourceDisplayName: 'fixture.png',
    bundleHash: await hashProjectBytes(bytes),
    byteLength: bytes.length,
    createdAtEpochMs: 20,
  };
  const adapter = {
    capabilities: DESKTOP_PERSISTENCE_CAPABILITIES,
    openProject: vi.fn(async () => opened),
    readProject: vi.fn(async () => {
      if (!opened) throw new Error('Missing file');
      return opened;
    }),
    saveProject: vi.fn(async (value: SaveProjectInput) => ({
      location: value.location,
      fileHash: value.bundleHash,
      savedAtEpochMs: 30,
    })),
    saveProjectAs: vi.fn(async (value: SaveProjectAsInput) => ({
      location,
      fileHash: value.bundleHash,
      savedAtEpochMs: 30,
    })),
    listRecoveryCandidates: vi.fn(async () => [candidate]),
    listRecoveryPage: vi.fn(async (_cursor?: string | null) => ({
      candidates: [candidate],
      rejected: [],
      nextCursor: null as string | null,
    })),
    readRecoveryCandidate: vi.fn(async (_id: string) => ({
      bytes,
      bundleHash: candidate.bundleHash,
      createdAtEpochMs: 20,
    })),
    writeRecovery: vi.fn(async (value: WriteRecoveryInput) => ({
      id: 'recovery-1',
      bundleHash: value.bundleHash,
      savedAtEpochMs: 30,
    })),
    discardRecoveryCandidate: vi.fn(async (_id: string) => {}),
    showProjectLocation: vi.fn(async () => {}),
  } satisfies TauriProjectPersistenceAdapter;
  const ask = vi.fn(async (_question: DocumentQuestion): Promise<DocumentDecision> => 'cancel');
  const controller = new DesktopDocumentController(adapter, ask, delay);
  controller.connect(bridge);
  const settled = async () => {
    await vi.waitFor(() => {
      if (controller.getSnapshot().session.bundleHashPending) throw new Error('Hash pending');
    });
  };
  await settled();
  return {
    controller,
    adapter,
    ask,
    bridge,
    applied,
    bytes,
    candidate,
    selectImage,
    exportPng,
    settled,
    input: () => input,
    snapshot: () => snapshot,
    setOpened: (value: OpenProjectResult | null) => {
      opened = value;
    },
    setBusy: (value: boolean) => {
      editorBusy = value;
      controller.changed();
    },
    setSnapshot: (value: EditorProjectSnapshot | null) => {
      snapshot = value;
      controller.changed();
    },
    change: (change: Partial<CreateVerifiedProjectFileInput> = {}, newDocument = false) => {
      input = { ...input, ...change };
      if (newDocument) generation++;
      snapshot = createEditorProjectSnapshot(generation, input, dimensions);
      controller.changed();
    },
  };
};
