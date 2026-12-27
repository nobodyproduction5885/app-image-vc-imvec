import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  MAX_VERIFIED_IMAGE_STASHES,
  appendVerifiedImageStash,
  commitVerifiedImageRevision,
  createVerifiedImageRepository,
  createVerifiedImageStash,
  dropVerifiedImageStash,
  orderVerifiedImageStashesNewestFirst,
  previewImageVcEditPatch,
  renameVerifiedImageStash,
  validateVerifiedImageStashCollection,
  verifiedImageStashToPatch,
  type EditSettings,
} from '../src/index.js';

const SOURCE_HASH = `sha256:${'3'.repeat(64)}`;
const edits = (overrides: Partial<EditSettings> = {}): EditSettings => ({
  ...DEFAULT_EDITS,
  ...overrides,
});
const repository = () =>
  createVerifiedImageRepository({
    sourceHash: SOURCE_HASH,
    sourceName: 'stash.png',
    now: Date.parse('2026-08-11T12:00:00.000Z'),
  });

describe('persistent verified image stashes', () => {
  it('requires dirty edits and computes deterministic name-independent identity', async () => {
    const state = await repository();
    await expect(createVerifiedImageStash(state, edits(), 'Clean')).rejects.toThrow(/dirty/i);
    const first = await createVerifiedImageStash(state, edits({ brightness: 120 }), 'First', {
      now: Date.parse('2026-08-11T12:01:00.000Z'),
    });
    const repeated = await createVerifiedImageStash(state, edits({ brightness: 120 }), 'Second', {
      now: Date.parse('2026-08-11T12:01:00.000Z'),
    });
    expect(repeated.stashId).toBe(first.stashId);
    expect(renameVerifiedImageStash([first], first.stashId, 'Renamed')[0]).toMatchObject({
      stashId: first.stashId,
      name: 'Renamed',
    });
    const tone = await createVerifiedImageStash(
      state,
      edits({
        levelsEnabled: 1,
        inputBlack: 10,
        inputWhite: 220,
        outputBlack: 5,
        outputWhite: 245,
        channelGainsEnabled: 1,
        redGain: 120,
        greenGain: 80,
        blueGain: 160,
      }),
      'Tone',
      { now: Date.parse('2026-08-11T12:01:00.000Z') },
    );
    expect(tone.stashId).not.toBe(first.stashId);
    expect(tone.targetEdits).toMatchObject({ inputBlack: 10, redGain: 120 });
  });

  it('appends, orders, drops, validates, and converts to a source-bound patch immutably', async () => {
    const state = await repository();
    const older = await createVerifiedImageStash(
      state,
      edits({
        brightness: 110,
        levelsEnabled: 1,
        inputBlack: 10,
        inputWhite: 220,
        outputBlack: 5,
        outputWhite: 245,
        channelGainsEnabled: 1,
        redGain: 120,
        greenGain: 80,
        blueGain: 160,
      }),
      'Older',
      { now: Date.parse('2026-08-11T12:01:00.000Z') },
    );
    const newer = await createVerifiedImageStash(state, edits({ contrast: 120 }), 'Newer', {
      now: Date.parse('2026-08-11T12:02:00.000Z'),
    });
    const collection = appendVerifiedImageStash([older], newer);
    expect(orderVerifiedImageStashesNewestFirst(collection).map((stash) => stash.name)).toEqual([
      'Newer',
      'Older',
    ]);
    await expect(validateVerifiedImageStashCollection(collection, state)).resolves.toEqual(
      collection,
    );
    const patch = await verifiedImageStashToPatch(older);
    expect(patch).toMatchObject({
      sourceHash: SOURCE_HASH,
      targetEdits: { inputBlack: 10, redGain: 120 },
      origin: { kind: 'stash', message: 'Older' },
    });
    const preview = previewImageVcEditPatch(
      patch,
      edits({
        levelsEnabled: 1,
        inputBlack: 20,
        inputWhite: 230,
        outputBlack: 0,
        outputWhite: 250,
        channelGainsEnabled: 1,
        redGain: 90,
        greenGain: 110,
        blueGain: 130,
      }),
    );
    expect(preview).toMatchObject({
      conflictCount: 2,
      levelsConflict: { target: { inputBlack: 10 } },
      channelGainsConflict: { target: { redGain: 120 } },
    });
    expect(dropVerifiedImageStash(collection, older.stashId)).toEqual([newer]);
    expect(collection).toHaveLength(2);
  });

  it('enforces canonical names, IDs, repository consistency, and collection limits', async () => {
    const state = await repository();
    await expect(createVerifiedImageStash(state, edits({ hue: 1 }), ' padded ')).rejects.toThrow(
      /trimmed/i,
    );
    const stash = await createVerifiedImageStash(state, edits({ hue: 1 }), 'Hue', {
      now: Date.parse('2026-08-11T12:03:00.000Z'),
    });
    await expect(validateVerifiedImageStashCollection([stash, stash], state)).rejects.toThrow(
      /duplicate/i,
    );
    const advanced = await commitVerifiedImageRevision(
      state,
      edits({ brightness: 120 }),
      'Advance',
      Date.parse('2026-08-11T12:04:00.000Z'),
    );
    await expect(validateVerifiedImageStashCollection([stash], advanced)).resolves.toHaveLength(1);
    expect(() =>
      appendVerifiedImageStash(Array(MAX_VERIFIED_IMAGE_STASHES).fill(stash), stash),
    ).toThrow(/at most/i);
  });
});
