#!/usr/bin/env node

import { Buffer } from 'node:buffer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { Command } from 'commander';

import {
  PngBitmapRenderer,
  IMAGE_EDIT_SEMANTICS_VERSION,
  compile,
  createTileRenderer,
  normalizeTileKey,
  resolveRenderTarget,
  resolveCropRectangle,
  validatePngSourceBytes,
  type Manifest,
} from '@imagevc/engine';
import { MemoryBlobStore } from '@imagevc/storage';

import {
  CLI_MAX_RENDER_OUTPUT_PIXELS,
  parseEditOptions,
  planCliEditOutputDimensions,
} from './editOptions.js';
import { invertPatchCommand, verifyPatchCommand } from './patchCommands.js';

const program = new Command();
program.name('imagevc').description('ImageVC CLI');

program
  .command('render')
  .description('Compile a manifest from JSON on stdin and optionally render one placeholder tile')
  .option('--format <format>', 'Output format (png, jpeg, webp, avif)', 'png')
  .option(
    '--dimensions <width,height>',
    'Render target dimensions (defaults to manifest base dimensions)',
  )
  .option('--tile <x,y,mip>', 'Render a single tile and output a base64 payload')
  .action(async (opts: Record<string, unknown>) => {
    let data = '';
    for await (const chunk of process.stdin) data += chunk;
    const manifest = JSON.parse(data);
    const plan = compile(manifest);
    const dimensions = typeof opts.dimensions === 'string' ? opts.dimensions : undefined;
    const format = typeof opts.format === 'string' ? opts.format : undefined;
    const tileInput = typeof opts.tile === 'string' ? opts.tile : undefined;
    const target = resolveRenderTarget(
      manifest,
      dimensions ? parseTargetInput(manifest, dimensions, format) : { format: format ?? 'png' },
    );
    const output: Record<string, unknown> = {
      planHash: plan.hash,
      target,
    };

    if (tileInput) {
      const tile = parseTile(tileInput);
      const renderer = createTileRenderer();
      await renderer.warm(plan, target);
      const bytes = await renderer.render(plan, target, tile);
      output.tile = {
        coords: tile,
        payload: Buffer.from(bytes).toString('base64'),
      };
    }

    console.log(JSON.stringify(output, null, 2));
  });

const patchProgram = program.command('patch').description('Verify or invert portable edit patches');

patchProgram
  .command('verify')
  .description('Verify a canonical, source-bound ImageVC edit patch')
  .requiredOption('--input <patch>', 'Patch file to verify')
  .action(async (opts: Record<string, unknown>) => {
    const inputPath = requireStringOption(opts.input, 'input');
    console.log(JSON.stringify(await verifyPatchCommand(inputPath), null, 2));
  });

patchProgram
  .command('invert')
  .description('Write the deterministic inverse of a verified ImageVC edit patch')
  .requiredOption('--input <patch>', 'Patch file to invert')
  .requiredOption('--output <patch>', 'Destination for the inverted patch')
  .action(async (opts: Record<string, unknown>) => {
    const inputPath = requireStringOption(opts.input, 'input');
    const outputPath = requireStringOption(opts.output, 'output');
    console.log(JSON.stringify(await invertPatchCommand(inputPath, outputPath), null, 2));
  });

