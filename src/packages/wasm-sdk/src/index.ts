import { canonical } from '@imagevc/shared';
import type { CanonicalObject } from '@imagevc/shared';

export type OpId = 'adjust.curves' | 'blur.gaussian' | 'affine.transform' | 'overlay.text';

export interface AdjustCurvesParams extends CanonicalObject {
  r?: [number, number][];
  g?: [number, number][];
  b?: [number, number][];
  a?: [number, number][];
  gamma?: number;
}

export interface GaussianBlurParams extends CanonicalObject {
  sigma: number;
  radius?: number;
}

export interface AffineTransformParams extends CanonicalObject {
  matrix: [number, number, number, number, number, number];
  sampling?: 'nearest' | 'bilinear' | 'bicubic';
  background?: [number, number, number, number];
}

export interface OverlayTextParams extends CanonicalObject {
  text: string;
  x: number;
  y: number;
  fontFamily?: string;
  fontSize?: number;
  color?: [number, number, number, number];
  align?: 'left' | 'center' | 'right';
}

export type OpParams =
  | { id: 'adjust.curves'; params: AdjustCurvesParams }
  | { id: 'blur.gaussian'; params: GaussianBlurParams }
  | { id: 'affine.transform'; params: AffineTransformParams }
  | { id: 'overlay.text'; params: OverlayTextParams };

export interface WasmOp<P> {
  id: OpId;
  version: string;
  apply(pixels: Uint8Array, width: number, height: number, params: P): Uint8Array;
}

export interface OpRegistryEntry<P = unknown> {
  id: OpId;
  version: string;
  codeHash?: string;
  apply: WasmOp<P>['apply'];
}

export class OpRegistry {
  private map = new Map<OpId, OpRegistryEntry>();

  register<P>(entry: OpRegistryEntry<P>): void {
    this.map.set(entry.id, entry);
  }

  get<P = unknown>(id: OpId): OpRegistryEntry<P> | undefined {
    return this.map.get(id) as OpRegistryEntry<P> | undefined;
  }
}

// Simple JSON-like parameter descriptors (informational; not enforced at runtime)
export const ParamSchemas = {
  'adjust.curves': {
    r: 'Array<[number,number]>',
    g: 'Array<[number,number]>',
    b: 'Array<[number,number]>',
    a: 'Array<[number,number]>',
    gamma: 'number >= 0',
  },
  'blur.gaussian': {
    sigma: 'number >= 0',
    radius: 'number >= 0 (optional)',
  },
  'affine.transform': {
    matrix: '[a,c,tx,b,d,ty] length 6',
    sampling: 'nearest|bilinear|bicubic',
    background: '[r,g,b,a] 0..255',
  },
  'overlay.text': {
    text: 'string',
    x: 'number',
    y: 'number',
    fontFamily: 'string',
    fontSize: 'number',
    color: '[r,g,b,a] 0..255',
    align: 'left|center|right',
  },
} as const;

// Canonical parameter string for hashing/caching
export const canonicalParams = (op: OpParams): string => `${op.id}:${canonical(op.params)}`;
