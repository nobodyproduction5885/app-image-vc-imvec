import type {
  EditorDocumentBridge,
  EditorProjectSnapshot,
  PreparedEditorDocument,
} from '@imagevc/editor-ui';
import {
  beginPersistenceOperation,
  completeOpenProject,
  completeRecoveryDiscard,
  completeRecoveryWrite,
  completeSaveProject,
  createDocumentSessionState,
  documentSessionIsDirty,
  documentSessionNeedsCloseProtection,
  failPersistenceOperation,
  isPersistenceOperationCurrent,
  recordExternalModification,
  setCurrentBundleHash,
  validateProjectBytes,
  type DocumentSessionState,
  type OpenProjectResult,
  type ProjectContentHash,
  type RecoveryCandidate,
  type RecoveryPage,
} from '@imagevc/project-persistence';

import { hashProjectBytes } from './ipc-codec';
import type { TauriProjectPersistenceAdapter } from './tauri-adapter';

export type DocumentDecision = 'save' | 'save-as' | 'discard' | 'replace' | 'cancel';
export interface DocumentQuestion {
  readonly title: string;
  readonly message: string;
  readonly decisions: readonly DocumentDecision[];
}
export interface RecoveryReview {
  readonly candidate: RecoveryCandidate;
  readonly sourceName: string;
  readonly branches: readonly string[];
  readonly revisionCount: number;
  readonly hasPendingWork: boolean;
}
export interface DesktopDocumentView {
  readonly session: DocumentSessionState;
  readonly busy: boolean;
  readonly editorBusy: boolean;
  readonly available: boolean;
  readonly name: string;
  readonly message: string;
  readonly errorCode: string | null;
  readonly uncertain: boolean;
  readonly recovery: RecoveryPage;
  readonly recoveryOpen: boolean;
  readonly recoveryPage: number;
  readonly review: RecoveryReview | null;
}
type Serialized = { bytes: Uint8Array; hash: ProjectContentHash };
type SaveMode = 'save' | 'save-as' | 'replace-external';
const emptyPage = (): RecoveryPage => ({ candidates: [], rejected: [], nextCursor: null });

export const desktopDocumentTitle = (view: DesktopDocumentView): string =>
  `${documentSessionIsDirty(view.session) ? '* ' : ''}${view.name} — ImageVC`;

/** Host operations are serialized; editor snapshots can continue changing during a captured save. */
export class DesktopDocumentController {
  private bridge: EditorDocumentBridge | null = null;
  private seen: EditorProjectSnapshot | null = null;
  private applying = false;
  private operation: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private recoveryAttempt: object | null = null;
  private readonly serialized = new WeakMap<object, Promise<Serialized>>();
  private readonly listeners = new Set<() => void>();
  private cursors: (string | null)[] = [null];
  private view: DesktopDocumentView = {
    session: createDocumentSessionState(),
    busy: false,
    editorBusy: false,
    available: false,
    name: 'Untitled',
    message: 'Open an image or a project to begin.',
    errorCode: null,
    uncertain: false,
    recovery: emptyPage(),
    recoveryOpen: false,
    recoveryPage: 0,
    review: null,
  };

  constructor(
    readonly adapter: TauriProjectPersistenceAdapter,
    private readonly ask: (question: DocumentQuestion) => Promise<DocumentDecision>,
    private readonly recoveryDelayMs = 1500,
  ) {}