program
  .command('edit')
  .description('Apply non-destructive ImageVC adjustments to a PNG file')
  .requiredOption('--input <path>', 'Source PNG path')
  .requiredOption('--output <path>', 'Edited PNG destination')
  .option('--brightness <percent>', 'Brightness from 0 to 200', '100')
  .option('--contrast <percent>', 'Contrast from 0 to 200', '100')
  .option('--saturation <percent>', 'Saturation from 0 to 200', '100')
  .option('--grayscale <percent>', 'Grayscale from 0 to 100', '0')
  .option('--sepia <percent>', 'Sepia from 0 to 100', '0')
  .option('--invert <percent>', 'Invert from 0 to 100', '0')
  .option('--hue <degrees>', 'Hue rotation from -180 to 180', '0')
  .option('--rotate <degrees>', 'Clockwise rotation: 0, 90, 180, or 270', '0')
  .option('--flip-horizontal', 'Flip pixels horizontally before rotation')
  .option('--flip-vertical', 'Flip pixels vertically before rotation')
  .option('--crop <x,y,width,height>', 'Crop exact original-source pixels before orientation')
  .option(
    '--resize <width,height>',
    'Resize exact output dimensions with nearest-neighbor sampling',
  )
  .option(
    '--levels <inputBlack,inputWhite,outputBlack,outputWhite>',
    'Apply exact integer byte-domain levels',
  )
  .option(
    '--channel-gains <red,green,blue>',
    'Apply exact integer RGB gain percentages from 0 to 400',
  )
  .action(async (opts: Record<string, unknown>) => {
    const inputPath = requireStringOption(opts.input, 'input');
    const outputPath = requireStringOption(opts.output, 'output');
    const edits = parseEditOptions(opts);
    const store = new MemoryBlobStore();
    const sourceBytes = new Uint8Array(await readFile(inputPath));
    const sourceDimensions = validatePngSourceBytes(sourceBytes);
    const crop = resolveCropRectangle(sourceDimensions.width, sourceDimensions.height, edits);
    const plannedOutput = planCliEditOutputDimensions(
      sourceDimensions.width,
      sourceDimensions.height,
      edits,
    );
    const sourceHash = await store.put(sourceBytes);
    const renderer = new PngBitmapRenderer(store, {
      maxOutputPixels: CLI_MAX_RENDER_OUTPUT_PIXELS,
    });
    const rendered = await renderer.render(sourceHash, edits);

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, Buffer.from(rendered));
    console.log(
      JSON.stringify(
        {
          sourceHash,
          output: outputPath,
          bytes: rendered.byteLength,
          sourceWidth: sourceDimensions.width,
          sourceHeight: sourceDimensions.height,
          crop: {
            enabled: edits.cropEnabled === 1,
            x: crop.x,
            y: crop.y,
            width: crop.width,
            height: crop.height,
          },
          resize: {
            enabled: edits.resizeEnabled === 1,
            width: plannedOutput.width,
            height: plannedOutput.height,
          },
          levels: {
            enabled: edits.levelsEnabled === 1,
            inputBlack: edits.inputBlack,
            inputWhite: edits.inputWhite,
            outputBlack: edits.outputBlack,
            outputWhite: edits.outputWhite,
          },
          channelGains: {
            enabled: edits.channelGainsEnabled === 1,
            red: edits.redGain,
            green: edits.greenGain,
            blue: edits.blueGain,
          },
          width: plannedOutput.width,
          height: plannedOutput.height,
          rendererSemanticsVersion: IMAGE_EDIT_SEMANTICS_VERSION,
          edits,
        },
        null,
        2,
      ),
    );
  });

const requireStringOption = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`--${label} must be a non-empty string.`);
  }
  return value;
};

const parseTile = (value: string) => {
  const [xStr, yStr, mipStr = '0'] = value.split(',');
  if (!xStr || !yStr) throw new Error('Invalid --tile format; expected x,y[,mip]');
  const x = xStr.trim();
  const y = yStr.trim();
  const mip = mipStr.trim();
  return normalizeTileKey({ x, y, mip });
};

const parseTargetInput = (_manifest: Manifest, dimensions: string, format: string | undefined) => {
  const [widthStr, heightStr] = dimensions.split(',');
  if (!widthStr || !heightStr) {
    throw new Error('Invalid --dimensions format; expected width,height');
  }
  const width = Number.parseInt(widthStr.trim(), 10);
  const height = Number.parseInt(heightStr.trim(), 10);
  return { width, height, format: format ?? 'png' };
};

const argv =
  process.argv[2] === '--' ? [...process.argv.slice(0, 2), ...process.argv.slice(3)] : undefined;
await program.parseAsync(argv);
