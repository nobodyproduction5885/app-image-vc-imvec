#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const path = resolve(root, 'README.md');

const mustHave = ['## Quickstart', '## Contributing', '## License'];

const text = readFileSync(path, 'utf8');
const missing = mustHave.filter((h) => !text.includes(h));

if (missing.length > 0) {
  console.error('[docs-lint] Root README.md is missing required sections:');
  for (const h of missing) console.error(` - ${h}`);
  process.exit(1);
}

console.log('[docs-lint] Root README.md contains required sections');
