import { createHash } from 'node:crypto';

import { canonical } from '@imagevc/shared';

import type { Plan } from '../../domain/plan.js';

const HASH_PATTERN = /^sha256:[a-f0-9]{64}$/i;

const exceedsSafeInteger = (value: number) => Math.abs(value) > Number.MAX_SAFE_INTEGER;

const assertPositiveSafeInteger = (value: number, label: string) => {
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value <= 0 ||
    exceedsSafeInteger(value)
  ) {
    throw new Error(`${label} must be a positive integer within safe range`);
  }
};

const deriveBaseColor = (planHash: string) => {
  const hash = planHash.replace(/[^a-f0-9]/gi, '').padEnd(6, '0');
  const r = parseInt(hash.slice(0, 2), 16);
  const g = parseInt(hash.slice(2, 4), 16);
  const b = parseInt(hash.slice(4, 6), 16);
  return { r, g, b } as const;
};

export interface SanitizedPlan {
  hash: string;
  layerCount: number;
  layerInfluence: number;
  baseDimensions: readonly [number, number];
  layerFingerprint: string;
  color: { r: number; g: number; b: number };
}

/**
 * Validate plan metadata prior to rendering and derive deterministic helpers.
 */
export const sanitizePlan = (plan: Plan): SanitizedPlan => {
  if (!HASH_PATTERN.test(plan.hash)) {
    throw new Error('plan hash must be a sha256 digest prefixed with "sha256:"');
  }

  const [rawWidth, rawHeight] = plan.base.dimensions;
  const width = Number(rawWidth);
  const height = Number(rawHeight);

  assertPositiveSafeInteger(width, 'plan base width');
  assertPositiveSafeInteger(height, 'plan base height');

  const layerCount = plan.layers.length;
  // Canonical JSON + SHA-256 guards against subtle metadata drift (e.g., blend or param tweaks)
  // when upstream pipelines accidentally reuse a plan hash.
  const layerFingerprint = createHash('sha256').update(canonical(plan.layers)).digest('hex');

  return {
    hash: plan.hash,
    layerCount,
    layerInfluence: layerCount & 0xff,
    baseDimensions: [width, height],
    layerFingerprint,
    color: deriveBaseColor(plan.hash),
  };
};
