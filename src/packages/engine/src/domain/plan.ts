import type { Hash, Manifest, Layer } from './manifest.js';

/**
 * Deterministic render blueprint generated from a manifest.
 *
 * A plan freezes the layer ordering, base metadata, and stable hash so
 * renderers can produce reproducible tiles even when the manifest changes.
 */
export interface Plan {
  hash: Hash;
  layers: Layer[];
  base: Manifest['baseImage'];
}
