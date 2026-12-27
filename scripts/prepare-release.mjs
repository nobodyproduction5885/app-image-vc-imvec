#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repoRoot = resolve(new URL('.', import.meta.url).pathname, '..');
const changelogPath = resolve(repoRoot, 'CHANGELOG.md');
const releaseNotesPath = resolve(repoRoot, 'RELEASE_NOTES.md');

const version = process.argv[2];

if (!version) {
  console.error('Usage: pnpm exec node scripts/prepare-release.mjs <version>');
  process.exit(1);
}

const today = new Date().toISOString().split('T')[0];

const prependSection = (path, header, body) => {
  const existing = readFileSync(path, 'utf8');
  if (existing.includes(header)) {
    console.log(`[prepare-release] ${header} already present in ${path}`);
    return;
  }
  writeFileSync(path, `${header}\n\n${body}\n${existing}`, 'utf8');
  console.log(`[prepare-release] Added ${header} to ${path}`);
};

const changelogHeader = `## ${version} - ${today}`;
const changelogBody = `### Added\n- TODO[P3][1d]: Summarize new capabilities for ${version}.\n\n### Changed\n- TODO[P3][1d]: Note major changes for ${version}.\n\n### Fixed\n- TODO[P3][1d]: Capture fixes delivered in ${version}.`;

const releaseNotesHeader = `## ${version}`;
const releaseNotesBody = `### Highlights\n- TODO[P3][1d]: Capture release highlights.\n\n### Upgrade Notes\n- TODO[P3][1d]: Document any migrations or breaking changes.\n\n### Rollback Plan\n- TODO[P2][1d]: Outline rollback steps if ${version} regresses.`;

prependSection(changelogPath, changelogHeader, changelogBody);
prependSection(releaseNotesPath, releaseNotesHeader, releaseNotesBody);
