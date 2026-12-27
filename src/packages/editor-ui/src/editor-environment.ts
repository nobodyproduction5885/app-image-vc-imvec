export interface EditorProjectSnapshot {
  readonly identity: object;
  readonly documentGeneration: number;
  readonly sourceName: string;
  serialize(): Promise<Uint8Array>;
}

export interface PreparedEditorDocument {
  readonly sourceName: string;
  readonly branches: readonly string[];
  readonly revisionCount: number;
  readonly hasPendingWork: boolean;
  apply(): void;
}

/** The shared editor validates portable content; the host owns local persistence authority. */
export interface EditorDocumentBridge {
  capture(): EditorProjectSnapshot | null;
  isBusy(): boolean;
  prepareOpen(bytes: Uint8Array, displayName: string): Promise<PreparedEditorDocument>;
  selectImage(): void;
  exportPng(): Promise<void>;
}

export interface EditorEnvironment {
  connect(bridge: EditorDocumentBridge | null): void;
  changed(): void;
  confirmDocumentReplacement(action: string): Promise<boolean>;
  open(): Promise<unknown>;
}
