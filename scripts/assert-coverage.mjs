#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const metrics = ['lines', 'statements', 'functions', 'branches'];

const main = async () => {
  let minimum = 0.85;
  let relativeFile = 'src/packages/engine/coverage/coverage-summary.json';
  const seen = new Set();
  for (const argument of process.argv.slice(2)) {
    const match = /^(--min|--file)=(.+)$/u.exec(argument);
    if (!match || seen.has(match[1])) throw new Error(`Invalid coverage argument: ${argument}`);
    seen.add(match[1]);
    if (match[1] === '--min') minimum = Number(match[2]);
    else relativeFile = match[2];
  }
  if (!Number.isFinite(minimum) || minimum <= 0 || minimum > 1) {
    throw new Error('Coverage minimum must be a finite ratio greater than 0 and at most 1.');
  }
  const file = resolve(repoRoot, relativeFile);
  const summary = JSON.parse(await readFile(file, 'utf8'));
  if (!summary?.total || typeof summary.total !== 'object') {
    throw new Error('Coverage summary has no total object.');
  }
  const values = metrics.map((metric) => {
    const value = summary.total[metric]?.pct;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
      throw new Error(`Missing or invalid ${metric} coverage percentage.`);
    }
    return value;
  });
  console.log(`[coverage] ${file}`);
  console.log(metrics.map((metric, index) => `${metric}: ${values[index].toFixed(2)}%`).join(', '));
  if (values.some((value) => value < minimum * 100)) {
    throw new Error(`Each metric must independently reach ${(minimum * 100).toFixed(2)}%.`);
  }
  console.log('[coverage] Threshold satisfied');
};

main().catch((error) => {
  console.error(`[coverage] ${error.message}`);
  process.exitCode = 1;
});
