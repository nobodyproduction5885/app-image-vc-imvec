#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const tsExtensions = new Set(['.ts', '.tsx', '.cts', '.mts']);
const ignoreDirectories = new Set([
  'node_modules',
  'dist',
  'build',
  '.turbo',
  '.git',
  '.pnpm',
  'coverage',
  '.next',
  '.vite',
]);

const targets = ['packages', 'services', 'tests'];

// # agent-entrypoint: extend this list when new critical modules require audit coverage.
const coreComplexityTargets = [
  'packages/engine/src/infrastructure/rendering/inMemoryTileRenderer.ts',
  'packages/engine/src/application/rendering/plan.ts',
  'services/server/src/index.ts',
  'services/server/src/planRegistry.ts',
  'services/server/src/observability/heartbeat.ts',
];

const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const estimateCyclomaticComplexity = (source) => {
  const sanitized = stripComments(source);
  const keyword = (pattern) => (sanitized.match(pattern) ?? []).length;
  const ternary = (sanitized.match(/\?[^:\n]*:/g) ?? []).length;
  const logical = (sanitized.match(/&&|\|\|/g) ?? []).length;

  return (
    1 +
    keyword(/\bif\b/g) +
    keyword(/\bfor\b/g) +
    keyword(/\bwhile\b/g) +
    keyword(/\bcase\b/g) +
    keyword(/\bcatch\b/g) +
    keyword(/\belse if\b/g) +
    ternary +
    logical
  );
};

const walk = async (dir, relativeBase = '') => {
  const results = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return results;
    throw err;
  }

  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    const relPath = path.join(relativeBase, entry.name);
    if (entry.isDirectory()) {
      if (ignoreDirectories.has(entry.name)) continue;
      results.push(...(await walk(entryPath, relPath)));
      continue;
    }

    if (!tsExtensions.has(path.extname(entry.name))) continue;
    results.push(relPath.replace(/\\/g, '/'));
  }

  return results;
};

const classifyFiles = (files) => {
  const source = [];
  const tests = [];
  for (const file of files) {
    if (file.endsWith('.d.ts')) continue;
    if (file.includes('.test.') || file.includes('__tests__') || file.includes('/tests/')) {
      tests.push(file);
    } else {
      source.push(file);
    }
  }
  return { source, tests };
};

const countLines = async (file) => {
  const absolute = path.join(repoRoot, file);
  const contents = await fs.readFile(absolute, 'utf8');
  const lines = contents.split(/\r?\n/).filter((line) => line.trim().length > 0);
  return { lines: lines.length, contents };
};

const gatherFiles = async () => {
  const files = [];
  for (const target of targets) {
    files.push(...(await walk(path.join(repoRoot, target), target)));
  }
  return files;
};

const collectWorkspacePackages = async () => {
  const workspaces = new Map();

  const explore = async (scope) => {
    const base = path.join(repoRoot, scope);
    let entries;
    try {
      entries = await fs.readdir(base, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const packageJsonPath = path.join(base, entry.name, 'package.json');
      try {
        const raw = await fs.readFile(packageJsonPath, 'utf8');
        const pkg = JSON.parse(raw);
        if (!pkg.name) continue;
        workspaces.set(pkg.name, {
          path: path.join(scope, entry.name),
          dependencies: Object.keys({
            ...pkg.dependencies,
            ...pkg.devDependencies,
            ...pkg.peerDependencies,
            ...pkg.optionalDependencies,
          }).filter((dep) => dep.startsWith('@imagevc/')),
        });
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw err;
      }
    }
  };

  await explore('packages');
  await explore('services');
  return workspaces;
};

const computeDependencyStats = (workspaces) => {
  const memo = new Map();
  const visiting = new Set();

  const depth = (name) => {
    if (memo.has(name)) return memo.get(name);
    if (visiting.has(name)) return 0;
    visiting.add(name);
    const workspace = workspaces.get(name);
    if (!workspace) {
      visiting.delete(name);
      memo.set(name, 1);
      return 1;
    }
    const neighbours = workspace.dependencies.filter((dep) => workspaces.has(dep));
    const childDepth = neighbours.reduce((max, dep) => Math.max(max, depth(dep)), 0);
    const value = childDepth + 1;
    memo.set(name, value);
    visiting.delete(name);
    return value;
  };

  let maxDepth = 0;
  let edgeCount = 0;
  for (const name of workspaces.keys()) {
    maxDepth = Math.max(maxDepth, depth(name));
    edgeCount +=
      workspaces.get(name)?.dependencies.filter((dep) => workspaces.has(dep)).length ?? 0;
  }

  const packageCount = workspaces.size;
  const averageDegree = packageCount === 0 ? 0 : edgeCount / packageCount;

  return { maxDepth, edgeCount, packageCount, averageDegree };
};

const main = async () => {
  const files = await gatherFiles();
  const { source, tests } = classifyFiles(files);

  let sourceLines = 0;
  let testLines = 0;
  for (const file of source) {
    const { lines } = await countLines(file);
    sourceLines += lines;
  }
  for (const file of tests) {
    const { lines } = await countLines(file);
    testLines += lines;
  }

  const totalLines = sourceLines + testLines;
  const testRatio = totalLines === 0 ? 0 : (testLines / totalLines) * 100;

  const complexityEntries = [];
  for (const relative of coreComplexityTargets) {
    const absolute = path.join(repoRoot, relative);
    try {
      const contents = await fs.readFile(absolute, 'utf8');
      complexityEntries.push({
        file: relative,
        complexity: estimateCyclomaticComplexity(contents),
      });
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  const averageComplexity =
    complexityEntries.length === 0
      ? 0
      : complexityEntries.reduce((sum, entry) => sum + entry.complexity, 0) /
        complexityEntries.length;

  const workspaceGraph = await collectWorkspacePackages();
  const dependencyStats = computeDependencyStats(workspaceGraph);

  console.log('ImageVC Metrics Summary');
  console.log('========================\n');
  console.log(`Source files analysed: ${source.length}`);
  console.log(`Test files analysed:   ${tests.length}`);
  console.log(`Source LOC (non-empty): ${sourceLines}`);
  console.log(`Test LOC (non-empty):   ${testLines}`);
  console.log(`Test-to-code ratio:     ${testRatio.toFixed(1)}%\n`);

  if (complexityEntries.length > 0) {
    console.log('Core module complexity (cyclomatic, estimated):');
    for (const entry of complexityEntries) {
      console.log(`- ${entry.file}: ${entry.complexity}`);
    }
    console.log(`Average complexity: ${averageComplexity.toFixed(2)}\n`);
  }

  console.log('Workspace dependency graph:');
  console.log(`- Packages analysed: ${dependencyStats.packageCount}`);
  console.log(`- Internal edges:    ${dependencyStats.edgeCount}`);
  console.log(`- Max depth:         ${dependencyStats.maxDepth}`);
  console.log(`- Avg. degree:       ${dependencyStats.averageDegree.toFixed(2)}\n`);

  console.log('Notes:');
  console.log('- Test-to-code ratio is a proxy for coverage when instrumentation is unavailable.');
  console.log(
    '- Cyclomatic complexity is estimated via keyword heuristics; treat results as relative signals.',
  );
};

main().catch((error) => {
  console.error('[metrics] failed to compute metrics');
  console.error(error);
  process.exit(1);
});
