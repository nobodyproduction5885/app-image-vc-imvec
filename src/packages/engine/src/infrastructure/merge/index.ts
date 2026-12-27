import type { Manifest } from '../../domain/manifest.js';
import {
  mergeManifests as mergeWithDependencies,
  type MergeDependencies,
} from '../../application/merge/mergeManifests.js';
import { cloneBaseImage, cloneLayer } from '../serialization/manifestClone.js';

const defaultDependencies: MergeDependencies = {
  cloneBaseImage,
  cloneLayer,
};

const resolveDependencies = (overrides: Partial<MergeDependencies> = {}): MergeDependencies => ({
  cloneBaseImage: overrides.cloneBaseImage ?? defaultDependencies.cloneBaseImage,
  cloneLayer: overrides.cloneLayer ?? defaultDependencies.cloneLayer,
});

export const mergeManifests = (
  base: Manifest,
  ours: Manifest,
  theirs: Manifest,
  overrides?: Partial<MergeDependencies>,
) => mergeWithDependencies(base, ours, theirs, resolveDependencies(overrides));

export type {
  MergeConflict,
  MergeDependencies,
  MergeResult,
} from '../../application/merge/mergeManifests.js';
