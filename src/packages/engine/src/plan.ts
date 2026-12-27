import type { Hash, Layer, Manifest } from './types.js';

export interface Plan {
  hash: Hash;
  layers: Layer[];
  base: Manifest['baseImage'];
}
