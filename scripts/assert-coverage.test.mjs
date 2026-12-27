import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const checker = fileURLToPath(new URL('./assert-coverage.mjs', import.meta.url));
const valid = () => ({
  total: Object.fromEntries(
    ['lines', 'statements', 'functions', 'branches'].map((metric) => [metric, { pct: 85 }]),
  ),
});
const run = (summary, flags = []) => {
  const directory = mkdtempSync(join(tmpdir(), 'imagevc-coverage-test-'));
  try {
    const file = join(directory, 'coverage-summary.json');
    writeFileSync(file, JSON.stringify(summary));
    return spawnSync(process.execPath, [checker, `--file=${file}`, ...flags], { encoding: 'utf8' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

test('accepts 85 percent independently for all four metrics', () => {
  assert.equal(run(valid()).status, 0);
});
test('rejects one under-covered metric', () => {
  const summary = valid();
  summary.total.branches.pct = 84.99;
  assert.notEqual(run(summary).status, 0);
});
test('rejects missing and nonnumeric percentages instead of passing on NaN', () => {
  for (const value of [undefined, null, '85', 'NaN', -1, 101]) {
    const summary = valid();
    summary.total.lines.pct = value;
    assert.notEqual(run(summary).status, 0);
  }
  assert.notEqual(run({}).status, 0);
});
test('rejects invalid, duplicate, and unknown command arguments', () => {
  for (const flags of [
    ['--min=NaN'],
    ['--min=0'],
    ['--min=2'],
    ['--min=.85', '--min=.9'],
    ['--unknown=1'],
  ]) {
    assert.notEqual(run(valid(), flags).status, 0);
  }
});
