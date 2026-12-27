import type { RevisionIdentityInput, SnapshotIdentityInput } from '../src/revisionIdentity';

export const SNAPSHOT_DEFAULT_VECTOR = {
  input: {
    identityVersion: 1,
    sourceHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    editSchemaVersion: 5,
    rendererSemanticsVersion: 'imagevc-rgba-v5',
    edits: {
      cropEnabled: 0,
      cropX: 0,
      cropY: 0,
      cropWidth: 0,
      cropHeight: 0,
      resizeEnabled: 0,
      resizeWidth: 0,
      resizeHeight: 0,
      levelsEnabled: 0,
      inputBlack: 0,
      inputWhite: 255,
      outputBlack: 0,
      outputWhite: 255,
      channelGainsEnabled: 0,
      redGain: 100,
      greenGain: 100,
      blueGain: 100,
      rotationQuarterTurns: 0,
      flipHorizontal: 0,
      flipVertical: 0,
      brightness: 100,
      contrast: 100,
      saturation: 100,
      grayscale: 0,
      sepia: 0,
      invert: 0,
      hue: 0,
    },
  } satisfies SnapshotIdentityInput,
  canonical:
    '{"editSchemaVersion":5,"edits":{"blueGain":100,"brightness":100,"channelGainsEnabled":0,"contrast":100,"cropEnabled":0,"cropHeight":0,"cropWidth":0,"cropX":0,"cropY":0,"flipHorizontal":0,"flipVertical":0,"grayscale":0,"greenGain":100,"hue":0,"inputBlack":0,"inputWhite":255,"invert":0,"levelsEnabled":0,"outputBlack":0,"outputWhite":255,"redGain":100,"resizeEnabled":0,"resizeHeight":0,"resizeWidth":0,"rotationQuarterTurns":0,"saturation":100,"sepia":0},"identityVersion":1,"rendererSemanticsVersion":"imagevc-rgba-v5","sourceHash":"sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}',
  digest: '74de6499e22fea200faf4dfe2df43c60ce5b6e4d0bb85a565ac4798bf6684834',
  id: 'imagevc-snapshot-v1-sha256:74de6499e22fea200faf4dfe2df43c60ce5b6e4d0bb85a565ac4798bf6684834',
} as const;

export const SNAPSHOT_COMBINED_VECTOR = {
  input: {
    identityVersion: 1,
    sourceHash: 'sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    editSchemaVersion: 5,
    rendererSemanticsVersion: 'imagevc-rgba-v5',
    edits: {
      cropEnabled: 0,
      cropX: 0,
      cropY: 0,
      cropWidth: 0,
      cropHeight: 0,
      resizeEnabled: 0,
      resizeWidth: 0,
      resizeHeight: 0,
      levelsEnabled: 1,
      inputBlack: 10,
      inputWhite: 240,
      outputBlack: 5,
      outputWhite: 250,
      channelGainsEnabled: 1,
      redGain: 110,
      greenGain: 90,
      blueGain: 130,
      rotationQuarterTurns: 1,
      flipHorizontal: 1,
      flipVertical: 0,
      brightness: 120,
      contrast: 110,
      saturation: 90,
      grayscale: 25,
      sepia: 10,
      invert: 5,
      hue: 15,
    },
  } satisfies SnapshotIdentityInput,
  canonical:
    '{"editSchemaVersion":5,"edits":{"blueGain":130,"brightness":120,"channelGainsEnabled":1,"contrast":110,"cropEnabled":0,"cropHeight":0,"cropWidth":0,"cropX":0,"cropY":0,"flipHorizontal":1,"flipVertical":0,"grayscale":25,"greenGain":90,"hue":15,"inputBlack":10,"inputWhite":240,"invert":5,"levelsEnabled":1,"outputBlack":5,"outputWhite":250,"redGain":110,"resizeEnabled":0,"resizeHeight":0,"resizeWidth":0,"rotationQuarterTurns":1,"saturation":90,"sepia":10},"identityVersion":1,"rendererSemanticsVersion":"imagevc-rgba-v5","sourceHash":"sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"}',
  digest: '1c1c48b0dc317cc08e0a46c1f559f1044dd7b91fb1e426154698037f7d75865e',
  id: 'imagevc-snapshot-v1-sha256:1c1c48b0dc317cc08e0a46c1f559f1044dd7b91fb1e426154698037f7d75865e',
} as const;

