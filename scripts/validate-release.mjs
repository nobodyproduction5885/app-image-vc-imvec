#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(new URL('.', import.meta.url).pathname, '..');
const targets = [resolve(root, 'CHANGELOG.md'), resolve(root, 'RELEASE_NOTES.md')];

let failed = false;
for (const file of targets) {
  const text = readFileSync(file, 'utf8');
  if (/TODO\[/i.test(text)) {
    console.error(`[release-validate] ${file} still contains TODO placeholders.`);
    failed = true;
  }
}

if (failed) process.exit(1);
console.log('[release-validate] No TODO placeholders detected in release notes.');
