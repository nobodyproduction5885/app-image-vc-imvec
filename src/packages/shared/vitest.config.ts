import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = fileURLToPath(new URL('.', import.meta.url));
const resolveFromPackage = (...segments: string[]) => path.resolve(here, ...segments);

export default defineConfig({
  resolve: {
    alias: {
      '@imagevc/shared': resolveFromPackage('./src'),
    },
  },
  test: {
    environment: 'node',
    globals: true,
  },
});
