import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { computeBlobHash, FileBlobStore, MemoryBlobStore } from '../dist/index.js';

const bytes = Uint8Array.from([1, 2, 3, 4, 5]);
const digest = createHash('sha256').update(bytes).digest('hex');
const hash = `sha256:${digest}`;
const firstShard = (root) => join(root, digest.slice(0, 2));
const secondShard = (root) => join(firstShard(root), digest.slice(2, 4));
const blobPath = (root) => join(secondShard(root), digest);

const withTempDirectory = async (callback) => {
  const root = await mkdtemp(join(tmpdir(), 'imagevc-storage-'));
  try {
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

const withTwoTempDirectories = async (callback) => {
  const root = await mkdtemp(join(tmpdir(), 'imagevc-storage-'));
  const outside = await mkdtemp(join(tmpdir(), 'imagevc-outside-'));
  try {
    await callback(root, outside);
  } finally {
    await Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(outside, { recursive: true, force: true }),
    ]);
  }
};

test('computeBlobHash hashes exact bytes with known SHA-256 answers', () => {
  assert.equal(
    computeBlobHash(new Uint8Array()),
    'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    computeBlobHash(new TextEncoder().encode('abc')),
    'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.throws(() => computeBlobHash([1, 2, 3]), /Uint8Array/);
});

test('memory storage round-trips immutable bytes and rejects malformed hashes', async () => {
  const store = new MemoryBlobStore();
  const callerBytes = new Uint8Array(bytes);
  const put = store.put(callerBytes);
  callerBytes.fill(9);

  assert.equal(await put, hash);
  assert.deepEqual(await store.get(hash), bytes);

  await assert.rejects(store.get(`sha256:${'a'.repeat(60)}../x`), /SHA-256 content hash/);
});

test('file storage writes beneath the configured root and verifies bytes on read', async () => {
  await withTempDirectory(async (root) => {
    const store = new FileBlobStore(root);
    const callerBytes = new Uint8Array(bytes);
    const put = store.put(callerBytes);
    callerBytes.fill(9);

    assert.equal(await put, hash);
    assert.deepEqual(await store.get(hash), bytes);

    await writeFile(blobPath(root), Uint8Array.from([9, 9, 9]));
    await assert.rejects(store.get(hash), /Blob integrity mismatch/);
  });
});

test('file storage rejects a corrupted existing blob instead of trusting EEXIST', async () => {
  await withTempDirectory(async (root) => {
    const path = blobPath(root);
    await mkdir(secondShard(root), { recursive: true });
    await writeFile(path, Uint8Array.from([9, 9, 9]));

    const store = new FileBlobStore(root);
    await assert.rejects(store.put(bytes), /Blob integrity mismatch/);
  });
});

test('file storage rejects malformed hash strings before filesystem access', async () => {
  await withTempDirectory(async (root) => {
    const store = new FileBlobStore(root);
    await assert.rejects(store.get('sha256:../outside'), /SHA-256 content hash/);
    await assert.rejects(store.get(`sha256:${'A'.repeat(64)}`), /SHA-256 content hash/);
  });
});

test(
  'file storage rejects symlinked shard directories',
  { skip: process.platform === 'win32' },
  async () => {
    await withTwoTempDirectories(async (root, outside) => {
      await symlink(outside, firstShard(root), 'dir');
      const store = new FileBlobStore(root);

      await assert.rejects(store.get(hash), /symbolic link/);
      await assert.rejects(store.put(bytes), /symbolic link/);
    });
  },
);

test(
  'file storage rejects symlinked blob files on reads and duplicate writes',
  { skip: process.platform === 'win32' },
  async () => {
    await withTwoTempDirectories(async (root, outside) => {
      await mkdir(secondShard(root), { recursive: true });
      const outsideFile = join(outside, 'outside.bin');
      await writeFile(outsideFile, bytes);
      await symlink(outsideFile, blobPath(root), 'file');

      const store = new FileBlobStore(root);
      await assert.rejects(store.get(hash), /symbolic link/);
      await assert.rejects(store.put(bytes), /symbolic link/);
    });
  },
);

test(
  'file storage rejects a configured root that is itself a symlink',
  { skip: process.platform === 'win32' },
  async () => {
    await withTwoTempDirectories(async (root, outside) => {
      const linkedRoot = join(root, 'linked-root');
      await symlink(outside, linkedRoot, 'dir');
      const store = new FileBlobStore(linkedRoot);

      await assert.rejects(store.put(bytes), /storage root must not be a symbolic link/);
    });
  },
);
