#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(new URL('.', import.meta.url).pathname, '..');

const requiredDirs = [
  'src',
  'tests',
  'docs',
  '.github',
  'scripts',
  'config',
  'deploy',
  'docker',
  'examples',
  'data',
];

const failures = [];

for (const dir of requiredDirs) {
  const full = resolve(root, dir);
  if (!existsSync(full) || !statSync(full).isDirectory()) continue;
  const readme = readdirSync(full).find((f) => /^readme\.md$/i.test(f));
  if (!readme) {
    failures.push(`${dir}/README.md is missing`);
  }
}

if (failures.length > 0) {
  console.error('[readme-check] Missing README files:');
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}

console.log('[readme-check] All checked directories contain README.md');
