import catalog from '../../extensions.catalog.json' with { type: 'json' };
import type { ServerExtension } from './extensionHost.js';
import { createLatencyProbeExtension } from './latencyProbe.extension.js';
import { createReferenceAuditExtension } from './referenceAuditExtension.js';
import { createHeartbeatBeaconExtension } from './heartbeatBeacon.extension.js';

export type ExtensionMaturity = 'stable' | 'preview' | 'experimental';

export interface ExtensionManifestEntry {
  readonly id: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly maturity: ExtensionMaturity;
  readonly defaultEnabled: boolean;
}

export interface ExtensionRegistryEntry extends ExtensionManifestEntry {
  readonly enabled: boolean;
}

const factories: Record<string, () => ServerExtension> = {
  'reference-audit': createReferenceAuditExtension,
  'latency-probe': createLatencyProbeExtension,
  'heartbeat-beacon': createHeartbeatBeaconExtension,
};

const normalizeList = (value: string | undefined): Set<string> => {
  if (!value) return new Set();
  return new Set(
    value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
};

/**
 * Loads extension manifests and constructs active extension instances based on configuration.
 */
export class ExtensionRegistry {
  private readonly entries: ExtensionRegistryEntry[];

  constructor(entries: ExtensionRegistryEntry[]) {
    this.entries = entries;
  }

  /**
   * Retrieve the extension catalog with immutable copies of manifest metadata.
   *
   * @returns Array of catalog entries including enablement state and tags.
   */
  manifest(): ExtensionRegistryEntry[] {
    return this.entries.map((entry) => ({ ...entry, tags: [...entry.tags] }));
  }

  /**
   * Instantiate the active extensions using their registered factories.
   *
   * @returns Array of live server extensions respecting enablement flags.
   */
  instantiate(): ServerExtension[] {
    return this.entries
      .filter((entry) => entry.enabled)
      .map((entry) => this.instantiateSingle(entry.id));
  }

  /**
   * Retrieve the identifiers for extensions that are currently enabled.
   *
   * @returns List of enabled extension IDs in manifest order.
   */
  enabledIds(): string[] {
    return this.entries.filter((entry) => entry.enabled).map((entry) => entry.id);
  }

  private instantiateSingle(id: string): ServerExtension {
    const factory = factories[id];
    if (!factory) {
      throw new Error(`No extension factory registered for id ${id}`);
    }
    return factory();
  }
}

/**
 * Construct an extension registry using the shipped manifest and environment overrides.
 *
 * @param env - Process environment providing allow/deny lists.
 * @returns Registry capable of instantiating configured extensions.
 */
export const loadExtensionRegistry = (env: NodeJS.ProcessEnv = process.env): ExtensionRegistry => {
  const catalogEntries = catalog as ExtensionManifestEntry[];
  const disabled = normalizeList(env.IMAGEVC_DISABLE_EXTENSIONS);
  const allowList = normalizeList(env.IMAGEVC_EXTENSIONS);
  const explicit = allowList.size > 0 ? allowList : undefined;

  const entries = catalogEntries.map((entry) => {
    const defaultEnabled = entry.defaultEnabled !== false;
    let enabled = defaultEnabled;
    if (explicit) {
      enabled = explicit.has(entry.id);
    }
    if (disabled.has(entry.id)) {
      enabled = false;
    }
    return {
      ...entry,
      tags: [...entry.tags],
      defaultEnabled,
      enabled,
    } satisfies ExtensionRegistryEntry;
  });

  const missingFactory = entries.find((entry) => !factories[entry.id]);
  if (missingFactory) {
    throw new Error(`Extension manifest references unknown factory: ${missingFactory.id}`);
  }

  return new ExtensionRegistry(entries);
};
