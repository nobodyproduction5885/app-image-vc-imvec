#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = resolve(scriptDirectory, '..');

const extensionsCatalogPath = resolve(repoRoot, 'src/services/server/extensions.catalog.json');

const usage = () => {
  console.log(`Usage: pnpm devctl <command> [options]

Commands:
  extensions:list               List available server extensions
  extensions:graph              Print the extension manifest with enablement state
  extensions:scaffold <name>    Scaffold a new server extension module
  observability:snapshot        Fetch /healthz, /readyz, and /metrics from the running server
  observability:config          Fetch /observability/config with optional API key headers
  observability:heartbeat       Fetch /observability/heartbeat with optional API key headers
  metrics:report                Run the offline metrics snapshot (JSON + text)
  quality:gate                  Execute the repository quality gate (lint + typecheck + tests)
`);
};

const normalizeList = (value) =>
  new Set(
    (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );

const readExtensionCatalog = () => {
  const raw = readFileSync(extensionsCatalogPath, 'utf8');
  return JSON.parse(raw);
};

const writeExtensionCatalog = (catalog) => {
  writeFileSync(extensionsCatalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
};

const runChildProcess = (command, args) =>
  new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('exit', (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        rejectPromise(new Error(`${command} ${args.join(' ')} failed with exit code ${code}`));
      }
    });
    child.on('error', (err) => rejectPromise(err));
  });

// # agent-entrypoint: centralize spawned tooling so automation can wrap/observe executions uniformly.
const runNodeScript = (scriptPath, args = []) => runChildProcess('node', [scriptPath, ...args]);

const resolveAuthHeaders = () => {
  const headers = {};
  const apiKey = process.env.IMAGEVC_API_KEY;
  if (apiKey) {
    const headerName = (process.env.IMAGEVC_API_KEY_HEADER ?? 'x-api-key').toLowerCase();
    headers[headerName] = apiKey;
  }
  const bearer = process.env.IMAGEVC_API_BEARER;
  if (bearer) {
    headers.authorization = `Bearer ${bearer}`;
  }
  return headers;
};

const computeEnabled = (entry) => {
  const disabled = normalizeList(process.env.IMAGEVC_DISABLE_EXTENSIONS);
  const allowList = normalizeList(process.env.IMAGEVC_EXTENSIONS);
  const explicit = allowList.size > 0 ? allowList : undefined;
  let enabled = entry.defaultEnabled !== false;
  if (explicit) {
    enabled = explicit.has(entry.id);
  }
  if (disabled.has(entry.id)) {
    enabled = false;
  }
  return enabled;
};

const listExtensions = () => {
  const catalog = readExtensionCatalog();
  console.log('Available extensions (resolved with current environment):\n');
  catalog
    .map((entry) => ({ ...entry, enabled: computeEnabled(entry) }))
    .sort((a, b) => a.id.localeCompare(b.id))
    .forEach((entry) => {
      const tags = entry.tags?.length ? `[${entry.tags.join(', ')}]` : '';
      const flag = entry.enabled ? 'enabled' : 'disabled';
      console.log(` - ${entry.id} (${entry.maturity}, ${flag}) ${tags}`);
      console.log(`     ${entry.description}`);
    });
};

const graphExtensions = () => {
  const catalog = readExtensionCatalog();
  const graph = catalog.map((entry) => ({ ...entry, enabled: computeEnabled(entry) }));
  console.log(JSON.stringify(graph, null, 2));
};

