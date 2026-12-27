import { canonical } from '@imagevc/shared';

import type { Manifest } from '../../domain/manifest.js';
import type { Plan } from '../../domain/plan.js';
import {
  compileManifest,
  type CompileDependencies,
} from '../../application/compile/compileManifest.js';
import { cloneBaseImage, cloneLayer } from '../serialization/manifestClone.js';
import { hashPlan } from '../crypto/sha256Hasher.js';

const defaultDependencies: CompileDependencies = {
  cloneBaseImage,
  cloneLayer,
  hashPlan: (input) => hashPlan(input, (value) => canonical(value as any)),
};

const resolveDependencies = (
  overrides: Partial<CompileDependencies> = {},
): CompileDependencies => ({
  cloneBaseImage: overrides.cloneBaseImage ?? defaultDependencies.cloneBaseImage,
  cloneLayer: overrides.cloneLayer ?? defaultDependencies.cloneLayer,
  hashPlan: overrides.hashPlan ?? defaultDependencies.hashPlan,
});

/**
 * Compile a manifest using default hashing and cloning dependencies.
 *
 * @param manifest - Declarative manifest describing the base image and layer stack.
 * @param overrides - Optional dependency overrides for hashing or cloning.
 * @returns Deterministic execution plan containing cloned layers and a stable hash.
 */
export const compile = (manifest: Manifest, overrides?: Partial<CompileDependencies>): Plan =>
  compileManifest(manifest, resolveDependencies(overrides));

/**
 * Create a compiler function bound to custom dependencies.
 *
 * @param dependencies - Dependency bag that customizes cloning and hashing behavior.
 * @returns Function that compiles manifests into deterministic plans.
 */

type CompilerFunction = (manifest: Manifest) => Plan;

export const createCompiler =
  (dependencies: CompileDependencies): CompilerFunction =>
  (inputManifest) =>
    compileManifest(inputManifest, dependencies);

export { ManifestCompileError } from '../../application/compile/errors.js';
export type { CompileDependencies } from '../../application/compile/compileManifest.js';
