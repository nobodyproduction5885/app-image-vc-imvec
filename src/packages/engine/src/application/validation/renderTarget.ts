import type { Manifest } from '../../domain/manifest.js';
import type { RenderTarget } from '../../domain/rendering.js';
import { createValidationError, type ValidationIssue } from '../../domain/validation.js';

const allowedFormats = new Set<RenderTarget['format']>(['png', 'jpeg', 'webp', 'avif']);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const coercePositiveInteger = (
  value: unknown,
  path: Array<string | number>,
  issues: ValidationIssue[],
): number | undefined => {
  if (value === undefined) return undefined;
  const numberValue = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numberValue) || !Number.isInteger(numberValue) || numberValue <= 0) {
    issues.push({ path, message: 'must be a positive integer' });
    return undefined;
  }
  return numberValue;
};

/**
 * Resolve a render target from manifest defaults and optional overrides.
 *
 * @throws ValidationError when overrides break invariants (e.g. invalid size).
 */
export const resolveRenderTarget = (manifest: Manifest, overrides?: unknown): RenderTarget => {
  const issues: ValidationIssue[] = [];
  const overridesObject = isObject(overrides) ? overrides : {};

  const width =
    coercePositiveInteger(overridesObject.width, ['width'], issues) ??
    manifest.baseImage.dimensions[0];
  const height =
    coercePositiveInteger(overridesObject.height, ['height'], issues) ??
    manifest.baseImage.dimensions[1];

  let format: RenderTarget['format'] = 'png';
  if (overridesObject.format !== undefined) {
    if (
      typeof overridesObject.format === 'string' &&
      allowedFormats.has(overridesObject.format as RenderTarget['format'])
    ) {
      format = overridesObject.format as RenderTarget['format'];
    } else {
      issues.push({
        path: ['format'],
        message: `must be one of: ${[...allowedFormats].join(', ')}`,
      });
    }
  }

  if (issues.length > 0) {
    throw createValidationError(issues);
  }

  return { width, height, format };
};