const scaffoldExtension = (name) => {
  if (!name) {
    console.error('Extension name is required');
    process.exit(1);
  }
  const normalized = name.replace(/[^a-zA-Z0-9-]/g, '-');
  const fileName = `${normalized}.extension.ts`;
  const extensionsDir = resolve(repoRoot, 'src/services/server/src/extensions');
  mkdirSync(extensionsDir, { recursive: true });
  const destination = resolve(extensionsDir, fileName);
  if (existsSync(destination)) {
    console.error(`Extension ${fileName} already exists`);
    process.exit(1);
  }
  const template = `import type { ServerExtension } from './extensionHost.js';

export const create${normalized
    .split('-')
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join('')}Extension = (): ServerExtension => ({
  name: '${normalized}',
  onPlanCached: async (context, event) => {
    context.logger.info({ extension: '${normalized}', planHash: event.planHash }, 'plan cached via scaffolded extension');
  },
});
`;
  writeFileSync(destination, template, 'utf8');
  console.log(`Created ${destination}`);

  const catalog = readExtensionCatalog();
  if (!catalog.some((entry) => entry.id === normalized)) {
    catalog.push({
      id: normalized,
      description: `TODO[P3][1d]: Document the ${normalized} extension`,
      tags: ['custom'],
      maturity: 'experimental',
      defaultEnabled: false,
    });
    catalog.sort((a, b) => a.id.localeCompare(b.id));
    writeExtensionCatalog(catalog);
    console.log(`Updated manifest ${extensionsCatalogPath} (default disabled).`);
  }
};

const snapshotObservability = async () => {
  const port = process.env.PORT ?? '8787';
  const baseUrl = process.env.IMAGEVC_SERVER_URL ?? `http://127.0.0.1:${port}`;
  const endpoints = ['healthz', 'readyz', 'metrics'];
  for (const endpoint of endpoints) {
    const url = `${baseUrl}/${endpoint}`;
    try {
      const response = await fetch(url);
      const body =
        endpoint === 'metrics'
          ? await response.text()
          : JSON.stringify(await response.json(), null, 2);
      console.log(`\n--- ${url} (${response.status}) ---\n${body}`);
    } catch (err) {
      console.error(`\n--- ${url} ---\nFailed to fetch: ${err.message}`);
    }
  }
};

const fetchConfigSnapshot = async () => {
  const port = process.env.PORT ?? '8787';
  const baseUrl = process.env.IMAGEVC_SERVER_URL ?? `http://127.0.0.1:${port}`;
  const url = `${baseUrl}/observability/config`;
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json', ...resolveAuthHeaders() },
    });
    const text = await response.text();
    let formatted = text;
    try {
      formatted = `${JSON.stringify(JSON.parse(text), null, 2)}\n`;
    } catch (err) {
      formatted = `${text}\n`;
    }
    console.log(`\n--- ${url} (${response.status}) ---\n${formatted}`);
  } catch (err) {
    console.error(`\n--- ${url} ---\nFailed to fetch: ${err.message}`);
  }
};

const fetchHeartbeatSnapshot = async () => {
  const port = process.env.PORT ?? '8787';
  const baseUrl = process.env.IMAGEVC_SERVER_URL ?? `http://127.0.0.1:${port}`;
  const url = `${baseUrl}/observability/heartbeat`;
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json', ...resolveAuthHeaders() },
    });
    const text = await response.text();
    let formatted = text;
    try {
      formatted = `${JSON.stringify(JSON.parse(text), null, 2)}\n`;
    } catch (err) {
      formatted = `${text}\n`;
    }
    console.log(`\n--- ${url} (${response.status}) ---\n${formatted}`);
  } catch (err) {
    console.error(`\n--- ${url} ---\nFailed to fetch: ${err.message}`);
  }
};

const runQualityGate = () => runNodeScript(resolve(repoRoot, 'scripts/run-quality-gate.mjs'));

const runMetricsReport = () => runNodeScript(resolve(repoRoot, 'scripts/report-metrics.mjs'));

const main = async () => {
  const [, , command, ...args] = process.argv;
  switch (command) {
    case 'extensions:list':
      listExtensions();
      break;
    case 'extensions:graph':
      graphExtensions();
      break;
    case 'extensions:scaffold':
      scaffoldExtension(args[0]);
      break;
    case 'observability:snapshot':
      await snapshotObservability();
      break;
    case 'observability:config':
      await fetchConfigSnapshot();
      break;
    case 'observability:heartbeat':
      await fetchHeartbeatSnapshot();
      break;
    case 'metrics:report':
      await runMetricsReport();
      break;
    case 'quality:gate':
      await runQualityGate();
      break;
    default:
      usage();
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
