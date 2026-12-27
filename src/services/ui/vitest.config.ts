import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { defineConfig } from 'vitest/config';

const here = fileURLToPath(new URL('.', import.meta.url));
const resolveFromUi = (...segments: string[]) => path.resolve(here, ...segments);

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'react',
  },
  resolve: {
    alias: {
      '@imagevc/shared': resolveFromUi('../../packages/shared/src'),
    },
  },
  test: {
    environment: 'node',
  },
});
