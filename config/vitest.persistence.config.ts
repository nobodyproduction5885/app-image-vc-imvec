import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('../', import.meta.url));

export default defineConfig({
  root,
  resolve: {
    alias: {
      '@imagevc/project-persistence': fileURLToPath(
        new URL('../src/packages/project-persistence/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    include: [
      'src/packages/project-persistence/src/**/*.test.{ts,tsx}',
      'src/services/desktop/src/**/*.test.{ts,tsx}',
      'src/packages/editor-ui/src/editor-document.test.ts',
    ],
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage/persistence',
      reporter: ['text', 'json', 'json-summary', 'html'],
      include: [
        'src/packages/project-persistence/src/contracts.ts',
        'src/packages/project-persistence/src/session.ts',
        'src/services/desktop/src/tauri-adapter.ts',
        'src/services/desktop/src/ipc-codec.ts',
        'src/services/desktop/src/document-controller.ts',
        'src/services/desktop/src/document-prompts.ts',
        'src/services/desktop/src/desktop-lifecycle.ts',
        'src/packages/editor-ui/src/editor-document.ts',
      ],
      thresholds: { perFile: true, lines: 85, statements: 85, functions: 85, branches: 85 },
    },
  },
});
