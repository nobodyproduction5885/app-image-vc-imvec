import { describe, expect, it } from 'vitest';

import { loadExtensionRegistry } from '../src/extensions';

describe('ExtensionRegistry', () => {
  it('loads manifest entries and instantiates enabled extensions', () => {
    const registry = loadExtensionRegistry({} as NodeJS.ProcessEnv);
    const manifest = registry.manifest();
    expect(manifest.some((entry) => entry.id === 'reference-audit')).toBe(true);
    expect(manifest.some((entry) => entry.id === 'latency-probe')).toBe(true);

    const extensions = registry.instantiate();
    expect(extensions.map((extension) => extension.name)).toEqual(
      expect.arrayContaining(['reference-audit', 'latency-probe']),
    );
  });

  it('respects allow and deny lists from the environment', () => {
    const denyRegistry = loadExtensionRegistry({
      IMAGEVC_DISABLE_EXTENSIONS: 'reference-audit',
    } as NodeJS.ProcessEnv);
    expect(denyRegistry.enabledIds()).not.toContain('reference-audit');

    const allowRegistry = loadExtensionRegistry({
      IMAGEVC_EXTENSIONS: 'latency-probe',
    } as NodeJS.ProcessEnv);
    expect(allowRegistry.enabledIds()).toEqual(['latency-probe']);
  });
});
