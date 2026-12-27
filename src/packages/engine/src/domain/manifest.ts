import type { CanonicalObject, CanonicalValue } from '@imagevc/shared';

/** Canonical hash format used across manifests, plans, and blob stores. */
export type Hash = `sha256:${string}`;

/** Supported compositing modes for layer blending. */
export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay' | 'softlight';

/** Layer blending metadata aligned with common compositing modes. */
export interface Blend extends CanonicalObject {
  mode: BlendMode;
  opacity: number;
  mask?: Hash;
}

/** Declarative description of a single layer in a manifest. */
export interface Layer extends CanonicalObject {
  id: string;
  type: 'raster' | 'vector' | 'adjustment';
  op?: string;
  params?: CanonicalValue;
  blend?: Blend;
  source?: string;
}

/** Root manifest schema consumed by the engine and CLI. */
export interface Manifest {
  version: 1;
  baseImage: { blob: Hash; colorSpace: string; dimensions: [number, number] };
  layers: Layer[];
}
