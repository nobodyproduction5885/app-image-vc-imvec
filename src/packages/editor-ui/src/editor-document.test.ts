import { describe, expect, it, vi } from 'vitest';

import { dimensions, projectInput } from '../../../services/desktop/test/document-fixtures';
import { createEditorDocumentBridge, createEditorProjectSnapshot } from './editor-document';
import { parseImageVcBundleBytes } from './imagevc-bundle';
import {
  commitVerifiedImageRevision,
  createVerifiedImageBranch,
  checkoutVerifiedImageBranch,
  createVerifiedImageStash,
  verifiedImageStashToPatch,
  createPendingImagePatchReview,
  previewVerifiedImageBranchMerge,
  createVerifiedPendingImageMerge,
  restoreVerifiedPendingImageMerge,
} from './verified-editor-model';

describe('shared editor document boundary', () => {
  it('captures immutable full project state and caches deterministic serialization', async () => {
    const input = await projectInput();
    const snapshot = createEditorProjectSnapshot(7, input, dimensions);
    input.repository.branches.other = input.repository.branches.main!;
    input.workingEdits.brightness = 140;
    const first = snapshot.serialize();
    expect(snapshot.serialize()).toBe(first);
    const bytes = await first;
    const parsed = await parseImageVcBundleBytes(bytes, dimensions);
    expect(parsed.parsedProject.repository.branches.other).toBeUndefined();
    expect(parsed.parsedProject.workingEdits.brightness).toBe(100);
    expect(snapshot.documentGeneration).toBe(7);
    expect(snapshot.sourceName).toBe('fixture.png');
    expect(Object.isFrozen(snapshot.identity)).toBe(true);
  });
  it('round-trips two variants, stash and pending patch state without host metadata', async () => {
    const input = await projectInput();
    const bright = { ...input.workingEdits, brightness: 125 };
    const repository = await commitVerifiedImageRevision(
      createVerifiedImageBranch(input.repository, 'bright'),
      bright,
      'Bright',
      1_700_000_001_000,
    );
    const stash = await createVerifiedImageStash(
      repository,
      { ...bright, saturation: 70 },
      'Muted',
    );
    const pendingPatch = await createPendingImagePatchReview(
      repository,
      bright,
      await verifiedImageStashToPatch(stash),
    );
    const snapshot = createEditorProjectSnapshot(
      1,
      { ...input, repository, workingEdits: bright, stashes: [stash], pendingPatch },
      dimensions,
    );
    const apply = vi.fn();
    const selectImage = vi.fn();
    const exportPng = vi.fn(async () => {});
    const bridge = createEditorDocumentBridge(
      { capture: () => snapshot, isBusy: () => false, apply, selectImage, exportPng },
      dimensions,
    );
    expect(bridge.capture()).toBe(snapshot);
    expect(bridge.isBusy()).toBe(false);
    bridge.selectImage();
    await bridge.exportPng();
    expect(selectImage).toHaveBeenCalledOnce();
    expect(exportPng).toHaveBeenCalledOnce();
    const bytes = await snapshot.serialize();
    const prepared = await bridge.prepareOpen(bytes, 'roundtrip.imagevc');
    expect(prepared).toMatchObject({
      branches: ['bright', 'main'],
      revisionCount: 2,
      hasPendingWork: true,
    });
    expect(apply).not.toHaveBeenCalled();
    prepared.apply();
    expect(apply.mock.calls[0]![0]).toMatchObject({
      repository,
      workingEdits: bright,
      stashes: [stash],
      pendingPatch,
    });
    const parsed = (await parseImageVcBundleBytes(bytes, dimensions)).parsedProject;
    expect(JSON.stringify(parsed)).not.toMatch(
      /locationToken|recoveryId|displayPath|C:\\\\Projects/,
    );
  });
  it('preserves unresolved merge choices and summarizes pending work before replacement', async () => {
    const input = await projectInput();
    const root = input.repository.branches.main!;
    let repository = await commitVerifiedImageRevision(
      input.repository,
      { ...input.workingEdits, brightness: 120 },
      'Bright',
      1_700_000_001_000,
    );
    repository = createVerifiedImageBranch(repository, 'dark', root);
    repository = await commitVerifiedImageRevision(
      repository,
      { ...input.workingEdits, brightness: 80 },
      'Dark',
      1_700_000_002_000,
    );
    repository = checkoutVerifiedImageBranch(repository, 'main');
    const pendingMerge = createVerifiedPendingImageMerge(
      previewVerifiedImageBranchMerge(repository, 'dark'),
      {},
    );
    const workingEdits = restoreVerifiedPendingImageMerge(repository, pendingMerge).workingEdits;
    const snapshot = createEditorProjectSnapshot(
      1,
      { ...input, repository, pendingMerge, workingEdits },
      dimensions,
    );
    const apply = vi.fn();
    const bridge = createEditorDocumentBridge(
      {
        capture: () => snapshot,
        isBusy: () => false,
        apply,
        selectImage: vi.fn(),
        exportPng: async () => {},
      },
      dimensions,
    );
    const prepared = await bridge.prepareOpen(await snapshot.serialize(), 'merge.imagevc');
    expect(prepared.hasPendingWork).toBe(true);
    prepared.apply();
    expect(apply.mock.calls[0]![0].pendingMerge).toEqual(pendingMerge);
    await expect(bridge.prepareOpen(Uint8Array.of(1), 'bad.imagevc')).rejects.toThrow();
    expect(apply).toHaveBeenCalledOnce();
  });
});
