import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const resolveFromServer = (...segments: string[]) => path.resolve(here, ...segments);

export default defineConfig({
  resolve: {
    alias: {
      '@imagevc/engine': resolveFromServer('../../packages/engine/src'),
      '@imagevc/shared': resolveFromServer('../../packages/shared/src'),
      '@imagevc/storage': resolveFromServer('../../packages/storage/src'),
    },
  },
  test: {
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json'],
      reportsDirectory: '../../docs/.coverage/server',
      thresholds: {
        lines: 0.85,
        statements: 0.85,
        branches: 0.8,
        functions: 0.85,
      },
    },
  },
});
