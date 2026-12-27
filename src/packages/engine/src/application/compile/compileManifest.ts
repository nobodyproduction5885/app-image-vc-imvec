import type { Hash, Layer, Manifest } from '../../domain/manifest.js';
import type { Plan } from '../../domain/plan.js';
import { ManifestCompileError } from './errors.js';

export interface CompileDependencies {
  cloneLayer(layer: Layer): Layer;
  cloneBaseImage(base: Manifest['baseImage']): Manifest['baseImage'];
  hashPlan(input: { base: Manifest['baseImage']; layers: Layer[] }): Hash;
}

interface LayerNode {
  layer: Layer;
  index: number;
  dependencies: Set<string>;
  dependents: Set<string>;
}

const BASE_SOURCE_TOKEN = 'base';
const LAYER_REFERENCE_PATTERN = /^@(?:(?:layer:)?)(?<id>[a-zA-Z0-9_.:\\/-]+)$/;
const HASH_PATTERN = /^sha256:[a-f0-9]{64}$/i;

const extractDependency = (layer: Layer): string | undefined => {
  const { source } = layer;
  if (!source) return undefined;
  const match = LAYER_REFERENCE_PATTERN.exec(source.trim());
  if (!match?.groups?.id) return undefined;
  const identifier = match.groups.id.toLowerCase();
  if (identifier === BASE_SOURCE_TOKEN) return undefined;
  return match.groups.id;
};

const buildGraph = (layers: Layer[]): Map<string, LayerNode> => {
  const graph = new Map<string, LayerNode>();

  layers.forEach((layer, index) => {
    if (graph.has(layer.id)) {
      throw new ManifestCompileError(`Duplicate layer id detected: ${layer.id}`);
    }
    graph.set(layer.id, {
      layer,
      index,
      dependencies: new Set<string>(),
      dependents: new Set<string>(),
    });
  });

  for (const node of graph.values()) {
    const dependency = extractDependency(node.layer);
    if (!dependency) continue;
    if (dependency === node.layer.id) {
      throw new ManifestCompileError(`Layer "${node.layer.id}" cannot depend on itself`);
    }
    const dependencyNode = graph.get(dependency);
    if (!dependencyNode) {
      throw new ManifestCompileError(
        `Layer "${node.layer.id}" references unknown layer "${dependency}"`,
      );
    }
    node.dependencies.add(dependencyNode.layer.id);
    dependencyNode.dependents.add(node.layer.id);
  }

  return graph;
};

const insertSorted = (queue: LayerNode[], node: LayerNode) => {
  const insertAt = queue.findIndex((entry) => entry.index > node.index);
  if (insertAt === -1) queue.push(node);
  else queue.splice(insertAt, 0, node);
};

const findCycle = (graph: Map<string, LayerNode>): string[] => {
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];

  const dfs = (id: string): string[] | undefined => {
    visited.add(id);
    onStack.add(id);
    stack.push(id);

    const node = graph.get(id);
    if (!node) {
      stack.pop();
      onStack.delete(id);
      return undefined;
    }

    for (const dep of node.dependencies) {
      if (!graph.has(dep)) continue;
      if (!visited.has(dep)) {
        const path = dfs(dep);
        if (path) return path;
      } else if (onStack.has(dep)) {
        const startIndex = stack.findIndex((entry) => entry === dep);
        return stack.slice(startIndex).concat(dep);
      }
    }

    stack.pop();
    onStack.delete(id);
    return undefined;
  };

  for (const id of graph.keys()) {
    if (visited.has(id)) continue;
    const path = dfs(id);
    if (path) return path;
  }

  return [...graph.keys()];
};

const sortLayersByDependencies = (layers: Layer[]): Layer[] => {
  if (layers.length === 0) return [];

  const graph = buildGraph(layers);
  const available: LayerNode[] = [];
  for (const node of graph.values()) {
    if (node.dependencies.size === 0) insertSorted(available, node);
  }

  const sorted: Layer[] = [];

  while (available.length > 0) {
    const node = available.shift()!;
    sorted.push(node.layer);

    for (const dependentId of node.dependents) {
      const dependent = graph.get(dependentId);
      if (!dependent) continue;
      dependent.dependencies.delete(node.layer.id);
      if (dependent.dependencies.size === 0) insertSorted(available, dependent);
    }
    graph.delete(node.layer.id);
  }

  if (graph.size > 0) {
    const cycle = findCycle(graph);
    const description = cycle.length > 1 ? cycle.join(' -> ') : cycle.join(', ');
    throw new ManifestCompileError(`Layer dependency cycle detected: ${description}`);
  }

  return sorted;
};

/**
 * Compile a manifest into a deterministic execution plan.
 *
 * The compilation process topologically sorts layers, clones data to ensure
 * immutability, and computes a stable hash representing the render plan.
 *
 * @param manifest - Declarative description of the base image and layer stack.
 * @param dependencies - Infrastructure adapters for hashing and cloning.
 * @returns An immutable plan ready for tile rendering.
 * @throws ManifestCompileError when layer dependencies cannot be resolved.
 */
export const compileManifest = (manifest: Manifest, dependencies: CompileDependencies): Plan => {
  const layers = sortLayersByDependencies(manifest.layers).map((layer) =>
    dependencies.cloneLayer(layer),
  );
  const base = dependencies.cloneBaseImage(manifest.baseImage);
  const planSrc = { base, layers };
  const hash = dependencies.hashPlan(planSrc);
  if (!HASH_PATTERN.test(hash)) {
    throw new ManifestCompileError(
      `Plan hash must be a sha256 digest prefixed with "sha256:", received ${hash}`,
    );
  }
  return { hash, layers, base };
};
