import { describe, it, expect, afterEach } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promises as fs } from 'node:fs';
import type { Hash } from '@imagevc/engine';
import { FileBlobStore, MemoryBlobStore } from '../src/index';

const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length) {
    const dir = tempRoots.pop();
    if (!dir) continue;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

const createTempDir = async () => {
  const id = Math.random().toString(16).slice(2);
  const dir = join(tmpdir(), `imagevc-${id}`);
  await fs.mkdir(dir, { recursive: true });
  tempRoots.push(dir);
  return dir;
};

describe('MemoryBlobStore', () => {
  it('stores and retrieves blobs in-memory', async () => {
    const store = new MemoryBlobStore();
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await store.put(bytes);
    const roundTrip = await store.get(hash);
    expect(Array.from(roundTrip)).toEqual(Array.from(bytes));
  });
});

describe('FileBlobStore', () => {
  it('deduplicates identical writes on disk', async () => {
    const root = await createTempDir();
    const store = new FileBlobStore(root);
    const payload = new Uint8Array([9, 8, 7, 6]);

    const hashA = await store.put(payload);
    const hashB = await store.put(payload);
    expect(hashA).toBe(hashB);

    const digest = hashA.replace('sha256:', '');
    const filePath = join(root, digest.slice(0, 2), digest.slice(2, 4), digest);
    const stat = await fs.stat(filePath);
    expect(stat.isFile()).toBe(true);

    const contents = await store.get(hashA);
    expect(Array.from(contents)).toEqual(Array.from(payload));
  });

  it('throws when blob missing on disk', async () => {
    const root = await createTempDir();
    const store = new FileBlobStore(root);
    const missing = `sha256:${'0'.repeat(64)}` as Hash;
    await expect(store.get(missing)).rejects.toThrow(/missing blob/);
  });
});
