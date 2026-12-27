import { createImageVcBundleBytes, parseImageVcBundleBytes } from './imagevc-bundle';
import {
  createParsedProjectReplacement,
  createVerifiedProjectExportInput,
  type ValidatedVerifiedReplacement,
} from './verified-editor-state';
import type {
  CreateVerifiedProjectFileInput,
  VerifiedProjectCodecDependencies,
} from './verified-project-file';
import type { EditorDocumentBridge, EditorProjectSnapshot } from './editor-environment';

/** Capture all portable state, including clean history, branches, stashes and pending work. */
export const createEditorProjectSnapshot = (
  documentGeneration: number,
  input: CreateVerifiedProjectFileInput,
  dependencies?: VerifiedProjectCodecDependencies,
): EditorProjectSnapshot => {
  const captured = createVerifiedProjectExportInput(
    input.sourceName,
    input.sourceDataUrl,
    input.sourceHash,
    input.repository,
    input.workingEdits,
    input.pendingMerge ?? null,
    input.stashes ?? [],
    input.pendingPatch ?? null,
  );
  let serialization: Promise<Uint8Array> | null = null;
  return Object.freeze({
    identity: Object.freeze({}),
    documentGeneration,
    sourceName: captured.sourceName,
    serialize: () => (serialization ??= createImageVcBundleBytes(captured, dependencies)),
  });
};

export const createEditorDocumentBridge = (
  operations: {
    capture(): EditorProjectSnapshot | null;
    isBusy(): boolean;
    apply(replacement: ValidatedVerifiedReplacement): void;
    selectImage(): void;
    exportPng(): Promise<void>;
  },
  dependencies?: VerifiedProjectCodecDependencies,
): EditorDocumentBridge => ({
  capture: operations.capture,
  isBusy: operations.isBusy,
  selectImage: operations.selectImage,
  exportPng: operations.exportPng,
  async prepareOpen(bytes, displayName) {
    // Framing/hash validation in the native adapter is not complete project validation.
    const parsed = await parseImageVcBundleBytes(bytes, dependencies);
    const replacement = createParsedProjectReplacement(parsed.parsedProject, displayName);
    return Object.freeze({
      sourceName: replacement.sourceName,
      branches: Object.freeze(Object.keys(replacement.repository.branches).sort()),
      revisionCount: Object.keys(replacement.repository.revisions).length,
      hasPendingWork: replacement.pendingMerge !== null || replacement.pendingPatch !== null,
      apply: () => operations.apply(replacement),
    });
  },
});