export const ROOT_REVISION_VECTOR = {
  input: {
    identityVersion: 1,
    snapshotId: SNAPSHOT_DEFAULT_VECTOR.id,
    parentId: null,
    mergeParentId: null,
    message: 'Import demo.png',
    createdAt: '2026-01-02T03:04:05.678Z',
  } satisfies RevisionIdentityInput,
  canonical:
    '{"createdAt":"2026-01-02T03:04:05.678Z","identityVersion":1,"mergeParentId":null,"message":"Import demo.png","parentId":null,"snapshotId":"imagevc-snapshot-v1-sha256:74de6499e22fea200faf4dfe2df43c60ce5b6e4d0bb85a565ac4798bf6684834"}',
  digest: '56d3cdf38a558fc5a34f8aca3aceb58f75cb3ddd01955a6bc5620a7804d4d7be',
  id: 'imagevc-revision-v1-sha256:56d3cdf38a558fc5a34f8aca3aceb58f75cb3ddd01955a6bc5620a7804d4d7be',
} as const;

export const CHILD_REVISION_VECTOR = {
  input: {
    identityVersion: 1,
    snapshotId: SNAPSHOT_COMBINED_VECTOR.id,
    parentId: ROOT_REVISION_VECTOR.id,
    mergeParentId: null,
    message: 'Tune colors',
    createdAt: '2026-01-02T03:05:06.789Z',
  } satisfies RevisionIdentityInput,
  canonical:
    '{"createdAt":"2026-01-02T03:05:06.789Z","identityVersion":1,"mergeParentId":null,"message":"Tune colors","parentId":"imagevc-revision-v1-sha256:56d3cdf38a558fc5a34f8aca3aceb58f75cb3ddd01955a6bc5620a7804d4d7be","snapshotId":"imagevc-snapshot-v1-sha256:1c1c48b0dc317cc08e0a46c1f559f1044dd7b91fb1e426154698037f7d75865e"}',
  digest: '41f9e61d96c7dee531f93e917ed611aa0fe5dbe95377ddb5b29131678fcc61e6',
  id: 'imagevc-revision-v1-sha256:41f9e61d96c7dee531f93e917ed611aa0fe5dbe95377ddb5b29131678fcc61e6',
} as const;

export const MERGE_REVISION_VECTOR = {
  input: {
    identityVersion: 1,
    snapshotId: SNAPSHOT_COMBINED_VECTOR.id,
    parentId: CHILD_REVISION_VECTOR.id,
    mergeParentId: ROOT_REVISION_VECTOR.id,
    message: 'Merge feature',
    createdAt: '2026-01-02T03:06:07.890Z',
  } satisfies RevisionIdentityInput,
  canonical:
    '{"createdAt":"2026-01-02T03:06:07.890Z","identityVersion":1,"mergeParentId":"imagevc-revision-v1-sha256:56d3cdf38a558fc5a34f8aca3aceb58f75cb3ddd01955a6bc5620a7804d4d7be","message":"Merge feature","parentId":"imagevc-revision-v1-sha256:41f9e61d96c7dee531f93e917ed611aa0fe5dbe95377ddb5b29131678fcc61e6","snapshotId":"imagevc-snapshot-v1-sha256:1c1c48b0dc317cc08e0a46c1f559f1044dd7b91fb1e426154698037f7d75865e"}',
  digest: '3b6530197bd01aa5c5f3f914ae892568f90909aff9683b02aae40e4b48ca7afb',
  id: 'imagevc-revision-v1-sha256:3b6530197bd01aa5c5f3f914ae892568f90909aff9683b02aae40e4b48ca7afb',
} as const;
