import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Test-only browser harness. The packaged application uses vite.config.ts and src/main.tsx.
export default defineConfig({
  root: fileURLToPath(new URL('../../../', import.meta.url)),
  plugins: [react()],
  resolve: {
    alias: {
      react: fileURLToPath(new URL('./node_modules/react', import.meta.url)),
      'react-dom': fileURLToPath(new URL('./node_modules/react-dom', import.meta.url)),
      '@tauri-apps/api': fileURLToPath(new URL('./node_modules/@tauri-apps/api', import.meta.url)),
      '@imagevc/project-persistence': fileURLToPath(
        new URL('../../packages/project-persistence/src/index.ts', import.meta.url),
      ),
    },
  },
  server: { host: '127.0.0.1', port: 1421, strictPort: true },
});
