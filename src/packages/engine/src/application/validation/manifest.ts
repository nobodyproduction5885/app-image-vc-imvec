import type { CanonicalValue } from '@imagevc/shared';

import type { Blend, Hash, Layer, Manifest } from '../../domain/manifest.js';
import type { ValidationIssue } from '../../domain/validation.js';
import type { ValidationResult } from './result.js';

const allowedLayerTypes = new Set<Layer['type']>(['raster', 'vector', 'adjustment']);
const allowedBlendModes = new Set<Blend['mode']>([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'softlight',
]);
const hashPattern = /^sha256:[a-f0-9]{64}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const pushIssue = (issues: ValidationIssue[], path: Array<string | number>, message: string) => {
  issues.push({ path, message });
};

const hasIssuesForPath = (issues: ValidationIssue[], path: Array<string | number>) =>
  issues.some((issue) => path.every((segment, index) => issue.path[index] === segment));

const validateHash = (
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): Hash | undefined => {
  if (typeof value !== 'string' || !hashPattern.test(value)) {
    pushIssue(issues, path, 'must be a sha256 hash prefixed with "sha256:"');
    return undefined;
  }
  return value as Hash;
};

const validateCanonicalValue = (
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): value is CanonicalValue => {
  if (typeof value === 'string' || typeof value === 'boolean' || value === null) {
    return true;
  }

  if (typeof value === 'number') {
    if (Number.isFinite(value)) {
      return true;
    }
    pushIssue(issues, path, 'must be a finite number');
    return false;
  }

  if (Array.isArray(value)) {
    let valid = true;
    value.forEach((entry, index) => {
      if (!validateCanonicalValue(entry, [...path, index], issues)) {
        valid = false;
      }
    });
    return valid;
  }

  if (isObject(value)) {
    let valid = true;
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined && !validateCanonicalValue(entry, [...path, key], issues)) {
        valid = false;
      }
    }
    return valid;
  }

  pushIssue(issues, path, 'must be a canonical JSON value');
  return false;
};

const validateBlend = (
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): Blend | undefined => {
  if (value === undefined) return undefined;
  if (!isObject(value)) {
    pushIssue(issues, path, 'must be an object');
    return undefined;
  }

  const modeValue =
    typeof value.mode === 'string' && allowedBlendModes.has(value.mode as Blend['mode'])
      ? (value.mode as Blend['mode'])
      : undefined;
  if (!modeValue) {
    pushIssue(issues, [...path, 'mode'], `must be one of: ${[...allowedBlendModes].join(', ')}`);
  }

  const opacityValue = isFiniteNumber(value.opacity) ? (value.opacity as number) : undefined;
  if (opacityValue === undefined) {
    pushIssue(issues, [...path, 'opacity'], 'must be a finite number between 0 and 1');
  } else if (opacityValue < 0 || opacityValue > 1) {
    pushIssue(issues, [...path, 'opacity'], 'must be between 0 and 1');
  }

  const mask =
    value.mask === undefined ? undefined : validateHash(value.mask, [...path, 'mask'], issues);

  if (hasIssuesForPath(issues, path)) {
    return undefined;
  }

  const blend: Blend = {
    mode: modeValue!,
    opacity: opacityValue!,
  };
  if (mask) blend.mask = mask;
  return blend;
};

