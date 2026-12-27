import { describe, expect, it } from 'vitest';

import { DEFAULT_EDITS, createVerifiedImageRepository } from './verified-editor-model';
import {
  createPatchFromStash,
  dropStash,
  renameStash,
  stashWorkingChangesAndReset,
} from './stash-workflow';

const allowed = {
  pendingMerge: false,
  pendingPatch: false,
  historyOperation: false,
  replacementOperation: false,
};

describe('stash workflow', () => {
  it('stashes dirty edits, resets explicitly, retains on apply, renames, and drops', async () => {
    const repository = await createVerifiedImageRepository({
      sourceHash: `sha256:${'7'.repeat(64)}`,
      sourceName: 'stash.png',
      now: Date.parse('2026-08-11T17:00:00.000Z'),
    });
    const result = await stashWorkingChangesAndReset(
      repository,
      { ...DEFAULT_EDITS, brightness: 120 },
      [],
      'Work in progress',
      allowed,
      { now: Date.parse('2026-08-11T17:01:00.000Z') },
    );
    expect(result.workingEdits).toEqual(DEFAULT_EDITS);
    expect(result.notice).toMatch(/restored.*HEAD/i);
    const patch = await createPatchFromStash(result.stashes, result.stash.stashId);
    expect(patch.targetEdits.brightness).toBe(120);
    expect(result.stashes).toHaveLength(1);
    const renamed = renameStash(result.stashes, result.stash.stashId, 'Renamed', allowed);
    expect(renamed[0]?.stashId).toBe(result.stash.stashId);
    expect(dropStash(renamed, result.stash.stashId, true, allowed)).toEqual([]);
    expect(() => dropStash(renamed, result.stash.stashId, false, allowed)).toThrow(/confirmation/i);
  });
});
