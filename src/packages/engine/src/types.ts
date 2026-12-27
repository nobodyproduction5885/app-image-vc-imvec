import type { Hash } from './domain/manifest.js';

export type { Blend, BlendMode, Hash, Layer, Manifest } from './domain/manifest.js';

const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

export const isHash = (value: unknown): value is Hash =>
  typeof value === 'string' && HASH_PATTERN.test(value);

export const parseHash = (value: unknown): Hash => {
  if (!isHash(value)) {
    throw new Error(
      'Expected a SHA-256 content hash in the form sha256:<64 lowercase hex characters>.',
    );
  }
  return value;
};
