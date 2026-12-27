import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_EDITS,
  checkoutImageBranch,
  commitImageRevision,
  createImageBranch,
  createImageRepository,
  createPendingImageMerge,
  getBranchHistory,
  previewImageBranchMerge,
  restorePendingImageMerge,
} from './editor-model';
import {
  MAX_PROJECT_BYTES,
  MAX_SOURCE_BYTES,
  createProjectFile,
  parseProjectFile,
} from './project-file';
import { hashSourceDataUrl, type SourceHash } from './source-integrity';

const pngBytes = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('0000000049454e44ae426082', 'hex'),
]);
const jpegBytes = Buffer.from('ffd8ff00ffd9', 'hex');
const dataUrl = (mime: 'png' | 'jpeg', bytes: Buffer): string =>
  `data:image/${mime};base64,${bytes.toString('base64')}`;
const validPng = dataUrl('png', pngBytes);
const validJpeg = dataUrl('jpeg', jpegBytes);
const validSvg = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>',
)}`;
const syntacticallyValidWrongHash = `sha256:${'0'.repeat(64)}` as SourceHash;

const basicProject = async (sourceDataUrl: string = validPng) => {
  const repository = createImageRepository('fixture.png', 1, sourceDataUrl);
  return createProjectFile(
    'fixture.png',
    sourceDataUrl,
    await hashSourceDataUrl(sourceDataUrl),
    repository,
    DEFAULT_EDITS,
  );
};

const conflictingProject = () => {
  const imported = createImageRepository('fixture.png', 1, validPng);
  const main = commitImageRevision(
    imported,
    { ...DEFAULT_EDITS, brightness: 120, contrast: 130 },
    'Advance main',
    2,
  );
  const root = getBranchHistory(main).at(-1);
  if (!root) throw new Error('Missing root revision');
  const branch = createImageBranch(main, 'incoming', root.id);
  const incoming = commitImageRevision(
    branch,
    { ...DEFAULT_EDITS, brightness: 80, contrast: 70 },
    'Advance incoming',
    3,
  );
  const repository = checkoutImageBranch(incoming, 'main');
  const preview = previewImageBranchMerge(repository, 'incoming');
  return { repository, preview };
};

describe('ImageVC project files', () => {
  it.each([
    ['PNG', validPng],
    ['JPEG', validJpeg],
    ['safe demo SVG', validSvg],
  ])('reopens a valid %s source', async (_label, sourceDataUrl) => {
    await expect(
      parseProjectFile(JSON.stringify(await basicProject(sourceDataUrl))),
    ).resolves.toEqual(expect.objectContaining({ sourceDataUrl }));
  });

  it('preserves the exact source hash during serialization and reopen', async () => {
    const sourceHash = await hashSourceDataUrl(validPng);
    const project = await basicProject();

    expect(project.sourceHash).toBe(sourceHash);
    await expect(parseProjectFile(JSON.stringify(project))).resolves.toEqual(
      expect.objectContaining({ sourceHash }),
    );
  });

  it('rejects legacy hashless projects with an explicit migration error', async () => {
    const project = (await basicProject()) as unknown as Record<string, unknown>;
    delete project.sourceHash;

    await expect(parseProjectFile(JSON.stringify(project))).rejects.toThrow(
      /legacy.*sourceHash.*requires migration/i,
    );
  });

  it('rejects malformed source hash syntax', async () => {
    const project = (await basicProject()) as unknown as { sourceHash: string };
    project.sourceHash = 'SHA256:not-a-strict-digest';

    await expect(parseProjectFile(JSON.stringify(project))).rejects.toThrow(
      /strict sha256.*lowercase hexadecimal/i,
    );
  });

  it('rejects tampered source bytes that retain the old hash', async () => {
    const project = await basicProject(validSvg);
    project.sourceDataUrl = project.sourceDataUrl.replace('width%3D%221%22', 'width%3D%222%22');

    await expect(parseProjectFile(JSON.stringify(project))).rejects.toThrow(
      /hash does not match.*tampered/i,
    );
  });

  it('leaves a previously parsed project object untouched after a later invalid import', async () => {
    const prior = await parseProjectFile(JSON.stringify(await basicProject()));
    const snapshot = structuredClone(prior);
    const invalid = await basicProject();
    invalid.sourceHash = syntacticallyValidWrongHash;

    await expect(parseProjectFile(JSON.stringify(invalid))).rejects.toThrow(/hash does not match/);
    expect(prior).toEqual(snapshot);
  });

  it.each([
    ['forged PNG MIME', dataUrl('png', jpegBytes)],
    ['forged JPEG MIME', dataUrl('jpeg', pngBytes)],
    ['invalid base64', 'data:image/png;base64,!!!!'],
    ['empty decoded content', 'data:image/png;base64,'],
    ['truncated PNG', dataUrl('png', pngBytes.subarray(0, 10))],
    ['truncated JPEG', dataUrl('jpeg', jpegBytes.subarray(0, -2))],
    ['PNG bytes after IEND', dataUrl('png', Buffer.concat([pngBytes, Buffer.from([0])]))],
    ['JPEG bytes after EOI', dataUrl('jpeg', Buffer.concat([jpegBytes, Buffer.from([0])]))],
    ['invalid SVG percent encoding', 'data:image/svg+xml;charset=utf-8,%E0%A4%A'],
    [
      'script SVG',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg><script>alert(1)</script></svg>')}`,
    ],
    [
      'foreign-object SVG',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg><foreignObject/></svg>')}`,
    ],
    [
      'event-handler SVG',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg onload="alert(1)"/>')}`,
    ],
    [
      'script-protocol SVG',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg><a href="javascript:alert(1)"/></svg>')}`,
    ],
    [
      'external-resource SVG',
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg><image href="https://example.com/x.png"/></svg>')}`,
    ],
  ])('rejects %s', async (_label, sourceDataUrl) => {
    const project = await basicProject();
    project.sourceDataUrl = sourceDataUrl;
    await expect(parseProjectFile(JSON.stringify(project))).rejects.toThrow(
      /incomplete, unsafe, or malformed/,
    );
  });

  it('rejects project and decoded-source data above the documented limits', async () => {
    await expect(parseProjectFile(' '.repeat(MAX_PROJECT_BYTES + 1))).rejects.toThrow(/64 MiB/);

    const oversizedPayload = 'A'.repeat(Math.ceil((MAX_SOURCE_BYTES + 1) / 3) * 4);
    const oversized = await basicProject();
    oversized.sourceDataUrl = `data:image/png;base64,${oversizedPayload}`;
    await expect(parseProjectFile(JSON.stringify(oversized))).rejects.toThrow(
      /incomplete, unsafe, or malformed/,
    );
  });

  it('rejects a malformed repository graph', async () => {
    const project = (await basicProject()) as unknown as {
      repository: { branches: Record<string, string> };
    };
    project.repository.branches.main = 'rev-missing';
    await expect(parseProjectFile(JSON.stringify(project))).rejects.toThrow(
      /incomplete, unsafe, or malformed/,
    );
  });

  it('exports and reopens a partially resolved merge', async () => {
    const { repository, preview } = conflictingProject();
    const pendingMerge = createPendingImageMerge(preview, {
      brightness: { choice: 'current', value: 120 },
    });
    const restored = restorePendingImageMerge(repository, pendingMerge);
    const parsed = await parseProjectFile(
      JSON.stringify(
        createProjectFile(
          'fixture.png',
          validPng,
          await hashSourceDataUrl(validPng),
          repository,
          restored.workingEdits,
          pendingMerge,
        ),
      ),
    );

    expect(parsed.pendingMerge?.resolutions).toEqual(pendingMerge.resolutions);
    expect(
      restorePendingImageMerge(parsed.repository, parsed.pendingMerge).unresolvedConflicts,
    ).toEqual([expect.objectContaining({ key: 'contrast' })]);
  });

  it('exports and reopens a completely resolved merge', async () => {
    const { repository, preview } = conflictingProject();
    const pendingMerge = createPendingImageMerge(preview, {
      brightness: { choice: 'incoming', value: 80 },
      contrast: { choice: 'custom', value: 105 },
    });
    const restored = restorePendingImageMerge(repository, pendingMerge);
    const parsed = await parseProjectFile(
      JSON.stringify(
        createProjectFile(
          'fixture.png',
          validPng,
          await hashSourceDataUrl(validPng),
          repository,
          restored.workingEdits,
          pendingMerge,
        ),
      ),
    );

    expect(
      restorePendingImageMerge(parsed.repository, parsed.pendingMerge).unresolvedConflicts,
    ).toEqual([]);
  });

  it('rejects malformed resolution keys and resolution/value mismatches', async () => {
    const { repository, preview } = conflictingProject();
    const pendingMerge = createPendingImageMerge(preview, {
      brightness: { choice: 'current', value: 120 },
    });
    const restored = restorePendingImageMerge(repository, pendingMerge);
    const project = createProjectFile(
      'fixture.png',
      validPng,
      await hashSourceDataUrl(validPng),
      repository,
      restored.workingEdits,
      pendingMerge,
    ) as unknown as {
      pendingMerge: { resolutions: Record<string, unknown> };
      workingEdits: Record<string, number>;
    };

    project.pendingMerge.resolutions.unknown = { choice: 'custom', value: 100 };
    await expect(parseProjectFile(JSON.stringify(project))).rejects.toThrow(
      /unknown resolution key/,
    );

    delete project.pendingMerge.resolutions.unknown;
    project.workingEdits.brightness = 80;
    await expect(parseProjectFile(JSON.stringify(project))).rejects.toThrow(/do not match/);
  });
});
