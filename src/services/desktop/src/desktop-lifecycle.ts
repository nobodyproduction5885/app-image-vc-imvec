import { documentSessionNeedsCloseProtection } from '@imagevc/project-persistence';

import { desktopDocumentTitle, type DesktopDocumentController } from './document-controller';

export interface DesktopWindowPort {
  onCloseRequested(handler: (event: { preventDefault(): void }) => void): Promise<() => void>;
  setTitle(title: string): Promise<void>;
  destroy(): Promise<void>;
}

/** Prevent the native default immediately, then await every persistence/decision/cleanup step. */
export const bindDesktopLifecycle = (
  controller: DesktopDocumentController,
  nativeWindow: DesktopWindowPort,
  browser: { events: EventTarget; setTitle(title: string): void },
  ready: () => void,
): (() => void) => {
  let disposed = false;
  let unlisten: (() => void) | null = null;
  let closing: Promise<void> | null = null;
  let lastTitle = '';
  let titles = Promise.resolve();
  const close = () => {
    if (disposed || closing) return;
    closing = (async () => {
      if ((await controller.requestClose()) && !disposed) await nativeWindow.destroy();
    })()
      .catch(controller.reportError)
      .finally(() => {
        closing = null;
      });
  };
  void nativeWindow
    .onCloseRequested((event) => {
      event.preventDefault();
      close();
    })
    .then((cleanup) => {
      if (disposed) cleanup();
      else {
        unlisten = cleanup;
        ready();
      }
    })
    .catch(controller.reportError);

  const syncTitle = () => {
    const title = desktopDocumentTitle(controller.getSnapshot());
    if (title === lastTitle) return;
    lastTitle = title;
    browser.setTitle(title);
    titles = titles
      .then(async () => {
        if (!disposed) await nativeWindow.setTitle(title);
      })
      .catch(controller.reportError);
  };
  const unsubscribe = controller.subscribe(syncTitle);
  syncTitle();
  const onKey = (event: Event) => {
    const key = event as KeyboardEvent;
    if (key.defaultPrevented || key.repeat || key.altKey || !(key.ctrlKey || key.metaKey)) return;
    const command = key.key.toLowerCase();
    if (!['o', 's', 'w'].includes(command)) return;
    key.preventDefault();
    if (command === 'o') void controller.open();
    else if (command === 's') void controller.save(key.shiftKey);
    else close();
  };
  const onFocus = () => {
    if (!controller.getSnapshot().busy && controller.getSnapshot().session.location) {
      void controller.inspect();
    }
  };
  const onUnload = (event: Event) => {
    const view = controller.getSnapshot();
    if (
      view.busy ||
      view.editorBusy ||
      view.uncertain ||
      documentSessionNeedsCloseProtection(view.session)
    ) {
      event.preventDefault();
      (event as BeforeUnloadEvent).returnValue = '';
    }
  };
  browser.events.addEventListener('keydown', onKey);
  browser.events.addEventListener('focus', onFocus);
  browser.events.addEventListener('beforeunload', onUnload);
  return () => {
    disposed = true;
    unlisten?.();
    unsubscribe();
    browser.events.removeEventListener('keydown', onKey);
    browser.events.removeEventListener('focus', onFocus);
    browser.events.removeEventListener('beforeunload', onUnload);
  };
};
