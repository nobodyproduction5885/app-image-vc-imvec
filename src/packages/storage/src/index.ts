import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

import { parseHash, type Hash } from '@imagevc/engine';

export interface BlobStore {
  put(bytes: Uint8Array): Promise<Hash>;
  get(hash: Hash): Promise<Uint8Array>;
}

export interface RefStore {
  getRef(name: string): Promise<string | null>;
  setRef(name: string, id: string): Promise<void>;
}

const HASH_PREFIX = 'sha256:';
const NO_FOLLOW = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;

export const computeBlobHash = (bytes: Uint8Array): Hash => {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Blob bytes must be a Uint8Array.');
  }
  const snapshot = new Uint8Array(bytes);
  const digest = createHash('sha256').update(snapshot).digest('hex');
  return parseHash(`${HASH_PREFIX}${digest}`);
};

const pathIsWithin = (root: string, candidate: string): boolean => {
  const rootPrefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate === root || candidate.startsWith(rootPrefix);
};

const requireDirectory = async (
  path: string,
  rootRealPath: string,
  label: string,
): Promise<string> => {
  const stat = await fs.lstat(path);
  if (stat.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link.`);
  if (!stat.isDirectory()) throw new Error(`${label} must be a directory.`);

  const realPath = await fs.realpath(path);
  if (!pathIsWithin(rootRealPath, realPath)) {
    throw new Error(`${label} escapes the configured storage root.`);
  }
  return realPath;
};

const prepareRoot = async (root: string, create: boolean): Promise<string> => {
  const rootPath = resolve(root);
  if (create) await fs.mkdir(rootPath, { recursive: true, mode: 0o700 });

  const stat = await fs.lstat(rootPath);
  if (stat.isSymbolicLink()) {
    throw new Error('The configured storage root must not be a symbolic link.');
  }
  if (!stat.isDirectory()) throw new Error('The configured storage root must be a directory.');
  return fs.realpath(rootPath);
};

const prepareShard = async (
  path: string,
  rootRealPath: string,
  label: string,
  create: boolean,
): Promise<string> => {
  if (create) {
    try {
      await fs.mkdir(path, { mode: 0o700 });
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== 'EEXIST') throw error;
    }
  }
  return requireDirectory(path, rootRealPath, label);
};

const resolveBlobPath = async (root: string, hashValue: Hash, create: boolean): Promise<string> => {
  const hash = parseHash(hashValue);
  const digest = hash.slice(HASH_PREFIX.length);
  const rootRealPath = await prepareRoot(root, create);
  const first = resolve(rootRealPath, digest.slice(0, 2));
  const firstRealPath = await prepareShard(first, rootRealPath, 'First blob shard', create);
  const second = resolve(firstRealPath, digest.slice(2, 4));
  const secondRealPath = await prepareShard(second, rootRealPath, 'Second blob shard', create);
  const path = resolve(secondRealPath, digest);

  if (!pathIsWithin(rootRealPath, path)) {
    throw new Error('Blob path escapes the configured storage root.');
  }
  return path;
};

const verifyHash = (expected: Hash, bytes: Uint8Array): void => {
  const actual = computeBlobHash(bytes);
  if (actual !== expected) {
    throw new Error(`Blob integrity mismatch for ${expected}; actual digest is ${actual}.`);
  }
};

const readBlobFile = async (path: string): Promise<Uint8Array> => {
  const pathStat = await fs.lstat(path);
  if (pathStat.isSymbolicLink()) throw new Error('Blob files must not be symbolic links.');
  if (!pathStat.isFile()) throw new Error('Blob path does not reference a regular file.');

  let handle: FileHandle;
  try {
    handle = await fs.open(path, constants.O_RDONLY | NO_FOLLOW);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ELOOP') {
      throw new Error('Blob files must not be symbolic links.');
    }
    throw error;
  }

  try {
    const openedStat = await handle.stat();
    if (!openedStat.isFile()) throw new Error('Blob path does not reference a regular file.');
    const data = await handle.readFile();
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  } finally {
    await handle.close();
  }
};

export class MemoryBlobStore implements BlobStore {
  private readonly m = new Map<Hash, Uint8Array>();

  async put(bytes: Uint8Array): Promise<Hash> {
    const snapshot = new Uint8Array(bytes);
    const hash = computeBlobHash(snapshot);
    this.m.set(hash, snapshot);
    return hash;
  }

  async get(hashValue: Hash): Promise<Uint8Array> {
    const hash = parseHash(hashValue);
    const stored = this.m.get(hash);
    if (!stored) throw new Error(`missing blob ${hash}`);
    const bytes = new Uint8Array(stored);
    verifyHash(hash, bytes);
    return bytes;
  }
}

export class FileBlobStore implements BlobStore {
  constructor(private readonly root: string) {}

  async put(bytes: Uint8Array): Promise<Hash> {
    const snapshot = new Uint8Array(bytes);
    const hash = computeBlobHash(snapshot);
    const path = await resolveBlobPath(this.root, hash, true);
    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW,
        0o600,
      );
      await handle.writeFile(snapshot);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ELOOP') throw new Error('Blob files must not be symbolic links.');
      if (code !== 'EEXIST') throw error;
      const existing = await this.get(hash);
      verifyHash(hash, existing);
    } finally {
      await handle?.close();
    }
    return hash;
  }

  async get(hashValue: Hash): Promise<Uint8Array> {
    const hash = parseHash(hashValue);
    try {
      const path = await resolveBlobPath(this.root, hash, false);
      const bytes = await readBlobFile(path);
      verifyHash(hash, bytes);
      return bytes;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        throw new Error(`missing blob ${hash}`);
      }
      throw error;
    }
  }
}
