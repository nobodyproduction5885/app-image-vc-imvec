import {
  MAX_PERSISTED_PROJECT_BYTES,
  ProjectPersistenceError,
  parseProjectContentHash,
  validatePersistenceTimestamp,
  type ProjectContentHash,
} from '@imagevc/project-persistence';

const READ_MAGIC = new TextEncoder().encode('IMAGEVCR');
const WRITE_MAGIC = new TextEncoder().encode('IMAGEVCW');
const READ_HEADER_BYTES = 49;
const WRITE_HEADER_BYTES = 13;
const MAX_METADATA_BYTES = 64 * 1024;

const invalid = (message: string): never => {
  throw new ProjectPersistenceError('adapter-contract-violation', message);
};

export const hashProjectBytes = async (bytes: Uint8Array): Promise<ProjectContentHash> => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes)));
  return parseProjectContentHash(
    `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')}`,
  );
};

export const encodeProjectWrite = (
  metadata: Readonly<Record<string, unknown>>,
  bytes: Uint8Array,
): Uint8Array => {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > MAX_PERSISTED_PROJECT_BYTES
  ) {
    return invalid('Project bytes are outside the native IPC bounds.');
  }
  const encoded = new TextEncoder().encode(JSON.stringify(metadata));
  if (encoded.byteLength === 0 || encoded.byteLength > MAX_METADATA_BYTES) {
    return invalid('Project metadata exceeds the native IPC limit.');
  }
  const envelope = new Uint8Array(WRITE_HEADER_BYTES + encoded.byteLength + bytes.byteLength);
  envelope.set(WRITE_MAGIC);
  envelope[8] = 1;
  new DataView(envelope.buffer).setUint32(9, encoded.byteLength, false);
  envelope.set(encoded, WRITE_HEADER_BYTES);
  envelope.set(bytes, WRITE_HEADER_BYTES + encoded.byteLength);
  return envelope;
};

export const parseProjectRead = async (
  value: unknown,
): Promise<{
  readonly bytes: Uint8Array;
  readonly fileHash: ProjectContentHash;
  readonly observedAtEpochMs: number;
}> => {
  const envelope =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : value instanceof Uint8Array
        ? value
        : invalid('Expected a binary project response.');
  if (
    envelope.byteLength <= READ_HEADER_BYTES ||
    envelope.byteLength > READ_HEADER_BYTES + MAX_PERSISTED_PROJECT_BYTES
  ) {
    return invalid('Invalid binary project response length.');
  }
  if (READ_MAGIC.some((byte, index) => envelope[index] !== byte) || envelope[8] !== 1) {
    return invalid('Invalid or unsupported binary project response header.');
  }
  const view = new DataView(envelope.buffer, envelope.byteOffset, envelope.byteLength);
  const timestamp = view.getBigUint64(9, false);
  if (timestamp > BigInt(Number.MAX_SAFE_INTEGER)) return invalid('Unsafe native timestamp.');
  const declared = parseProjectContentHash(
    `sha256:${Array.from(envelope.subarray(17, READ_HEADER_BYTES), (byte) => byte.toString(16).padStart(2, '0')).join('')}`,
  );
  // Snapshot before asynchronous hashing so a caller cannot change the bytes afterward.
  const bytes = Uint8Array.from(envelope.subarray(READ_HEADER_BYTES));
  if ((await hashProjectBytes(bytes)) !== declared)
    return invalid('Native response digest does not match its project bytes.');
  return {
    bytes,
    fileHash: declared,
    observedAtEpochMs: validatePersistenceTimestamp(Number(timestamp)),
  };
};
