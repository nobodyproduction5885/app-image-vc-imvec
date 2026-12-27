export const PROJECT_PERSISTENCE_CONTRACT_VERSION = 1 as const;
export const MAX_PERSISTED_PROJECT_BYTES = 128 * 1024 * 1024;
export const MAX_PROJECT_LOCATION_TOKEN_LENGTH = 4096;
export const MAX_PROJECT_DISPLAY_NAME_LENGTH = 512;
export const MAX_PROJECT_DISPLAY_PATH_LENGTH = 32_768;
export const MAX_RECOVERY_IDENTIFIER_LENGTH = 256;

const SHA256_PATTERN = /^sha256:[0-9a-f]{64}$/u;

const projectContentHashBrand: unique symbol = Symbol('ProjectContentHash');
export type ProjectContentHash = `sha256:${string}` & {
  readonly [projectContentHashBrand]: true;
};

export type ProjectPersistenceMode = 'browser-download' | 'desktop-filesystem';

export interface ProjectPersistenceCapabilities {
  readonly mode: ProjectPersistenceMode;
  readonly durableLocation: boolean;
  readonly nativeDialogs: boolean;
  readonly atomicReplace: boolean;
  readonly recovery: boolean;
  readonly showLocation: boolean;
}

export interface ProjectLocation {
  readonly token: string;
  readonly displayName: string;
  readonly displayPath: string | null;
}

export interface OpenProjectResult {
  readonly location: ProjectLocation;
  readonly bytes: Uint8Array;
  readonly fileHash: ProjectContentHash;
  readonly observedAtEpochMs: number;
}

export interface ValidatedOpenProjectResult {
  readonly location: ProjectLocation;
  readonly fileHash: ProjectContentHash;
  readonly validatedBundleHash: ProjectContentHash;
  readonly observedAtEpochMs: number;
}

export type SaveConflictPolicy = 'fail-if-changed' | 'replace-after-confirmation';

export interface SaveProjectInput {
  readonly location: ProjectLocation;
  readonly bytes: Uint8Array;
  readonly bundleHash: ProjectContentHash;
  readonly expectedFileHash: ProjectContentHash;
  readonly conflictPolicy: SaveConflictPolicy;
}

export interface SaveProjectAsInput {
  readonly suggestedName: string;
  readonly bytes: Uint8Array;
  readonly bundleHash: ProjectContentHash;
  /** Called only after destination selection, with an immutable observed target. */
  readonly confirmOverwrite?: (target: {
    readonly location: ProjectLocation;
    readonly fileHash: ProjectContentHash;
  }) => Promise<boolean>;
}

export interface SaveProjectResult {
  readonly location: ProjectLocation;
  readonly fileHash: ProjectContentHash;
  readonly savedAtEpochMs: number;
}

export interface RecoveryCandidate {
  readonly id: string;
  readonly displayName: string;
  readonly sourceDisplayName: string | null;
  readonly bundleHash: ProjectContentHash;
  readonly byteLength: number;
  readonly createdAtEpochMs: number;
}

export interface ReadRecoveryResult {
  readonly bytes: Uint8Array;
  readonly bundleHash: ProjectContentHash;
  readonly createdAtEpochMs: number;
}

export interface WriteRecoveryInput {
  readonly currentRecoveryId: string | null;
  readonly displayName: string;
  readonly sourceDisplayName: string | null;
  readonly bytes: Uint8Array;
  readonly bundleHash: ProjectContentHash;
}

export interface WriteRecoveryResult {
  readonly id: string;
  readonly bundleHash: ProjectContentHash;
  readonly savedAtEpochMs: number;
}

export interface ProjectPersistenceAdapter {
  readonly capabilities: ProjectPersistenceCapabilities;
  openProject(): Promise<OpenProjectResult | null>;
  saveProject(input: SaveProjectInput): Promise<SaveProjectResult>;
  saveProjectAs(input: SaveProjectAsInput): Promise<SaveProjectResult | null>;
  listRecoveryCandidates(): Promise<readonly RecoveryCandidate[]>;
  readRecoveryCandidate(id: string): Promise<ReadRecoveryResult>;
  writeRecovery(input: WriteRecoveryInput): Promise<WriteRecoveryResult>;
  discardRecoveryCandidate(id: string): Promise<void>;
  showProjectLocation(location: ProjectLocation): Promise<void>;
}

export type ProjectPersistenceErrorCode =
  | 'adapter-contract-violation'
  | 'invalid-bytes'
  | 'invalid-hash'
  | 'invalid-location'
  | 'invalid-recovery-id'
  | 'invalid-timestamp'
  | 'operation-in-progress'
  | 'operation-precondition';

export class ProjectPersistenceError extends Error {
  readonly code: ProjectPersistenceErrorCode;

  constructor(code: ProjectPersistenceErrorCode, message: string) {
    super(message);
    this.name = 'ProjectPersistenceError';
    this.code = code;
  }
}

const assertBoundedString = (
  value: unknown,
  label: string,
  maximumLength: number,
  allowBlank: boolean,
): string => {
  if (typeof value !== 'string') {
    throw new ProjectPersistenceError('invalid-location', `${label} must be a string.`);
  }
  if (value.includes('\0')) {
    throw new ProjectPersistenceError('invalid-location', `${label} must not contain a null byte.`);
  }
  if ((!allowBlank && value.trim().length === 0) || value.length > maximumLength) {
    throw new ProjectPersistenceError(
      'invalid-location',
      `${label} must contain 1–${maximumLength} characters.`,
    );
  }
  return value;
};

export const parseProjectContentHash = (value: unknown): ProjectContentHash => {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new ProjectPersistenceError(
      'invalid-hash',
      'Project content hashes must use sha256 followed by 64 lowercase hexadecimal characters.',
    );
  }
  return value as ProjectContentHash;
};

export const validateProjectLocation = (value: ProjectLocation): ProjectLocation => ({
  token: assertBoundedString(
    value.token,
    'Project location token',
    MAX_PROJECT_LOCATION_TOKEN_LENGTH,
    false,
  ),
  displayName: assertBoundedString(
    value.displayName,
    'Project display name',
    MAX_PROJECT_DISPLAY_NAME_LENGTH,
    false,
  ).trim(),
  displayPath:
    value.displayPath === null
      ? null
      : assertBoundedString(
          value.displayPath,
          'Project display path',
          MAX_PROJECT_DISPLAY_PATH_LENGTH,
          false,
        ),
});

export const validateRecoveryIdentifier = (value: unknown): string => {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > MAX_RECOVERY_IDENTIFIER_LENGTH ||
    value.includes('\0')
  ) {
    throw new ProjectPersistenceError(
      'invalid-recovery-id',
      `Recovery identifiers must contain 1–${MAX_RECOVERY_IDENTIFIER_LENGTH} safe characters.`,
    );
  }
  return value;
};

export const validatePersistenceTimestamp = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ProjectPersistenceError(
      'invalid-timestamp',
      'Persistence timestamps must be non-negative safe-integer milliseconds.',
    );
  }
  return value;
};

export const validateProjectBytes = (value: Uint8Array): Uint8Array => {
  if (!(value instanceof Uint8Array) || value.byteLength === 0) {
    throw new ProjectPersistenceError('invalid-bytes', 'Project bytes must be non-empty.');
  }
  if (value.byteLength > MAX_PERSISTED_PROJECT_BYTES) {
    throw new ProjectPersistenceError(
      'invalid-bytes',
      `Project bytes exceed the ${MAX_PERSISTED_PROJECT_BYTES}-byte persistence limit.`,
    );
  }
  return Uint8Array.from(value);
};
