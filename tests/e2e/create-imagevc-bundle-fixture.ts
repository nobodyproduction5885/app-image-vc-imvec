import { readFile } from 'node:fs/promises';

import { createImageVcBundleBytes } from '../../src/services/ui/app/imagevc-bundle';
import type { CreateVerifiedProjectFileInput } from '../../src/services/ui/app/verified-project-file';

const main = async (): Promise<void> => {
  const projectPath = process.argv[2];
  if (!projectPath) throw new Error('Expected a verified-project JSON path.');

  const project = JSON.parse(await readFile(projectPath, 'utf8')) as CreateVerifiedProjectFileInput;
  const bytes = await createImageVcBundleBytes(project, {
    validateDimensions: async () => ({
      originalWidth: 1,
      originalHeight: 1,
      workingWidth: 1,
      workingHeight: 1,
    }),
  });

  process.stdout.write(Buffer.from(bytes).toString('base64'));
};

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
