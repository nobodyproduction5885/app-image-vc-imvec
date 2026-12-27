import { writeFile } from 'node:fs/promises';

import { test } from 'playwright/test';

// Opt-in measurement only. Existing scenarios and their assertions are unchanged.
test.beforeEach(async ({ page }) => {
  if (process.env.IMAGEVC_BROWSER_COVERAGE === '1') {
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
  }
});
test.afterEach(async ({ page }, info) => {
  if (process.env.IMAGEVC_BROWSER_COVERAGE === '1') {
    await writeFile(
      info.outputPath('v8-coverage.json'),
      JSON.stringify(await page.coverage.stopJSCoverage()),
    );
  }
});
