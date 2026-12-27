import type { CanonicalValue } from '@imagevc/shared';

import type { Layer, Manifest } from '../../domain/manifest.js';

type StructuredClone = <T>(value: T) => T;

const globalWithStructuredClone = globalThis as typeof globalThis & {
  structuredClone?: StructuredClone;
};

const structuredCloneFn =
  typeof globalWithStructuredClone.structuredClone === 'function'
    ? globalWithStructuredClone.structuredClone
    : undefined;

/**
 * Clone canonical JSON values while preserving exact structure.
 * Falls back to JSON serialization when {@link structuredClone} is unavailable.
 */
export const cloneCanonicalValue = <T>(value: T): T => {
  if (value === undefined) return value;
  if (structuredCloneFn) return structuredCloneFn(value);
  return JSON.parse(JSON.stringify(value)) as T;
};

/** Clone a manifest layer ensuring nested canonical data is copied. */
export const cloneLayer = (layer: Layer): Layer => {
  const cloned: Layer = { ...layer };
  if (layer.params !== undefined) {
    cloned.params = cloneCanonicalValue(layer.params as CanonicalValue);
  }
  if (layer.blend) cloned.blend = { ...layer.blend };
  return cloned;
};

/** Clone base image metadata including tuple dimensions. */
export const cloneBaseImage = (base: Manifest['baseImage']): Manifest['baseImage'] => {
  const [width, height] = base.dimensions;
  return {
    ...base,
    dimensions: [width, height] as Manifest['baseImage']['dimensions'],
  };
};

/** Deep clone the entire manifest for defensive immutability. */
export const cloneManifest = (manifest: Manifest): Manifest => ({
  version: manifest.version,
  baseImage: cloneBaseImage(manifest.baseImage),
  layers: manifest.layers.map(cloneLayer),
});