  getSnapshot = (): DesktopDocumentView => this.view;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<DesktopDocumentView>): void {
    this.view = { ...this.view, ...change };
    this.listeners.forEach((listener) => listener());
  }
  reportError = (error: unknown): void => {
    const code =
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      typeof error.code === 'string'
        ? error.code
        : 'operation-failed';
    this.update({
      errorCode: code,
      message: error instanceof Error ? error.message : 'The operation failed.',
    });
  };
  connect = (bridge: EditorDocumentBridge | null): void => {
    if (this.bridge === bridge) return;
    this.cancelTimer();
    this.bridge = bridge;
    this.seen = null;
    this.recoveryAttempt = null;
    this.update({
      session: createDocumentSessionState(),
      available: false,
      editorBusy: false,
      uncertain: false,
    });
    this.changed();
  };
  private serialize(snapshot: EditorProjectSnapshot): Promise<Serialized> {
    let pending = this.serialized.get(snapshot.identity);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => snapshot.serialize())
        .then(async (value) => {
          const bytes = validateProjectBytes(value);
          return { bytes, hash: await hashProjectBytes(bytes) };
        });
      this.serialized.set(snapshot.identity, pending);
    }
    return pending;
  }
  changed = (): void => {
    if (this.applying) return;
    const bridge = this.bridge;
    const current = bridge?.capture() ?? null;
    const editorBusy = bridge?.isBusy() ?? false;
    if (current?.identity === this.seen?.identity) {
      if (editorBusy !== this.view.editorBusy) {
        this.update({ editorBusy });
        this.scheduleRecovery();
      }
      return;
    }
    const sameDocument =
      current !== null &&
      this.seen !== null &&
      current.documentGeneration === this.seen.documentGeneration;
    const session = sameDocument ? this.view.session : createDocumentSessionState();
    this.seen = current;
    this.update({
      session: current ? setCurrentBundleHash(session, null) : session,
      available: current !== null,
      editorBusy,
      name: session.location?.displayName ?? current?.sourceName ?? 'Untitled',
      uncertain: sameDocument && this.view.uncertain,
    });
    this.cancelTimer();
    if (!current) return;
    void this.serialize(current).then(
      ({ hash }) => {
        if (this.bridge !== bridge || this.seen?.identity !== current.identity) return;
        this.update({ session: setCurrentBundleHash(this.view.session, hash) });
        this.scheduleRecovery();
      },
      (error: unknown) => {
        if (this.bridge === bridge && this.seen?.identity === current.identity)
          this.reportError(error);
      },
    );
  };
  private cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
  private scheduleRecovery(): void {
    this.cancelTimer();
    if (
      !this.seen ||
      this.view.busy ||
      this.view.editorBusy ||
      this.view.uncertain ||
      this.view.session.bundleHashPending ||
      !documentSessionIsDirty(this.view.session) ||
      this.recoveryAttempt === this.seen.identity
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.writeRecovery();
    }, this.recoveryDelayMs);
  }
  private async run(action: () => Promise<boolean>): Promise<boolean> {
    if (this.operation !== null) return false;
    this.cancelTimer();
    this.update({ busy: true, errorCode: null });
    const operation = Promise.resolve().then(action);
    this.operation = operation;
    try {
      return await operation;
    } catch (error) {
      this.reportError(error);
      return false;
    } finally {
      this.operation = null;
      this.update({ busy: false });
      this.scheduleRecovery();
    }
  }
  private async captureBytes() {
    this.changed();
    const bridge = this.bridge;
    const snapshot = bridge?.capture();
    if (!bridge || !snapshot || bridge.isBusy())
      throw new Error('Wait for the editor to finish before saving.');
    const result = await this.serialize(snapshot);
    if (
      this.bridge !== bridge ||
      bridge.capture()?.documentGeneration !== snapshot.documentGeneration
    ) {
      throw new Error(
        'The document was replaced while serializing. Save the current document again.',
      );
    }
    this.changed();
    return { bridge, snapshot, ...result };
  }
  private suggestedName(sourceName: string): string {
    const stem = sourceName
      .replace(/\.[^.]+$/u, '')
      .replace(/[<>:"/\\|?*]/gu, '-')
      .replace(/\p{Cc}/gu, '-')
      .replace(/[ .]+$/u, '');
    return `${Array.from(stem || 'Untitled')
      .slice(0, 100)
      .join('')}.imagevc`;
  }
  private async saveInternal(mode: SaveMode, cleanup = true): Promise<boolean> {
    if (this.view.uncertain && mode !== 'save-as') {
      this.update({ message: 'Check the file on disk or use Save As before another write.' });
      return false;
    }
    const captured = await this.captureBytes();
    const kind = mode === 'save-as' || this.view.session.location === null ? 'save-as' : mode;
    const live = this.view.session;
    const prepared = beginPersistenceOperation(setCurrentBundleHash(live, captured.hash), kind);
    this.update({
      session:
        captured.bridge.capture()?.identity === captured.snapshot.identity
          ? prepared.state
          : setCurrentBundleHash(prepared.state, live.currentBundleHash),
    });
    let verified = false;
    try {
      const result =
        kind === 'save-as'
          ? await this.adapter.saveProjectAs({
              suggestedName: this.suggestedName(captured.snapshot.sourceName),
              bytes: captured.bytes,
              bundleHash: captured.hash,
              confirmOverwrite: async (target) => {
                const decision = await this.ask({
                  title: 'Replace the selected project?',
                  message: `Replace ${target.location.displayPath ?? target.location.displayName} with the captured project? Newer edits will remain unsaved.`,
                  decisions: ['replace', 'cancel'],
                });
                return (
                  decision === 'replace' &&
                  this.bridge === captured.bridge &&
                  this.bridge.capture()?.documentGeneration === captured.snapshot.documentGeneration
                );
              },
            })
          : await this.adapter.saveProject({
              location: prepared.state.location!,
              bytes: captured.bytes,
              bundleHash: captured.hash,
              expectedFileHash: prepared.capture.expectedFileHash!,
              conflictPolicy:
                kind === 'replace-external' ? 'replace-after-confirmation' : 'fail-if-changed',
            });
      this.changed();
      if (result === null) {
        this.update({
          session: failPersistenceOperation(this.view.session, prepared.capture).state,
          message: 'Save As cancelled. Your project is unchanged.',
        });
        return false;
      }
      const completed = completeSaveProject(this.view.session, prepared.capture, result);
      if (completed.status === 'stale') return false;
      this.update({
        session: completed.state,
        name: result.location.displayName,
        uncertain: false,
        message: documentSessionIsDirty(completed.state)
          ? 'Saved the captured project. Newer changes are still unsaved.'
          : 'Project saved and verified.',
      });
      verified = true;
      if (cleanup && !documentSessionIsDirty(this.view.session)) await this.clearRecovery();
      return true;
    } catch (error) {
      if (verified) {
        this.reportError(error);
        this.update({
          message:
            'Project saved, but recovery cleanup was not acknowledged. Keep this window open or retry cleanup.',
        });
        return false;
      }
      const failed = failPersistenceOperation(this.view.session, prepared.capture);
      if (failed.status === 'stale') return false;
      this.update({ session: failed.state });
      this.reportError(error);
      if (this.view.errorCode === 'external-modification') {
        await this.inspectInternal();
      } else {
        this.update({
          uncertain: true,
          message:
            'The write has no verified receipt. Keep your work open; check the file on disk or use Save As.',
        });
      }
      return false;
    }
  }
  save = (saveAs = false): Promise<boolean> =>
    this.run(() => this.saveInternal(saveAs ? 'save-as' : 'save'));

  private async clearRecovery(preserveId: string | null = null): Promise<void> {
    if (this.view.session.recoveryId === null || this.view.session.recoveryId === preserveId)
      return;
    const prepared = beginPersistenceOperation(this.view.session, 'discard-recovery');
    this.update({ session: prepared.state });
    try {
      await this.adapter.discardRecoveryCandidate(prepared.capture.recoveryId!);
      this.changed();
      this.update({ session: completeRecoveryDiscard(this.view.session, prepared.capture).state });
    } catch (error) {
      this.update({ session: failPersistenceOperation(this.view.session, prepared.capture).state });
      throw error;
    }
  }

  private async prepareToLeave(action: string, preserveId: string | null = null): Promise<boolean> {
    this.changed();
    const bridge = this.bridge;
    const snapshot = bridge?.capture() ?? null;
    if (bridge?.isBusy()) {
      this.update({ message: 'Wait for the editor operation before continuing.' });
      return false;
    }
    if (!documentSessionNeedsCloseProtection(this.view.session) && !this.view.uncertain)
      return true;
    const decision = await this.ask({
      title: 'Keep your project changes?',
      message: `Save the complete project before you ${action}? A committed history version can still be unsaved on disk.`,
      decisions:
        this.view.uncertain || this.view.session.externalModification
          ? ['save-as', 'discard', 'cancel']
          : ['save', 'discard', 'cancel'],
    });
    this.changed();
    if (
      this.bridge !== bridge ||
      bridge?.capture()?.identity !== snapshot?.identity ||
      bridge?.isBusy()
    ) {
      this.update({ message: 'The editor changed while deciding. Your newer work is still open.' });
      return false;
    }
    if (decision === 'cancel' || decision === 'replace') return false;
    if (decision === 'save' || decision === 'save-as') {
      if (!(await this.saveInternal(decision, false))) return false;
      if (documentSessionIsDirty(this.view.session)) return false;
    } else if (decision !== 'discard') return false;
    await this.clearRecovery(preserveId);
    this.changed();
    return (
      this.bridge === bridge &&
      bridge?.capture()?.identity === snapshot?.identity &&
      !bridge?.isBusy() &&
      this.view.session.activeOperation === null
    );
  }
  confirmDocumentReplacement = (action: string): Promise<boolean> =>
    this.run(() => this.prepareToLeave(action));
  requestClose = async (): Promise<boolean> => {
    // Await a captured write before asking; its verified receipt may make this project clean.
    if (this.operation !== null) await this.operation.catch(() => false);
    return this.run(() => this.prepareToLeave('close ImageVC'));
  };

  private async openInternal(read: () => Promise<OpenProjectResult | null>): Promise<boolean> {
    this.changed();
    const bridge = this.bridge;
    if (!bridge || bridge.isBusy()) return false;
    if (this.seen) await this.serialize(this.seen);
    this.changed();
    const identity = bridge.capture()?.identity;
    const prepared = beginPersistenceOperation(this.view.session, 'open');
    this.update({ session: prepared.state });
    let result: OpenProjectResult;
    let project: PreparedEditorDocument;
    try {
      const selected = await read();
      if (selected === null) {
        this.update({ message: 'Open cancelled. Your project is unchanged.' });
        return false;
      }
      result = selected;
      project = await bridge.prepareOpen(result.bytes, result.location.displayName);
      if ((await hashProjectBytes(result.bytes)) !== result.fileHash)
        throw new Error('Opened bytes do not match the file receipt.');
      this.changed();
      if (
        this.bridge !== bridge ||
        bridge.capture()?.identity !== identity ||
        bridge.isBusy() ||
        !isPersistenceOperationCurrent(this.view.session, prepared.capture)
      ) {
        this.update({
          message: 'The editor changed while opening. The selected project was not applied.',
        });
        return false;
      }
    } finally {
      this.update({ session: failPersistenceOperation(this.view.session, prepared.capture).state });
    }
    if (!(await this.prepareToLeave('open another project'))) return false;
    if (this.bridge !== bridge || bridge.capture()?.identity !== identity) return false;
    const applying = beginPersistenceOperation(this.view.session, 'open');
    const completed = completeOpenProject(applying.state, applying.capture, {
      location: result.location,
      fileHash: result.fileHash,
      validatedBundleHash: result.fileHash,
      observedAtEpochMs: result.observedAtEpochMs,
    });
    this.applyPrepared(project, completed.state);
    this.update({ message: 'Project opened after complete validation.', errorCode: null });
    return true;
  }
  private applyPrepared(project: PreparedEditorDocument, session: DocumentSessionState): void {
    this.applying = true;
    try {
      project.apply();
    } finally {
      this.applying = false;
    }
    this.seen = this.bridge?.capture() ?? null;
    this.recoveryAttempt = null;
    this.update({
      session: this.seen ? setCurrentBundleHash(session, null) : session,
      available: this.seen !== null,
      name: session.location?.displayName ?? project.sourceName,
      uncertain: false,
      editorBusy: this.bridge?.isBusy() ?? false,
    });
    const snapshot = this.seen;
    const bridge = this.bridge;
    if (snapshot)
      void this.serialize(snapshot).then(
        ({ hash }) => {
          if (this.bridge === bridge && this.seen?.identity === snapshot.identity) {
            this.update({ session: setCurrentBundleHash(this.view.session, hash) });
            this.scheduleRecovery();
          }
        },
        (error: unknown) => {
          if (this.bridge === bridge && this.seen?.identity === snapshot.identity)
            this.reportError(error);
        },
      );
  }
  open = (): Promise<boolean> =>
    this.run(() => this.openInternal(() => this.adapter.openProject()));
  reopen = (): Promise<boolean> =>
    this.run(async () => {
      const location = this.view.session.location;
      return location ? this.openInternal(() => this.adapter.readProject(location)) : false;
    });
  private async inspectInternal(): Promise<boolean> {
    const location = this.view.session.location;
    if (!location) return false;
    const session = this.view.session;
    const bridge = this.bridge;
    const generation = bridge?.capture()?.documentGeneration;
    const isCurrent = () =>
      this.bridge === bridge &&
      bridge?.capture()?.documentGeneration === generation &&
      this.view.session.location?.token === location.token;
    try {
      const result = await this.adapter.readProject(location);
      if (!isCurrent()) return false;
      this.update({
        session: recordExternalModification(
          this.view.session,
          result.fileHash,
          result.observedAtEpochMs,
        ),
        uncertain: false,
        message:
          result.fileHash === session.persistedBundleHash
            ? 'The project on disk matches the last verified save.'
            : 'This project changed on disk. Choose Reopen, Save As, or a confirmed replacement.',
      });
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      this.update({ uncertain: true });
      this.reportError(error);
      return false;
    }
  }
  inspect = (): Promise<boolean> => this.run(() => this.inspectInternal());
  replaceExternal = (): Promise<boolean> =>
    this.run(async () => {
      const conflict = this.view.session.externalModification;
      const location = this.view.session.location;
      const snapshot = this.bridge?.capture();
      if (!conflict || !location || this.view.uncertain) return false;
      const decision = await this.ask({
        title: 'Replace the changed project?',
        message: `Replace the observed version at ${location.displayPath ?? location.displayName}? A further external change will stop this write.`,
        decisions: ['replace', 'cancel'],
      });
      this.changed();
      if (
        decision !== 'replace' ||
        this.view.session.externalModification !== conflict ||
        this.bridge?.capture()?.identity !== snapshot?.identity
      )
        return false;
      return this.saveInternal('replace-external');
    });
  showLocation = (): Promise<boolean> =>
    this.run(async () => {
      const location = this.view.session.location;
      if (!location) return false;
      await this.adapter.showProjectLocation(location);
      return true;
    });
  selectImage = (): void => {
    if (!this.view.busy && !this.bridge?.isBusy()) this.bridge?.selectImage();
  };
  exportPng = (): Promise<boolean> =>
    this.run(async () => {
      if (!this.bridge || this.bridge.isBusy() || !this.bridge.capture()) return false;
      await this.bridge.exportPng();
      return true;
    });

  writeRecovery = (): Promise<boolean> =>
    this.run(async () => {
      const captured = await this.captureBytes();
      this.recoveryAttempt = captured.snapshot.identity;
      const live = this.view.session;
      const prepared = beginPersistenceOperation(
        setCurrentBundleHash(live, captured.hash),
        'write-recovery',
      );
      this.update({
        session:
          captured.bridge.capture()?.identity === captured.snapshot.identity
            ? prepared.state
            : setCurrentBundleHash(prepared.state, live.currentBundleHash),
      });
      try {
        const result = await this.adapter.writeRecovery({
          currentRecoveryId: prepared.capture.recoveryId,
          displayName: this.view.name,
          sourceDisplayName: captured.snapshot.sourceName,
          bytes: captured.bytes,
          bundleHash: captured.hash,
        });
        this.changed();
        const completed = completeRecoveryWrite(this.view.session, prepared.capture, result);
        this.update({ session: completed.state });
        return completed.status === 'applied';
      } catch (error) {
        this.update({
          session: failPersistenceOperation(this.view.session, prepared.capture).state,
        });
        throw error;
      }
    });
  private async loadRecoveryPage(
    index: number,
    cursor: string | null,
    show: boolean,
  ): Promise<boolean> {
    const page = await this.adapter.listRecoveryPage(cursor);
    this.cursors = [...this.cursors.slice(0, index), cursor];
    this.update({
      recovery: page,
      recoveryPage: index,
      review: null,
      recoveryOpen: show || page.candidates.length > 0 || page.rejected.length > 0,
    });
    return true;
  }
  refreshRecovery = (show = true): Promise<boolean> =>
    this.run(() => this.loadRecoveryPage(0, null, show));
  nextRecoveryPage = (): Promise<boolean> =>
    this.run(async () => {
      const cursor = this.view.recovery.nextCursor;
      return cursor === null
        ? false
        : this.loadRecoveryPage(this.view.recoveryPage + 1, cursor, true);
    });
  previousRecoveryPage = (): Promise<boolean> =>
    this.run(async () =>
      this.view.recoveryPage === 0
        ? false
        : this.loadRecoveryPage(
            this.view.recoveryPage - 1,
            this.cursors[this.view.recoveryPage - 1]!,
            true,
          ),
    );
  hideRecovery = (): void => {
    this.update({ recoveryOpen: false, review: null });
  };
  private async readRecovery(candidate: RecoveryCandidate, bridge: EditorDocumentBridge) {
    const result = await this.adapter.readRecoveryCandidate(candidate.id);
    if (
      result.bundleHash !== candidate.bundleHash ||
      result.bytes.byteLength !== candidate.byteLength ||
      result.createdAtEpochMs !== candidate.createdAtEpochMs ||
      (await hashProjectBytes(result.bytes)) !== candidate.bundleHash
    ) {
      throw new Error('The recovery record changed or does not match its verified listing.');
    }
    return bridge.prepareOpen(result.bytes, candidate.displayName);
  }
  reviewRecovery = (id: string): Promise<boolean> =>
    this.run(async () => {
      const candidate = this.view.recovery.candidates.find((entry) => entry.id === id);
      const bridge = this.bridge;
      if (!candidate || !bridge) return false;
      this.update({ review: null });
      const project = await this.readRecovery(candidate, bridge);
      if (this.bridge !== bridge) return false;
      this.update({
        review: {
          candidate,
          sourceName: project.sourceName,
          branches: project.branches,
          revisionCount: project.revisionCount,
          hasPendingWork: project.hasPendingWork,
        },
      });
      return true;
    });
  restoreRecovery = (): Promise<boolean> =>
    this.run(async () => {
      const review = this.view.review;
      const bridge = this.bridge;
      if (!review || !bridge || bridge.isBusy()) return false;
      const identity = bridge.capture()?.identity;
      const project = await this.readRecovery(review.candidate, bridge);
      if (this.bridge !== bridge || bridge.capture()?.identity !== identity || bridge.isBusy())
        return false;
      if (!(await this.prepareToLeave('restore this recovery', review.candidate.id))) return false;
      if (this.bridge !== bridge || bridge.capture()?.identity !== identity) return false;
      this.applyPrepared(project, {
        ...createDocumentSessionState(review.candidate.bundleHash),
        recoveryId: review.candidate.id,
      });
      this.update({
        review: null,
        message: 'Recovery restored. Use Save As to choose a project location.',
      });
      return true;
    });
  discardRecovery = (id: string): Promise<boolean> =>
    this.run(async () => {
      const candidate = this.view.recovery.candidates.find((entry) => entry.id === id);
      if (!candidate) return false;
      const decision = await this.ask({
        title: 'Discard this recovery?',
        message: `Delete the recovery copy for ${candidate.displayName}? The open editor will be kept.`,
        decisions: ['discard', 'cancel'],
      });
      if (decision !== 'discard') return false;
      if (this.view.session.recoveryId === id) await this.clearRecovery();
      else await this.adapter.discardRecoveryCandidate(id);
      this.update({
        recovery: {
          ...this.view.recovery,
          candidates: this.view.recovery.candidates.filter((entry) => entry.id !== id),
        },
        review: this.view.review?.candidate.id === id ? null : this.view.review,
        message: 'Recovery deletion confirmed. The open editor is unchanged.',
      });
      return true;
    });
}
