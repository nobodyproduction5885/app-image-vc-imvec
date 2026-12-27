#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = process.cwd();
const srcRoot = path.join(root, 'tests', 'assets', 'images');
const outDir = path.join(root, 'data', 'images');
const catalogPath = path.join(root, 'data', 'catalog.json');

// Curated subset: update this list to change the dataset
const sources = [
  '12beitragzurorni00hart_0083.jpg',
  'AbbildungenzurN00Wied_0081.jpg',
  'abbildungderwild13oelh_0115.jpg',
];

const toSha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const shortHex = (hex) => hex.slice(0, 8);

const ensureDir = async (dir) => {
  await fs.mkdir(dir, { recursive: true });
};

const detectFormat = (filename) => {
  const ext = path.extname(filename).replace(/^\./, '').toLowerCase();
  return ext || 'bin';
};

const main = async () => {
  await ensureDir(outDir);
  const images = [];

  for (const relative of sources) {
    const srcPath = path.join(srcRoot, relative);
    try {
      const buf = await fs.readFile(srcPath);
      const sha256 = toSha256(buf);
      const format = detectFormat(relative);
      const baseName = path.basename(relative, path.extname(relative));
      const outName = `${baseName}-${shortHex(sha256)}.${format}`;
      const outPath = path.join(outDir, outName);
      await fs.writeFile(outPath, buf);
      images.push({
        name: baseName,
        path: path.relative(root, outPath).replace(/\\/g, '/'),
        originalPath: path.relative(root, srcPath).replace(/\\/g, '/'),
        bytes: buf.byteLength,
        sha256,
        format,
      });
      process.stdout.write(`✔ ${relative} → data/images/${outName}\n`);
    } catch (err) {
      process.stderr.write(`! Skipping missing source: ${relative} (${err.message})\n`);
    }
  }

  const catalog = {
    locked: true,
    sourceRoot: path.relative(root, srcRoot).replace(/\\/g, '/'),
    sources,
    images,
  };
  await fs.writeFile(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
  process.stdout.write(`Updated catalog: ${path.relative(root, catalogPath)}\n`);
};

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
