import { createHash } from 'crypto';

import type { Hash, Layer, Manifest } from '../../domain/manifest.js';

/**
 * Compute a deterministic SHA-256 digest and tag it with the repository prefix.
 *
 * @param input - Buffer or string payload to hash.
 * @returns Hash formatted as `sha256:<hex>`.
 */
export const sha256hex = (input: Buffer | string): Hash =>
  `sha256:${createHash('sha256').update(input).digest('hex')}`;

/**
 * Hash a normalized plan payload using canonical serialization.
 */
export const hashPlan = (
  plan: { base: Manifest['baseImage']; layers: Layer[] },
  canonicalize: (value: unknown) => string,
): Hash => sha256hex(canonicalize(plan));
