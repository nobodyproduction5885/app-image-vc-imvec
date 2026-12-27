import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Use the already committed coverage provider's dependencies; no second instrumentation graph.
const require = createRequire(import.meta.url);
const coverageRequire = createRequire(require.resolve('@vitest/coverage-v8/package.json'));
const vitestRequire = createRequire(require.resolve('vitest/package.json'));
const { convert } = await import(pathToFileURL(coverageRequire.resolve('ast-v8-to-istanbul')).href);
const { parseAstAsync } = await import(pathToFileURL(vitestRequire.resolve('vite')).href);
const { createCoverageMap } = coverageRequire('istanbul-lib-coverage');
const { createContext } = coverageRequire('istanbul-lib-report');
const reports = coverageRequire('istanbul-reports');
const root = fileURLToPath(new URL('../', import.meta.url));
const [input, output] = process.argv.slice(2);
if (!input || !output)
  throw new Error(
    'Usage: report-desktop-host-coverage.mjs <Playwright results> <report directory>',
  );
const hostFiles = ['src/services/desktop/src/App.tsx'];
const expected = new Map(
  await Promise.all(
    hostFiles.map(async (relative) => [relative, await readFile(resolve(root, relative), 'utf8')]),
  ),
);
const map = createCoverageMap({});
const inputs = [];
const walk = async (directory) => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (entry.name === 'v8-coverage.json') inputs.push(path);
  }
};
await walk(resolve(input));
const identity = [];
for (const inputFile of inputs) {
  const entries = JSON.parse(await readFile(inputFile, 'utf8'));
  for (const entry of entries) {
    const relative = new URL(entry.url || 'about:blank').pathname.replace(/^\//, '');
    if (!expected.has(relative)) continue;
    const code = entry.source;
    const encoded = code.match(/sourceMappingURL=data:application\/json;base64,([^\s]+)/)?.[1];
    if (!encoded) throw new Error('Missing source map for ' + entry.url);
    const sourceMap = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    if (
      sourceMap.sourcesContent.length !== 1 ||
      sourceMap.sourcesContent[0] !== expected.get(relative)
    ) {
      throw new Error('Browser tested a different source than the current candidate: ' + relative);
    }
    const sourcePath = resolve(root, relative);
    sourceMap.sources = [pathToFileURL(sourcePath).href];
    const converted = await convert({
      ast: parseAstAsync(code),
      code,
      wrapperLength: 0,
      coverage: {
        scriptId: entry.scriptId ?? '0',
        url: pathToFileURL(sourcePath).href,
        functions: entry.functions,
      },
      sourceMap,
    });
    map.merge(converted);
    identity.push({
      input: inputFile,
      source: relative,
      sha256: createHash('sha256').update(expected.get(relative)).digest('hex'),
    });
  }
}
if (map.files().length !== hostFiles.length) throw new Error('Missing production host coverage');
await mkdir(resolve(output), { recursive: true });
const context = createContext({ dir: resolve(output), coverageMap: map });
for (const name of ['text', 'json', 'json-summary', 'html']) reports.create(name).execute(context);
await writeFile(
  resolve(output, 'tested-source-identity.json'),
  JSON.stringify(identity, null, 2) + '\n',
  { flag: 'wx' },
);
const failures = [];
for (const file of map.files()) {
  const summary = map.fileCoverageFor(file).toSummary().toJSON();
  for (const metric of ['lines', 'statements', 'functions', 'branches']) {
    if (summary[metric].pct < 85) failures.push(`${file} ${metric}: ${summary[metric].pct}%`);
  }
}
if (failures.length) throw new Error('Host coverage below 85%: ' + failures.join('; '));
