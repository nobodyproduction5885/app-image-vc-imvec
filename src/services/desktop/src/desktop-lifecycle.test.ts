import { afterEach, describe, expect, it, vi } from 'vitest';

import { deferred, fixture } from '../test/document-fixtures';
import { bindDesktopLifecycle, type DesktopWindowPort } from './desktop-lifecycle';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach((cleanup) => cleanup());
});
const setup = async () => {
  const f = await fixture();
  cleanups.push(() => f.controller.connect(null));
  let handler: ((event: { preventDefault(): void }) => void) | null = null;
  const unlisten = vi.fn();
  const port = {
    onCloseRequested: vi.fn(async (value) => {
      handler = value;
      return unlisten;
    }),
    setTitle: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
  } satisfies DesktopWindowPort;
  const events = new EventTarget();
  const browser = { events, setTitle: vi.fn() };
  const ready = vi.fn();
  const dispose = bindDesktopLifecycle(f.controller, port, browser, ready);
  cleanups.push(dispose);
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
  return {
    ...f,
    port,
    events,
    browser,
    dispose,
    unlisten,
    close: () => {
      const preventDefault = vi.fn();
      handler!({ preventDefault });
      return preventDefault;
    },
  };
};
const key = (events: EventTarget, value: Partial<KeyboardEvent>) => {
  const event = Object.assign(new Event('keydown', { cancelable: true }), {
    key: 's',
    ctrlKey: true,
    shiftKey: false,
    ...value,
  });
  events.dispatchEvent(event);
  return event;
};

describe('native close and document lifecycle', () => {
  it.each([true, false])(
    'prevents native default synchronously and destroys only when allowed=%s',
    async (allowed) => {
      const f = await setup();
      const decision = deferred<boolean>();
      vi.spyOn(f.controller, 'requestClose').mockReturnValueOnce(decision.promise);
      const prevented = f.close();
      f.close();
      expect(prevented).toHaveBeenCalledOnce();
      expect(f.controller.requestClose).toHaveBeenCalledOnce();
      expect(f.port.destroy).not.toHaveBeenCalled();
      decision.resolve(allowed);
      await vi.waitFor(() => expect(f.port.destroy).toHaveBeenCalledTimes(allowed ? 1 : 0));
      await decision.promise;
    },
  );
  it('keeps the window on failed decisions and reports failed destruction', async () => {
    const f = await setup();
    const report = vi.spyOn(f.controller, 'reportError');
    vi.spyOn(f.controller, 'requestClose')
      .mockRejectedValueOnce(new Error('Decision unavailable'))
      .mockResolvedValue(true);
    f.close();
    await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
    expect(f.port.destroy).not.toHaveBeenCalled();
    f.port.destroy.mockRejectedValueOnce(new Error('Destroy failed'));
    f.close();
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
  });
  it('does not destroy after disposal and unregisters a late listener', async () => {
    const f = await setup();
    const decision = deferred<boolean>();
    vi.spyOn(f.controller, 'requestClose').mockReturnValueOnce(decision.promise);
    f.close();
    f.dispose();
    decision.resolve(true);
    await decision.promise;
    expect(f.port.destroy).not.toHaveBeenCalled();
    expect(f.unlisten).toHaveBeenCalled();
    const registration = deferred<() => void>();
    const port = { ...f.port, onCloseRequested: vi.fn(() => registration.promise) };
    const ready = vi.fn();
    const dispose = bindDesktopLifecycle(f.controller, port, f.browser, ready);
    dispose();
    const lateCleanup = vi.fn();
    registration.resolve(lateCleanup);
    await vi.waitFor(() => expect(lateCleanup).toHaveBeenCalledOnce());
    expect(ready).not.toHaveBeenCalled();
  });
  it('reports failed listener setup and failed native titles', async () => {
    const f = await setup();
    f.dispose();
    const report = vi.spyOn(f.controller, 'reportError');
    const port = {
      ...f.port,
      onCloseRequested: vi.fn(async () => {
        throw new Error('No event bridge');
      }),
    };
    port.setTitle.mockRejectedValueOnce(new Error('Title failed'));
    const ready = vi.fn();
    cleanups.push(bindDesktopLifecycle(f.controller, port, f.browser, ready));
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    expect(ready).not.toHaveBeenCalled();
  });
  it('maps primary shortcuts, ignores repeats/modifier mismatches, and removes listeners', async () => {
    const f = await setup();
    const save = vi.spyOn(f.controller, 'save').mockResolvedValue(true);
    const open = vi.spyOn(f.controller, 'open').mockResolvedValue(true);
    const close = vi.spyOn(f.controller, 'requestClose').mockResolvedValue(false);
    expect(key(f.events, {}).defaultPrevented).toBe(true);
    key(f.events, { shiftKey: true });
    key(f.events, { key: 'O', ctrlKey: false, metaKey: true });
    key(f.events, { key: 'w' });
    key(f.events, { repeat: true });
    key(f.events, { altKey: true });
    key(f.events, { ctrlKey: false });
    key(f.events, { key: 'a' });
    const stopped = new Event('keydown', { cancelable: true });
    stopped.preventDefault();
    f.events.dispatchEvent(stopped);
    expect(save.mock.calls).toEqual([[false], [true]]);
    expect(open).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    f.dispose();
    key(f.events, {});
    expect(save).toHaveBeenCalledTimes(2);
  });
  it('updates titles after save, protects unload, and checks owned files on focus', async () => {
    const f = await setup();
    expect(f.browser.setTitle).toHaveBeenLastCalledWith('* fixture.png — ImageVC');
    const unsaved = new Event('beforeunload', { cancelable: true });
    f.events.dispatchEvent(unsaved);
    expect(unsaved.defaultPrevented).toBe(true);
    const inspect = vi.spyOn(f.controller, 'inspect').mockResolvedValue(true);
    f.events.dispatchEvent(new Event('focus'));
    expect(inspect).not.toHaveBeenCalled();
    await f.controller.save();
    const clean = new Event('beforeunload', { cancelable: true });
    f.events.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    f.events.dispatchEvent(new Event('focus'));
    expect(inspect).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(f.port.setTitle).toHaveBeenLastCalledWith('project.imagevc — ImageVC'),
    );
  });
});
