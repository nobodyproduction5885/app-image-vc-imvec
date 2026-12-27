import { describe, expect, it, vi } from 'vitest';

import { DocumentPrompts } from './document-prompts';

describe('awaited project decisions', () => {
  it('publishes one question, rejects overlapping prompts, and resolves exactly once', async () => {
    const prompts = new DocumentPrompts();
    const listener = vi.fn();
    const unsubscribe = prompts.subscribe(listener);
    expect(prompts.getSnapshot()).toBeNull();
    prompts.answer('discard');
    const question = {
      title: 'Keep work?',
      message: 'Save first?',
      decisions: ['save', 'discard', 'cancel'] as const,
    };
    const pending = prompts.ask(question);
    expect(prompts.getSnapshot()).toBe(question);
    expect(await prompts.ask(question)).toBe('cancel');
    prompts.answer('save');
    expect(await pending).toBe('save');
    expect(prompts.getSnapshot()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    prompts.answer('discard');
    expect(listener).toHaveBeenCalledTimes(2);
  });
  it('fails closed for an unavailable decision and supports cancellation on unmount', async () => {
    const prompts = new DocumentPrompts();
    const question = {
      title: 'Overwrite?',
      message: 'A selected target',
      decisions: ['replace', 'cancel'] as const,
    };
    const invalid = prompts.ask(question);
    prompts.answer('save');
    expect(await invalid).toBe('cancel');
    const unmount = prompts.ask(question);
    prompts.answer('cancel');
    expect(await unmount).toBe('cancel');
  });
});
