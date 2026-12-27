import { resolve } from 'node:path';

import { defineConfig, devices } from 'playwright/test';

export default defineConfig({
  testDir: '../tests/desktop-host',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  timeout: 45_000,
  reporter: [
    ['list'],
    [
      'html',
      {
        outputFolder: process.env.IMAGEVC_C2_EVIDENCE
          ? `${process.env.IMAGEVC_C2_EVIDENCE}/desktop-report`
          : 'playwright-report/desktop',
        open: 'never',
      },
    ],
  ],
  outputDir: process.env.IMAGEVC_C2_EVIDENCE
    ? `${process.env.IMAGEVC_C2_EVIDENCE}/desktop-results`
    : 'test-results/desktop',
  use: {
    baseURL: 'http://127.0.0.1:1421',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop-host-mock',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: {
    command: 'pnpm --filter @imagevc/desktop exec vite --config vite.host-test.config.ts',
    cwd: resolve(__dirname, '..'),
    url: 'http://127.0.0.1:1421/tests/desktop-host/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