const validateLayer = (
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): Layer | undefined => {
  if (!isObject(value)) {
    pushIssue(issues, path, 'must be an object');
    return undefined;
  }

  const id = typeof value.id === 'string' && value.id.trim() ? value.id : undefined;
  if (!id) {
    pushIssue(issues, [...path, 'id'], 'must be a non-empty string');
  }

  const type =
    typeof value.type === 'string' && allowedLayerTypes.has(value.type as Layer['type'])
      ? (value.type as Layer['type'])
      : undefined;
  if (!type) {
    pushIssue(issues, [...path, 'type'], `must be one of: ${[...allowedLayerTypes].join(', ')}`);
  }

  let op: string | undefined;
  if (value.op !== undefined) {
    if (typeof value.op === 'string' && value.op.trim()) {
      op = value.op;
    } else {
      pushIssue(issues, [...path, 'op'], 'must be a non-empty string when provided');
    }
  }

  let params: CanonicalValue | undefined;
  if (value.params !== undefined) {
    if (validateCanonicalValue(value.params, [...path, 'params'], issues)) {
      params = value.params as CanonicalValue;
    }
  }

  const blend = validateBlend(value.blend, [...path, 'blend'], issues);

  let source: string | undefined;
  if (value.source !== undefined) {
    if (typeof value.source === 'string' && value.source.trim()) {
      source = value.source;
    } else {
      pushIssue(issues, [...path, 'source'], 'must be a non-empty string when provided');
    }
  }

  if (hasIssuesForPath(issues, path)) {
    return undefined;
  }

  const layer: Layer = {
    id: id!,
    type: type!,
  };
  if (op !== undefined) layer.op = op;
  if (params !== undefined) layer.params = params;
  if (blend) layer.blend = blend;
  if (source !== undefined) layer.source = source;
  return layer;
};

const validateBaseImage = (
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): Manifest['baseImage'] | undefined => {
  if (!isObject(value)) {
    pushIssue(issues, path, 'must be an object');
    return undefined;
  }

  const blob = validateHash(value.blob, [...path, 'blob'], issues);

  const colorSpace =
    typeof value.colorSpace === 'string' && value.colorSpace.trim() ? value.colorSpace : undefined;
  if (!colorSpace) {
    pushIssue(issues, [...path, 'colorSpace'], 'must be a non-empty string');
  }

  const dimensionsValue = value.dimensions;
  if (!Array.isArray(dimensionsValue) || dimensionsValue.length !== 2) {
    pushIssue(issues, [...path, 'dimensions'], 'must be a tuple of [width, height]');
    return undefined;
  }

  const [width, height] = dimensionsValue;
  if (!isFiniteNumber(width) || !Number.isInteger(width) || width <= 0) {
    pushIssue(issues, [...path, 'dimensions', 0], 'width must be a positive integer');
  }
  if (!isFiniteNumber(height) || !Number.isInteger(height) || height <= 0) {
    pushIssue(issues, [...path, 'dimensions', 1], 'height must be a positive integer');
  }

  if (hasIssuesForPath(issues, path)) {
    return undefined;
  }

  return {
    blob: blob!,
    colorSpace: colorSpace!,
    dimensions: [width as number, height as number],
  };
};

/**
 * Validate and coerce an unknown manifest payload.
 *
 * The parser returns a discriminated union so callers can surface rich error
 * messaging without throwing in the happy path.
 */
export const safeParseManifest = (input: unknown): ValidationResult<Manifest> => {
  const issues: ValidationIssue[] = [];

  if (!isObject(input)) {
    pushIssue(issues, [], 'manifest must be an object');
    return { success: false, error: { issues } };
  }

  if ((input as { version?: unknown }).version !== 1) {
    pushIssue(issues, ['version'], 'must equal 1');
  }

  const baseImage = validateBaseImage(
    (input as { baseImage?: unknown }).baseImage,
    ['baseImage'],
    issues,
  );

  const layerValues = (input as { layers?: unknown }).layers;
  if (!Array.isArray(layerValues) || layerValues.length === 0) {
    pushIssue(issues, ['layers'], 'must be a non-empty array');
  }

  const layers: Layer[] = [];
  if (Array.isArray(layerValues)) {
    layerValues.forEach((layer, index) => {
      const parsed = validateLayer(layer, ['layers', index], issues);
      if (parsed) layers.push(parsed);
    });
  }

  if (!baseImage || issues.length > 0) {
    return { success: false, error: { issues } };
  }

  return {
    success: true,
    data: {
      version: 1,
      baseImage,
      layers,
    },
  };
};

export type ManifestParseSuccess<TManifest extends Manifest = Manifest> = Extract<
  ValidationResult<TManifest>,
  { success: true }
>;

export type ManifestParseFailure = Extract<ValidationResult<Manifest>, { success: false }>;
