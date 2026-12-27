import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { defineConfig } from 'vitest/config';

const here = fileURLToPath(new URL('.', import.meta.url));
const resolveFromPackage = (...segments: string[]) => path.resolve(here, ...segments);

export default defineConfig({
  resolve: {
    alias: {
      '@imagevc/shared': resolveFromPackage('../shared/src'),
      '@imagevc/engine': resolveFromPackage('./src'),
    },
  },
  test: {
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary', 'html'],
      thresholds: {
        lines: 85,
        functions: 85,
        statements: 85,
        branches: 85,
      },
    },
  },
});
