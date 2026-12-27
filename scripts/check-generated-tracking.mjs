#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

const forbiddenRules = [
  {
    name: 'Turborepo state',
    pattern: /^\.turbo(?:\/|$)/,
  },
  {
    name: 'workspace dependencies',
    pattern: /^src\/(?:packages|services)\/[^/]+\/node_modules(?:\/|$)/,
  },
  {
    name: 'workspace build output',
    pattern: /^src\/(?:packages|services)\/[^/]+\/(?:dist|build)(?:\/|$)/,
  },
  {
    name: 'Tauri generated or Rust build output',
    pattern: /^src\/services\/desktop\/src-tauri\/(?:gen|target)(?:\/|$)/,
  },
  {
    name: 'TypeScript incremental state',
    pattern: /(?:^|\/)tsconfig\.tsbuildinfo$/,
  },
];

let trackedPaths;
try {
  trackedPaths = execFileSync('git', ['ls-files', '-z'], {
    encoding: 'utf8',
    windowsHide: true,
  })
    .split('\0')
    .filter(Boolean);
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[generated-tracking] Unable to inspect tracked files: ${detail}\n`);
  process.exit(2);
}

const violations = trackedPaths
  .flatMap((path) => {
    const rule = forbiddenRules.find(({ pattern }) => pattern.test(path));
    return rule ? [{ path, rule: rule.name }] : [];
  })
  .sort((left, right) => left.path.localeCompare(right.path));

if (violations.length > 0) {
  process.stderr.write(
    `[generated-tracking] Found ${violations.length} tracked generated or package-manager path${violations.length === 1 ? '' : 's'}:\n`,
  );
  for (const violation of violations) {
    process.stderr.write(`- ${violation.path} (${violation.rule})\n`);
  }
  process.stderr.write(
    '[generated-tracking] Remove these paths from Git; do not normalize generated output into source control.\n',
  );
  process.exit(1);
}

process.stdout.write(
  '[generated-tracking] No forbidden generated or package-manager paths are tracked.\n',
);
