import type { Layer, Manifest } from '../../domain/manifest.js';

/** Describes a conflicting field discovered during a merge. */
export interface MergeConflict<T> {
  path: string;
  base?: T;
  ours?: T;
  theirs?: T;
  reason: 'diverged' | 'deleted-vs-modified' | 'simultaneous-delete';
}

/** Successful merge output paired with any conflicts for further resolution. */
export interface MergeResult<T> {
  result: T;
  conflicts: MergeConflict<unknown>[];
}

export interface MergeDependencies {
  cloneLayer(layer: Layer): Layer;
  cloneBaseImage(base: Manifest['baseImage']): Manifest['baseImage'];
}

const stable = (value: unknown): string => {
  if (value === undefined) return 'undefined';
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return Object.keys(val)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = (val as Record<string, unknown>)[key];
          return acc;
        }, {});
    }
    return val;
  });
};

const isEqual = (a: unknown, b: unknown) => stable(a) === stable(b);

const dedupeOrdered = (lists: Layer[][]): string[] => {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const layers of lists) {
    for (const layer of layers) {
      if (!seen.has(layer.id)) {
        seen.add(layer.id);
        order.push(layer.id);
      }
    }
  }
  return order;
};

/**
 * Perform a three-way merge between manifest revisions.
 *
 * The algorithm preserves layer order, clones resulting structures, and
 * records conflicts without throwing to support UI-assisted resolution.
 */
export const mergeManifests = (
  base: Manifest,
  ours: Manifest,
  theirs: Manifest,
  dependencies: MergeDependencies,
): MergeResult<Manifest> => {
  const conflicts: MergeConflict<unknown>[] = [];

  const mergeField = <T>(path: string, baseVal: T, ourVal: T, theirVal: T): T => {
    if (isEqual(ourVal, theirVal)) return ourVal ?? baseVal;
    if (isEqual(baseVal, ourVal)) return theirVal;
    if (isEqual(baseVal, theirVal)) return ourVal;
    conflicts.push({ path, base: baseVal, ours: ourVal, theirs: theirVal, reason: 'diverged' });
    return ourVal ?? theirVal ?? baseVal;
  };

  const baseLayers = new Map(base.layers.map((layer) => [layer.id, layer] as const));
  const ourLayers = new Map(ours.layers.map((layer) => [layer.id, layer] as const));
  const theirLayers = new Map(theirs.layers.map((layer) => [layer.id, layer] as const));

  const order = dedupeOrdered([ours.layers, theirs.layers, base.layers]);
  const ordered = new Set(order);
  const mergedLayers: Layer[] = [];

  const pushLayer = (layer: Layer | undefined) => {
    if (layer) mergedLayers.push(dependencies.cloneLayer(layer));
  };

  const handleLayer = (id: string) => {
    const baseLayer = baseLayers.get(id);
    const ourLayer = ourLayers.get(id);
    const theirLayer = theirLayers.get(id);

    if (!baseLayer && !ourLayer && !theirLayer) return;
    if (!ourLayer && !theirLayer) return; // deleted on both sides

    const eqOurTheirs = isEqual(ourLayer, theirLayer);
    const eqOurBase = isEqual(ourLayer, baseLayer);
    const eqTheirBase = isEqual(theirLayer, baseLayer);

    if (eqOurTheirs) {
      if (ourLayer) pushLayer(ourLayer);
      return;
    }

    if (!ourLayer || !theirLayer) {
      // Handle additions first: if layer wasn't in base, a single-side presence is an additive change.
      if (!baseLayer) {
        const addedLayer = ourLayer ?? theirLayer;
        if (addedLayer) pushLayer(addedLayer);
        return;
      }

      // Handle deletions vs modifications.
      const surviving = ourLayer ?? theirLayer;
      const deletedSide = ourLayer ? 'theirs' : 'ours';
      const eqWithBase = deletedSide === 'theirs' ? eqOurBase : eqTheirBase;
      if (eqWithBase) {
        // deletion against unchanged base -> respect deletion (no push)
        return;
      }
      conflicts.push({
        path: `layers.${id}`,
        base: baseLayer,
        ours: ourLayer,
        theirs: theirLayer,
        reason: 'deleted-vs-modified',
      });
      if (surviving) pushLayer(surviving);
      return;
    }

    if (eqOurBase) {
      pushLayer(theirLayer);
      return;
    }
    if (eqTheirBase) {
      pushLayer(ourLayer);
      return;
    }

    conflicts.push({
      path: `layers.${id}`,
      base: baseLayer,
      ours: ourLayer,
      theirs: theirLayer,
      reason: 'diverged',
    });
    pushLayer(ourLayer);
  };

  for (const id of order) handleLayer(id);

  // Also include any layers that only exist in base (not referenced in order above)
  for (const id of baseLayers.keys()) {
    if (ordered.has(id)) continue;
    const baseLayer = baseLayers.get(id);
    const ourLayer = ourLayers.get(id);
    const theirLayer = theirLayers.get(id);
    if (!ourLayer && !theirLayer) continue; // deleted on both sides
    const eqOurBase = isEqual(ourLayer, baseLayer);
    const eqTheirBase = isEqual(theirLayer, baseLayer);
    if (eqOurBase && eqTheirBase) {
      if (baseLayer) pushLayer(baseLayer);
      continue;
    }
    handleLayer(id);
  }

  const mergedBase = mergeField('baseImage', base.baseImage, ours.baseImage, theirs.baseImage);

  const mergedManifest: Manifest = {
    version: ours.version ?? base.version ?? theirs.version,
    baseImage: dependencies.cloneBaseImage(mergedBase),
    layers: mergedLayers,
  };

  return { result: mergedManifest, conflicts };
};
