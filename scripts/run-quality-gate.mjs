#!/usr/bin/env node
import { spawn } from 'node:child_process';

const pnpmCommand = (...args) =>
  process.env.npm_execpath
    ? [process.execPath, process.env.npm_execpath, ...args]
    : [process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', ...args];

const supportedArguments = new Set(['--skip-install']);
const requestedArguments = process.argv.slice(2);
if (requestedArguments[0] === '--') requestedArguments.shift();
const unsupportedArguments = requestedArguments.filter(
  (argument) => !supportedArguments.has(argument),
);
if (unsupportedArguments.length > 0) {
  console.error(`[quality-gate] Unsupported arguments: ${unsupportedArguments.join(', ')}`);
  process.exit(2);
}
const skipInstall = requestedArguments.includes('--skip-install');
const validationSteps = [
  {
    name: 'generated-tracking',
    command: [process.execPath, './scripts/check-generated-tracking.mjs'],
  },
  { name: 'readme', command: [process.execPath, './scripts/check-readmes.mjs'] },
  { name: 'docs-template', command: [process.execPath, './scripts/lint-readme-template.mjs'] },
  {
    name: 'coverage-checker-tests',
    command: [process.execPath, '--test', './scripts/assert-coverage.test.mjs'],
  },
  { name: 'lint', command: pnpmCommand('lint') },
  { name: 'typecheck', command: pnpmCommand('typecheck') },
  { name: 'test', command: pnpmCommand('test') },
  { name: 'engine-coverage', command: pnpmCommand('coverage') },
  {
    name: 'engine-coverage-threshold',
    command: [process.execPath, './scripts/assert-coverage.mjs', '--min=0.85'],
  },
  {
    name: 'persistence-coverage',
    command: pnpmCommand(
      'exec',
      'vitest',
      'run',
      '--config',
      'config/vitest.persistence.config.ts',
      '--coverage',
    ),
  },
  {
    name: 'persistence-coverage-threshold',
    command: [
      process.execPath,
      './scripts/assert-coverage.mjs',
      '--min=0.85',
      '--file=coverage/persistence/coverage-summary.json',
    ],
  },
  { name: 'security', command: pnpmCommand('exec', 'secretlint', '**/*') },
];
const steps = skipInstall
  ? validationSteps
  : [{ name: 'install', command: pnpmCommand('install', '--frozen-lockfile') }, ...validationSteps];
const run = (step) =>
  new Promise((resolve, reject) => {
    const child = spawn(step.command[0], step.command.slice(1), { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${step.name} failed with exit code ${code}`)),
    );
  });
const main = async () => {
  if (skipInstall) console.log('[quality-gate] Using existing dependencies; no install will run.');
  for (const step of steps) {
    console.log(`\n[quality-gate] Running ${step.name}...`);
    await run(step);
  }
  console.log('\n[quality-gate] All checks completed successfully');
};
main().catch((error) => {
  console.error(`[quality-gate] ${error.message}`);
  process.exitCode = 1;
});
