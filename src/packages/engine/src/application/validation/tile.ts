import type { TileKey } from '../../domain/rendering.js';
import { createValidationError, type ValidationIssue } from '../../domain/validation.js';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const coerceNonNegativeInteger = (
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): number | undefined => {
  if (value === undefined) return undefined;
  const numberValue = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numberValue) || !Number.isInteger(numberValue) || numberValue < 0) {
    issues.push({ path, message: 'must be a non-negative integer' });
    return undefined;
  }
  return numberValue;
};

/**
 * Normalize partial tile coordinates, applying defaults for optional fields.
 *
 * @throws ValidationError when required coordinates are missing.
 */
export const normalizeTileKey = (value: unknown): TileKey => {
  const issues: ValidationIssue[] = [];
  const input = isObject(value) ? value : {};

  const x = coerceNonNegativeInteger(input.x, ['x'], issues);
  const y = coerceNonNegativeInteger(input.y, ['y'], issues);
  const mip = coerceNonNegativeInteger(input.mip ?? 0, ['mip'], issues) ?? 0;

  if (x === undefined || y === undefined) {
    issues.push({ path: [], message: 'x and y are required' });
  }

  if (issues.length > 0 || x === undefined || y === undefined) {
    throw createValidationError(issues);
  }

  return { x: x!, y: y!, mip };
};

/**
 * Validate a tile key, requiring explicit coordinates with no defaults.
 *
 * @throws ValidationError when coordinates are malformed.
 */
export const assertTileKey = (value: unknown): TileKey => {
  const issues: ValidationIssue[] = [];
  if (!isObject(value)) {
    issues.push({ path: [], message: 'tile must be an object' });
    throw createValidationError(issues);
  }
  const x = coerceNonNegativeInteger(value.x, ['x'], issues);
  const y = coerceNonNegativeInteger(value.y, ['y'], issues);
  const mip = coerceNonNegativeInteger(value.mip ?? 0, ['mip'], issues) ?? 0;

  if (x === undefined || y === undefined) {
    issues.push({ path: [], message: 'x and y are required' });
  }

  if (issues.length > 0 || x === undefined || y === undefined) {
    throw createValidationError(issues);
  }

  return { x: x!, y: y!, mip };
};
