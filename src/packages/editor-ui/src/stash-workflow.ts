import {
  appendVerifiedImageStash,
  canonicalVerifiedImageStashName,
  createVerifiedImageStash,
  dropVerifiedImageStash,
  findVerifiedImageStash,
  getVerifiedCurrentSnapshot,
  orderVerifiedImageStashesNewestFirst,
  renameVerifiedImageStash,
  validateVerifiedImageStashCollection,
  verifiedImageStashToPatch,
  type CreateVerifiedImageStashDependencies,
  type EditSettings,
  type ImageVcEditPatch,
  type VerifiedImageRepositoryState,
  type VerifiedImageStash,
  type VerifiedImageStashId,
  type VerifiedRepositoryDependencies,
} from './verified-editor-model';

export interface StashProtectedState {
  pendingMerge: boolean;
  pendingPatch: boolean;
  historyOperation: boolean;
  replacementOperation: boolean;
}

export interface StashAndResetResult {
  stash: VerifiedImageStash;
  stashes: VerifiedImageStash[];
  workingEdits: EditSettings;
  notice: string;
}

const assertStashActionsAllowed = (protectedState: StashProtectedState): void => {
  if (protectedState.pendingMerge) {
    throw new Error('Stash actions are unavailable while a branch merge is pending.');
  }
  if (protectedState.pendingPatch) {
    throw new Error('Stash actions are unavailable while a patch review is pending.');
  }
  if (protectedState.historyOperation || protectedState.replacementOperation) {
    throw new Error('Stash actions are unavailable during the active protected operation.');
  }
};

export { canonicalVerifiedImageStashName };

export const stashWorkingChangesAndReset = async (
  repository: VerifiedImageRepositoryState,
  workingEdits: EditSettings,
  stashes: readonly VerifiedImageStash[],
  name: string,
  protectedState: StashProtectedState,
  dependencies: CreateVerifiedImageStashDependencies = {},
): Promise<StashAndResetResult> => {
  assertStashActionsAllowed(protectedState);
  const stash = await createVerifiedImageStash(repository, workingEdits, name, dependencies);
  const appended = appendVerifiedImageStash(stashes, stash);
  return {
    stash,
    stashes: appended,
    workingEdits: { ...getVerifiedCurrentSnapshot(repository).edits },
    notice: `Stashed “${stash.name}” and restored the working tree to HEAD.`,
  };
};

export const renameStash = (
  stashes: readonly VerifiedImageStash[],
  stashId: VerifiedImageStashId,
  name: string,
  protectedState: StashProtectedState,
): VerifiedImageStash[] => {
  assertStashActionsAllowed(protectedState);
  return renameVerifiedImageStash(stashes, stashId, name);
};

export const dropStash = (
  stashes: readonly VerifiedImageStash[],
  stashId: VerifiedImageStashId,
  confirmed: boolean,
  protectedState: StashProtectedState,
): VerifiedImageStash[] => {
  assertStashActionsAllowed(protectedState);
  if (!confirmed) throw new Error('Dropping a stash requires explicit confirmation.');
  return dropVerifiedImageStash(stashes, stashId);
};

export const findStash = findVerifiedImageStash;
export const orderStashesNewestFirst = orderVerifiedImageStashesNewestFirst;
export const validateStashes = validateVerifiedImageStashCollection;

export const createPatchFromStash = async (
  stashes: readonly VerifiedImageStash[],
  stashId: VerifiedImageStashId,
  dependencies: VerifiedRepositoryDependencies = {},
): Promise<ImageVcEditPatch> =>
  verifiedImageStashToPatch(findVerifiedImageStash(stashes, stashId), dependencies);
