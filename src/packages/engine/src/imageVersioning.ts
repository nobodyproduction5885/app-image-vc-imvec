export interface CropEditSettings {
  cropEnabled: 0 | 1;
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
}

export interface ResizeEditSettings {
  resizeEnabled: 0 | 1;
  resizeWidth: number;
  resizeHeight: number;
}

export interface LevelsEditSettings {
  levelsEnabled: 0 | 1;
  inputBlack: number;
  inputWhite: number;
  outputBlack: number;
  outputWhite: number;
}

export interface ChannelGainsEditSettings {
  channelGainsEnabled: 0 | 1;
  redGain: number;
  greenGain: number;
  blueGain: number;
}

export const MAX_RENDER_OUTPUT_EDGE = 16_384;
export const MAX_RENDER_OUTPUT_PIXELS = 67_108_864;

export interface ValidatedRenderOutputDimensions {
  width: number;
  height: number;
  pixels: number;
  rgbaBytes: number;
}

export const validateRenderOutputDimensions = (
  width: number,
  height: number,
): ValidatedRenderOutputDimensions => {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new RangeError('Resize output dimensions must be positive safe integers.');
  }
  if (width > MAX_RENDER_OUTPUT_EDGE || height > MAX_RENDER_OUTPUT_EDGE) {
    throw new RangeError(
      `Resize output dimensions exceed the ${MAX_RENDER_OUTPUT_EDGE}-pixel edge limit.`,
    );
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > MAX_RENDER_OUTPUT_PIXELS) {
    throw new RangeError(
      `Resize output pixel count exceeds the ${MAX_RENDER_OUTPUT_PIXELS}-pixel limit.`,
    );
  }
  if (pixels > Math.floor(Number.MAX_SAFE_INTEGER / 4)) {
    throw new RangeError('Resize output byte length exceeds the safe integer range.');
  }
  return { width, height, pixels, rgbaBytes: pixels * 4 };
};

export interface EditSettings
  extends CropEditSettings,
    ResizeEditSettings,
    LevelsEditSettings,
    ChannelGainsEditSettings {
  rotationQuarterTurns: 0 | 1 | 2 | 3;
  flipHorizontal: 0 | 1;
  flipVertical: 0 | 1;
  brightness: number;
  contrast: number;
  saturation: number;
  grayscale: number;
  sepia: number;
  invert: number;
  hue: number;
}

export type LegacyRevisionId = `rev-${string}`;

export interface LegacyRevisionIdentityInput {
  parentId: LegacyRevisionId | null;
  mergeParentId: LegacyRevisionId | null | undefined;
  branch: string;
  message: string;
  edits: EditSettings;
  createdAt: string;
  identitySalt: string;
}

export type LegacyRevisionIdComputer = (input: LegacyRevisionIdentityInput) => LegacyRevisionId;

export const CROP_EDIT_SETTING_KEYS = [
  'cropEnabled',
  'cropX',
  'cropY',
  'cropWidth',
  'cropHeight',
] as const;

export const RESIZE_EDIT_SETTING_KEYS = ['resizeEnabled', 'resizeWidth', 'resizeHeight'] as const;

export const LEVELS_EDIT_SETTING_KEYS = [
  'levelsEnabled',
  'inputBlack',
  'inputWhite',
  'outputBlack',
  'outputWhite',
] as const;

export const CHANNEL_GAIN_EDIT_SETTING_KEYS = [
  'channelGainsEnabled',
  'redGain',
  'greenGain',
  'blueGain',
] as const;

export const SCALAR_EDIT_SETTING_KEYS = [
  'rotationQuarterTurns',
  'flipHorizontal',
  'flipVertical',
  'brightness',
  'contrast',
  'saturation',
  'grayscale',
  'sepia',
  'invert',
  'hue',
] as const;

export const EDIT_SETTING_KEYS = [
  ...CROP_EDIT_SETTING_KEYS,
  ...RESIZE_EDIT_SETTING_KEYS,
  ...LEVELS_EDIT_SETTING_KEYS,
  ...CHANNEL_GAIN_EDIT_SETTING_KEYS,
  ...SCALAR_EDIT_SETTING_KEYS,
] as const;

export type EditSettingKey = (typeof EDIT_SETTING_KEYS)[number];
export type CropEditSettingKey = (typeof CROP_EDIT_SETTING_KEYS)[number];
export type ResizeEditSettingKey = (typeof RESIZE_EDIT_SETTING_KEYS)[number];
export type LevelsEditSettingKey = (typeof LEVELS_EDIT_SETTING_KEYS)[number];
export type ChannelGainEditSettingKey = (typeof CHANNEL_GAIN_EDIT_SETTING_KEYS)[number];
export type ScalarEditSettingKey = (typeof SCALAR_EDIT_SETTING_KEYS)[number];

export interface ImageRevision {
  id: string;
  parentId: string | null;
  mergeParentId?: string;
  branch: string;
  message: string;
  createdAt: string;
  edits: EditSettings;
}

export interface ImageRepositoryState {
  currentBranch: string;
  branches: Record<string, string>;
  revisions: Record<string, ImageRevision>;
}

export interface ImageBranchDifference {
  key: ScalarEditSettingKey;
  base: number;
  current: number;
  incoming: number;
}

export interface CropEditDifference {
  base: CropEditSettings;
  current: CropEditSettings;
  incoming: CropEditSettings;
}

export interface ResizeEditDifference {
  base: ResizeEditSettings;
  current: ResizeEditSettings;
  incoming: ResizeEditSettings;
}

export interface LevelsEditDifference {
  base: LevelsEditSettings;
  current: LevelsEditSettings;
  incoming: LevelsEditSettings;
}

export interface ChannelGainsEditDifference {
  base: ChannelGainsEditSettings;
  current: ChannelGainsEditSettings;
  incoming: ChannelGainsEditSettings;
}

export interface ImageBranchComparison {
  currentBranch: string;
  incomingBranch: string;
  baseRevisionId: string;
  currentRevisionId: string;
  incomingRevisionId: string;
  differences: ImageBranchDifference[];
  cropDifference: CropEditDifference | null;
  resizeDifference: ResizeEditDifference | null;
  levelsDifference: LevelsEditDifference | null;
  channelGainsDifference: ChannelGainsEditDifference | null;
}

export interface ImageMergePreview extends ImageBranchComparison {
  mergedEdits: EditSettings;
  conflicts: ImageBranchDifference[];
  cropConflict: CropEditDifference | null;
  resizeConflict: ResizeEditDifference | null;
  levelsConflict: LevelsEditDifference | null;
  channelGainsConflict: ChannelGainsEditDifference | null;
}

export type ImageMergeResolutionChoice = 'current' | 'incoming' | 'custom';

export interface ImageMergeResolution {
  choice: ImageMergeResolutionChoice;
  value: number;
}

export interface CropImageMergeResolution {
  choice: ImageMergeResolutionChoice;
  value: CropEditSettings;
}

export interface ResizeImageMergeResolution {
  choice: ImageMergeResolutionChoice;
  value: ResizeEditSettings;
}

export interface LevelsImageMergeResolution {
  choice: ImageMergeResolutionChoice;
  value: LevelsEditSettings;
}

export interface ChannelGainsImageMergeResolution {
  choice: ImageMergeResolutionChoice;
  value: ChannelGainsEditSettings;
}

export interface PendingImageMerge {
  currentBranch: string;
  incomingBranch: string;
  expectedCurrentRevisionId: string;
  expectedIncomingRevisionId: string;
  expectedBaseRevisionId: string;
  resolutions: Partial<Record<ScalarEditSettingKey, ImageMergeResolution>>;
  cropResolution: CropImageMergeResolution | null;
  resizeResolution: ResizeImageMergeResolution | null;
  levelsResolution: LevelsImageMergeResolution | null;
  channelGainsResolution: ChannelGainsImageMergeResolution | null;
}

export interface RestoredPendingImageMerge {
  pendingMerge: PendingImageMerge;
  preview: ImageMergePreview;
  workingEdits: EditSettings;
  unresolvedConflicts: ImageBranchDifference[];
  unresolvedCropConflict: CropEditDifference | null;
  unresolvedResizeConflict: ResizeEditDifference | null;
  unresolvedLevelsConflict: LevelsEditDifference | null;
  unresolvedChannelGainsConflict: ChannelGainsEditDifference | null;
}

export const DEFAULT_EDITS: EditSettings = {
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
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const inRange = (value: unknown, minimum: number, maximum: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum;

const EDIT_SETTING_RANGES: Record<EditSettingKey, readonly [number, number]> = {
  cropEnabled: [0, 1],
  cropX: [0, Number.MAX_SAFE_INTEGER],
  cropY: [0, Number.MAX_SAFE_INTEGER],
  cropWidth: [0, Number.MAX_SAFE_INTEGER],
  cropHeight: [0, Number.MAX_SAFE_INTEGER],
  resizeEnabled: [0, 1],
  resizeWidth: [0, Number.MAX_SAFE_INTEGER],
  resizeHeight: [0, Number.MAX_SAFE_INTEGER],
  levelsEnabled: [0, 1],
  inputBlack: [0, 255],
  inputWhite: [0, 255],
  outputBlack: [0, 255],
  outputWhite: [0, 255],
  channelGainsEnabled: [0, 1],
  redGain: [0, 400],
  greenGain: [0, 400],
  blueGain: [0, 400],
  rotationQuarterTurns: [0, 3],
  flipHorizontal: [0, 1],
  flipVertical: [0, 1],
  brightness: [0, 200],
  contrast: [0, 200],
  saturation: [0, 200],
  grayscale: [0, 100],
  sepia: [0, 100],
  invert: [0, 100],
  hue: [-180, 180],
};

const isScalarEditSettingKey = (value: string): value is ScalarEditSettingKey =>
  SCALAR_EDIT_SETTING_KEYS.some((key) => key === value);

const isImageMergeResolutionChoice = (value: unknown): value is ImageMergeResolutionChoice =>
  value === 'current' || value === 'incoming' || value === 'custom';

export const isEditSettingValue = (key: EditSettingKey, value: unknown): value is number => {
  const [minimum, maximum] = EDIT_SETTING_RANGES[key];
  if (!inRange(value, minimum, maximum)) return false;
  if (
    key === 'cropEnabled' ||
    key === 'cropX' ||
    key === 'cropY' ||
    key === 'cropWidth' ||
    key === 'cropHeight' ||
    key === 'resizeEnabled' ||
    key === 'resizeWidth' ||
    key === 'resizeHeight' ||
    key === 'levelsEnabled' ||
    key === 'inputBlack' ||
    key === 'inputWhite' ||
    key === 'outputBlack' ||
    key === 'outputWhite' ||
    key === 'channelGainsEnabled' ||
    key === 'redGain' ||
    key === 'greenGain' ||
    key === 'blueGain' ||
    key === 'rotationQuarterTurns' ||
    key === 'flipHorizontal' ||
    key === 'flipVertical'
  ) {
    return Number.isSafeInteger(value);
  }
  return true;
};

export const isLevelsEditSettings = (value: unknown): value is LevelsEditSettings => {
  if (!isRecord(value)) return false;
  const { levelsEnabled, inputBlack, inputWhite, outputBlack, outputWhite } = value;
  if (
    !isEditSettingValue('levelsEnabled', levelsEnabled) ||
    !isEditSettingValue('inputBlack', inputBlack) ||
    !isEditSettingValue('inputWhite', inputWhite) ||
    !isEditSettingValue('outputBlack', outputBlack) ||
    !isEditSettingValue('outputWhite', outputWhite)
  ) {
    return false;
  }
  return levelsEnabled === 0
    ? inputBlack === 0 && inputWhite === 255 && outputBlack === 0 && outputWhite === 255
    : inputBlack < inputWhite && outputBlack <= outputWhite;
};

export const isChannelGainsEditSettings = (value: unknown): value is ChannelGainsEditSettings => {
  if (!isRecord(value)) return false;
  const { channelGainsEnabled, redGain, greenGain, blueGain } = value;
  if (
    !isEditSettingValue('channelGainsEnabled', channelGainsEnabled) ||
    !isEditSettingValue('redGain', redGain) ||
    !isEditSettingValue('greenGain', greenGain) ||
    !isEditSettingValue('blueGain', blueGain)
  ) {
    return false;
  }
  return channelGainsEnabled === 0
    ? redGain === 100 && greenGain === 100 && blueGain === 100
    : true;
};

export const isCropEditSettings = (value: unknown): value is CropEditSettings => {
  if (!isRecord(value)) return false;
  const enabled = value.cropEnabled;
  const cropX = value.cropX;
  const cropY = value.cropY;
  const cropWidth = value.cropWidth;
  const cropHeight = value.cropHeight;
  if (
    !isEditSettingValue('cropEnabled', enabled) ||
    !isEditSettingValue('cropX', cropX) ||
    !isEditSettingValue('cropY', cropY) ||
    !isEditSettingValue('cropWidth', cropWidth) ||
    !isEditSettingValue('cropHeight', cropHeight)
  ) {
    return false;
  }
  return enabled === 0
    ? cropX === 0 && cropY === 0 && cropWidth === 0 && cropHeight === 0
    : cropWidth > 0 && cropHeight > 0;
};

export const isResizeEditSettings = (value: unknown): value is ResizeEditSettings => {
  if (!isRecord(value)) return false;
  const enabled = value.resizeEnabled;
  const resizeWidth = value.resizeWidth;
  const resizeHeight = value.resizeHeight;
  if (
    !isEditSettingValue('resizeEnabled', enabled) ||
    !isEditSettingValue('resizeWidth', resizeWidth) ||
    !isEditSettingValue('resizeHeight', resizeHeight)
  ) {
    return false;
  }
  if (enabled === 0) return resizeWidth === 0 && resizeHeight === 0;
  if (resizeWidth <= 0 || resizeHeight <= 0) return false;
  try {
    validateRenderOutputDimensions(resizeWidth, resizeHeight);
    return true;
  } catch {
    return false;
  }
};

export const validateResizeEditSettings = (
  value: unknown,
  name: string = 'Resize settings',
): ResizeEditSettings => {
  if (!isResizeEditSettings(value)) {
    throw new Error(`${name} are malformed or exceed the supported output limits.`);
  }
  return copyResizeEditSettings(value);
};

export const isEditSettings = (value: unknown): value is EditSettings => {
  if (!isRecord(value)) return false;
  return (
    EDIT_SETTING_KEYS.every((key) => isEditSettingValue(key, value[key])) &&
    isCropEditSettings(value) &&
    isResizeEditSettings(value) &&
    isLevelsEditSettings(value) &&
    isChannelGainsEditSettings(value)
  );
};

const copyEdits = (edits: EditSettings): EditSettings => ({ ...edits });

export const copyCropEditSettings = (edits: CropEditSettings): CropEditSettings => ({
  cropEnabled: edits.cropEnabled,
  cropX: edits.cropX,
  cropY: edits.cropY,
  cropWidth: edits.cropWidth,
  cropHeight: edits.cropHeight,
});

export const cropEditSettingsEqual = (left: CropEditSettings, right: CropEditSettings): boolean =>
  CROP_EDIT_SETTING_KEYS.every((key) => left[key] === right[key]);

export const copyResizeEditSettings = (edits: ResizeEditSettings): ResizeEditSettings => ({
  resizeEnabled: edits.resizeEnabled,
  resizeWidth: edits.resizeWidth,
  resizeHeight: edits.resizeHeight,
});

export const resizeEditSettingsEqual = (
  left: ResizeEditSettings,
  right: ResizeEditSettings,
): boolean => RESIZE_EDIT_SETTING_KEYS.every((key) => left[key] === right[key]);

export const copyLevelsEditSettings = (edits: LevelsEditSettings): LevelsEditSettings => ({
  levelsEnabled: edits.levelsEnabled,
  inputBlack: edits.inputBlack,
  inputWhite: edits.inputWhite,
  outputBlack: edits.outputBlack,
  outputWhite: edits.outputWhite,
});

export const levelsEditSettingsEqual = (
  left: LevelsEditSettings,
  right: LevelsEditSettings,
): boolean => LEVELS_EDIT_SETTING_KEYS.every((key) => left[key] === right[key]);

export const copyChannelGainsEditSettings = (
  edits: ChannelGainsEditSettings,
): ChannelGainsEditSettings => ({
  channelGainsEnabled: edits.channelGainsEnabled,
  redGain: edits.redGain,
  greenGain: edits.greenGain,
  blueGain: edits.blueGain,
});

export const channelGainsEditSettingsEqual = (
  left: ChannelGainsEditSettings,
  right: ChannelGainsEditSettings,
): boolean => CHANNEL_GAIN_EDIT_SETTING_KEYS.every((key) => left[key] === right[key]);

const assignCropEditSettings = (edits: EditSettings, crop: CropEditSettings): void => {
  const target = edits as unknown as Record<CropEditSettingKey, number>;
  for (const key of CROP_EDIT_SETTING_KEYS) target[key] = crop[key];
};

const assignResizeEditSettings = (edits: EditSettings, resize: ResizeEditSettings): void => {
  const target = edits as unknown as Record<ResizeEditSettingKey, number>;
  for (const key of RESIZE_EDIT_SETTING_KEYS) target[key] = resize[key];
};

const assignLevelsEditSettings = (edits: EditSettings, levels: LevelsEditSettings): void => {
  const target = edits as unknown as Record<LevelsEditSettingKey, number>;
  for (const key of LEVELS_EDIT_SETTING_KEYS) target[key] = levels[key];
};

const assignChannelGainsEditSettings = (
  edits: EditSettings,
  gains: ChannelGainsEditSettings,
): void => {
  const target = edits as unknown as Record<ChannelGainEditSettingKey, number>;
  for (const key of CHANNEL_GAIN_EDIT_SETTING_KEYS) target[key] = gains[key];
};

const assignEditValue = (edits: EditSettings, key: ScalarEditSettingKey, value: number): void => {
  (edits as unknown as Record<ScalarEditSettingKey, number>)[key] = value;
};

const LEGACY_REVISION_ID_PATTERN = /^rev-[0-9a-f]{16}$/;

export const isLegacyRevisionId = (value: unknown): value is LegacyRevisionId =>
  typeof value === 'string' && LEGACY_REVISION_ID_PATTERN.test(value);

export const parseLegacyRevisionId = (value: unknown): LegacyRevisionId => {
  if (!isLegacyRevisionId(value)) {
    throw new Error(
      'Legacy revision ID must match rev- followed by 16 lowercase hexadecimal characters.',
    );
  }
  return value;
};

const hashText = (value: string): string => {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first ^= code;
    first = Math.imul(first, 0x01000193);
    second ^= code + index;
    second = Math.imul(second, 0x85ebca6b);
  }
  return `${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0)
    .toString(16)
    .padStart(8, '0')}`;
};

export const serializeLegacyRevisionIdentity = (input: LegacyRevisionIdentityInput): string =>
  JSON.stringify({
    parentId: input.parentId,
    mergeParentId: input.mergeParentId ?? null,
    branch: input.branch,
    message: input.message,
    edits: {
      brightness: input.edits.brightness,
      contrast: input.edits.contrast,
      saturation: input.edits.saturation,
      grayscale: input.edits.grayscale,
      sepia: input.edits.sepia,
      invert: input.edits.invert,
      hue: input.edits.hue,
    },
    createdAt: input.createdAt,
    identitySalt: input.identitySalt,
  });

export const computeLegacyRevisionId: LegacyRevisionIdComputer = (input) =>
  `rev-${hashText(serializeLegacyRevisionIdentity(input))}`;

const requireRevision = (state: ImageRepositoryState, revisionIdValue: string): ImageRevision => {
  const revision = state.revisions[revisionIdValue];
  if (!revision) throw new Error(`Unknown revision: ${revisionIdValue}`);
  return revision;
};

const requireBranchHead = (state: ImageRepositoryState, branch: string): ImageRevision => {
  const head = state.branches[branch];
  if (!head) throw new Error(`Unknown branch: ${branch}`);
  return requireRevision(state, head);
};

const revisionParents = (revision: ImageRevision): string[] => {
  const parents: string[] = [];
  if (revision.parentId) parents.push(revision.parentId);
  if (revision.mergeParentId) parents.push(revision.mergeParentId);
  return parents;
};

const ancestorDistances = (
  state: ImageRepositoryState,
  revisionIdValue: string,
): Map<string, number> => {
  const distances = new Map<string, number>();
  const queue: Array<{ id: string; distance: number }> = [{ id: revisionIdValue, distance: 0 }];

  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const existing = distances.get(next.id);
    if (existing !== undefined && existing <= next.distance) continue;
    distances.set(next.id, next.distance);

    const revision = requireRevision(state, next.id);
    for (const parentId of revisionParents(revision)) {
      queue.push({ id: parentId, distance: next.distance + 1 });
    }
  }

  return distances;
};

export const createImageRepository = (
  sourceName: string,
  now: number = Date.now(),
  sourceIdentity: string = sourceName,
): ImageRepositoryState => {
  const createdAt = new Date(now).toISOString();
  const message = `Import ${sourceName}`;
  const id = computeLegacyRevisionId({
    parentId: null,
    mergeParentId: null,
    branch: 'main',
    message,
    edits: DEFAULT_EDITS,
    createdAt,
    identitySalt: sourceIdentity,
  });
  const initial: ImageRevision = {
    id,
    parentId: null,
    branch: 'main',
    message,
    createdAt,
    edits: copyEdits(DEFAULT_EDITS),
  };

  return {
    currentBranch: 'main',
    branches: { main: id },
    revisions: { [id]: initial },
  };
};

export const getCurrentRevision = (state: ImageRepositoryState): ImageRevision =>
  requireBranchHead(state, state.currentBranch);

export const commitImageRevision = (
  state: ImageRepositoryState,
  edits: EditSettings,
  rawMessage: string,
  now: number = Date.now(),
): ImageRepositoryState => {
  if (!isEditSettings(edits)) throw new Error('Edit settings are outside the supported ranges.');
  const parent = getCurrentRevision(state);
  const message = rawMessage.trim() || 'Update image';
  const createdAt = new Date(now).toISOString();
  const id = computeLegacyRevisionId({
    parentId: parent.id as LegacyRevisionId,
    mergeParentId: null,
    branch: state.currentBranch,
    message,
    edits,
    createdAt,
    identitySalt: '',
  });
  const revision: ImageRevision = {
    id,
    parentId: parent.id,
    branch: state.currentBranch,
    message,
    createdAt,
    edits: copyEdits(edits),
  };

  return {
    ...state,
    branches: { ...state.branches, [state.currentBranch]: id },
    revisions: { ...state.revisions, [id]: revision },
  };
};

export const createImageBranch = (
  state: ImageRepositoryState,
  rawName: string,
  fromRevisionId?: string,
): ImageRepositoryState => {
  const name = rawName.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(name)) {
    throw new Error(
      'Branch names may contain letters, numbers, dots, underscores, slashes, and hyphens.',
    );
  }
  if (state.branches[name]) throw new Error(`Branch already exists: ${name}`);

  const baseRevisionId = fromRevisionId ?? state.branches[state.currentBranch];
  if (!baseRevisionId) throw new Error('The current branch has no revision to branch from.');
  requireRevision(state, baseRevisionId);

  return {
    ...state,
    currentBranch: name,
    branches: { ...state.branches, [name]: baseRevisionId },
  };
};

export const checkoutImageBranch = (
  state: ImageRepositoryState,
  branch: string,
): ImageRepositoryState => {
  requireBranchHead(state, branch);
  return { ...state, currentBranch: branch };
};

export const getBranchHistory = (
  state: ImageRepositoryState,
  branch: string = state.currentBranch,
): ImageRevision[] => {
  const head = state.branches[branch];
  if (!head) return [];

  const result: ImageRevision[] = [];
  const visited = new Set<string>();
  let cursor: string | null = head;

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const revision: ImageRevision | undefined = state.revisions[cursor];
    if (!revision) break;
    result.push(revision);
    cursor = revision.parentId;
  }

  return result;
};

export const findCommonImageAncestor = (
  state: ImageRepositoryState,
  leftRevisionId: string,
  rightRevisionId: string,
): ImageRevision | null => {
  const leftDistances = ancestorDistances(state, leftRevisionId);
  const rightDistances = ancestorDistances(state, rightRevisionId);
  let best: { id: string; maximumDistance: number; totalDistance: number } | null = null;

  for (const [id, leftDistance] of leftDistances) {
    const rightDistance = rightDistances.get(id);
    if (rightDistance === undefined) continue;
    const candidate = {
      id,
      maximumDistance: Math.max(leftDistance, rightDistance),
      totalDistance: leftDistance + rightDistance,
    };
    if (
      !best ||
      candidate.maximumDistance < best.maximumDistance ||
      (candidate.maximumDistance === best.maximumDistance &&
        candidate.totalDistance < best.totalDistance) ||
      (candidate.maximumDistance === best.maximumDistance &&
        candidate.totalDistance === best.totalDistance &&
        candidate.id < best.id)
    ) {
      best = candidate;
    }
  }

  return best ? requireRevision(state, best.id) : null;
};

export const compareImageBranches = (
  state: ImageRepositoryState,
  incomingBranch: string,
  currentBranch: string = state.currentBranch,
): ImageBranchComparison => {
  const current = requireBranchHead(state, currentBranch);
  const incoming = requireBranchHead(state, incomingBranch);
  const base = findCommonImageAncestor(state, current.id, incoming.id);
  if (!base)
    throw new Error(`Branches ${currentBranch} and ${incomingBranch} have no common ancestor.`);

  const differences = SCALAR_EDIT_SETTING_KEYS.flatMap((key): ImageBranchDifference[] => {
    if (current.edits[key] === incoming.edits[key]) return [];
    return [
      {
        key,
        base: base.edits[key],
        current: current.edits[key],
        incoming: incoming.edits[key],
      },
    ];
  });
  const baseCrop = copyCropEditSettings(base.edits);
  const currentCrop = copyCropEditSettings(current.edits);
  const incomingCrop = copyCropEditSettings(incoming.edits);
  const cropDifference = cropEditSettingsEqual(currentCrop, incomingCrop)
    ? null
    : { base: baseCrop, current: currentCrop, incoming: incomingCrop };
  const baseResize = copyResizeEditSettings(base.edits);
  const currentResize = copyResizeEditSettings(current.edits);
  const incomingResize = copyResizeEditSettings(incoming.edits);
  const resizeDifference = resizeEditSettingsEqual(currentResize, incomingResize)
    ? null
    : { base: baseResize, current: currentResize, incoming: incomingResize };
  const baseLevels = copyLevelsEditSettings(base.edits);
  const currentLevels = copyLevelsEditSettings(current.edits);
  const incomingLevels = copyLevelsEditSettings(incoming.edits);
  const levelsDifference = levelsEditSettingsEqual(currentLevels, incomingLevels)
    ? null
    : { base: baseLevels, current: currentLevels, incoming: incomingLevels };
  const baseChannelGains = copyChannelGainsEditSettings(base.edits);
  const currentChannelGains = copyChannelGainsEditSettings(current.edits);
  const incomingChannelGains = copyChannelGainsEditSettings(incoming.edits);
  const channelGainsDifference = channelGainsEditSettingsEqual(
    currentChannelGains,
    incomingChannelGains,
  )
    ? null
    : {
        base: baseChannelGains,
        current: currentChannelGains,
        incoming: incomingChannelGains,
      };

  return {
    currentBranch,
    incomingBranch,
    baseRevisionId: base.id,
    currentRevisionId: current.id,
    incomingRevisionId: incoming.id,
    differences,
    cropDifference,
    resizeDifference,
    levelsDifference,
    channelGainsDifference,
  };
};

export const previewImageBranchMerge = (
  state: ImageRepositoryState,
  incomingBranch: string,
): ImageMergePreview => {
  if (incomingBranch === state.currentBranch) {
    throw new Error('Choose a different branch to merge.');
  }
  const comparison = compareImageBranches(state, incomingBranch);
  const base = requireRevision(state, comparison.baseRevisionId);
  const current = requireRevision(state, comparison.currentRevisionId);
  const incoming = requireRevision(state, comparison.incomingRevisionId);
  const mergedEdits = copyEdits(current.edits);
  const conflicts: ImageBranchDifference[] = [];

  for (const difference of comparison.differences) {
    const { key } = difference;
    const baseValue = base.edits[key];
    const currentValue = current.edits[key];
    const incomingValue = incoming.edits[key];

    if (currentValue === baseValue) {
      assignEditValue(mergedEdits, key, incomingValue);
    } else if (incomingValue !== baseValue && incomingValue !== currentValue) {
      conflicts.push(difference);
    }
  }

  let cropConflict: CropEditDifference | null = null;
  if (comparison.cropDifference) {
    const {
      base: baseCrop,
      current: currentCrop,
      incoming: incomingCrop,
    } = comparison.cropDifference;
    if (cropEditSettingsEqual(currentCrop, baseCrop)) {
      assignCropEditSettings(mergedEdits, incomingCrop);
    } else if (
      !cropEditSettingsEqual(incomingCrop, baseCrop) &&
      !cropEditSettingsEqual(incomingCrop, currentCrop)
    ) {
      cropConflict = {
        base: copyCropEditSettings(baseCrop),
        current: copyCropEditSettings(currentCrop),
        incoming: copyCropEditSettings(incomingCrop),
      };
    }
  }

  let resizeConflict: ResizeEditDifference | null = null;
  if (comparison.resizeDifference) {
    const {
      base: baseResize,
      current: currentResize,
      incoming: incomingResize,
    } = comparison.resizeDifference;
    if (resizeEditSettingsEqual(currentResize, baseResize)) {
      assignResizeEditSettings(mergedEdits, incomingResize);
    } else if (
      !resizeEditSettingsEqual(incomingResize, baseResize) &&
      !resizeEditSettingsEqual(incomingResize, currentResize)
    ) {
      resizeConflict = {
        base: copyResizeEditSettings(baseResize),
        current: copyResizeEditSettings(currentResize),
        incoming: copyResizeEditSettings(incomingResize),
      };
    }
  }

  let levelsConflict: LevelsEditDifference | null = null;
  if (comparison.levelsDifference) {
    const {
      base: baseLevels,
      current: currentLevels,
      incoming: incomingLevels,
    } = comparison.levelsDifference;
    if (levelsEditSettingsEqual(currentLevels, baseLevels)) {
      assignLevelsEditSettings(mergedEdits, incomingLevels);
    } else if (
      !levelsEditSettingsEqual(incomingLevels, baseLevels) &&
      !levelsEditSettingsEqual(incomingLevels, currentLevels)
    ) {
      levelsConflict = {
        base: copyLevelsEditSettings(baseLevels),
        current: copyLevelsEditSettings(currentLevels),
        incoming: copyLevelsEditSettings(incomingLevels),
      };
    }
  }

  let channelGainsConflict: ChannelGainsEditDifference | null = null;
  if (comparison.channelGainsDifference) {
    const {
      base: baseChannelGains,
      current: currentChannelGains,
      incoming: incomingChannelGains,
    } = comparison.channelGainsDifference;
    if (channelGainsEditSettingsEqual(currentChannelGains, baseChannelGains)) {
      assignChannelGainsEditSettings(mergedEdits, incomingChannelGains);
    } else if (
      !channelGainsEditSettingsEqual(incomingChannelGains, baseChannelGains) &&
      !channelGainsEditSettingsEqual(incomingChannelGains, currentChannelGains)
    ) {
      channelGainsConflict = {
        base: copyChannelGainsEditSettings(baseChannelGains),
        current: copyChannelGainsEditSettings(currentChannelGains),
        incoming: copyChannelGainsEditSettings(incomingChannelGains),
      };
    }
  }

  return {
    ...comparison,
    mergedEdits,
    conflicts,
    cropConflict,
    resizeConflict,
    levelsConflict,
    channelGainsConflict,
  };
};

export const createPendingImageMerge = (
  preview: ImageMergePreview,
  resolutions: PendingImageMerge['resolutions'] = {},
  cropResolution: CropImageMergeResolution | null = null,
  resizeResolution: ResizeImageMergeResolution | null = null,
  levelsResolution: LevelsImageMergeResolution | null = null,
  channelGainsResolution: ChannelGainsImageMergeResolution | null = null,
): PendingImageMerge => {
  const conflicts = new Map(preview.conflicts.map((conflict) => [conflict.key, conflict]));
  const copiedResolutions: PendingImageMerge['resolutions'] = {};

  for (const [rawKey, resolution] of Object.entries(resolutions)) {
    if (!isScalarEditSettingKey(rawKey) || !resolution) {
      throw new Error(`The pending merge resolution for ${rawKey} is malformed.`);
    }
    const conflict = conflicts.get(rawKey);
    if (!conflict) {
      throw new Error(`The pending merge resolution for ${rawKey} is not an actual conflict.`);
    }
    if (
      (resolution.choice !== 'current' &&
        resolution.choice !== 'incoming' &&
        resolution.choice !== 'custom') ||
      !isEditSettingValue(rawKey, resolution.value)
    ) {
      throw new Error(`The pending merge resolution for ${rawKey} is malformed or out of range.`);
    }
    if (resolution.choice === 'current' && resolution.value !== conflict.current) {
      throw new Error(`The current resolution value for ${rawKey} does not match the preview.`);
    }
    if (resolution.choice === 'incoming' && resolution.value !== conflict.incoming) {
      throw new Error(`The incoming resolution value for ${rawKey} does not match the preview.`);
    }
    copiedResolutions[rawKey] = { ...resolution };
  }

  let copiedCropResolution: CropImageMergeResolution | null = null;
  if (cropResolution) {
    if (!preview.cropConflict) {
      throw new Error('The pending crop resolution is not an actual conflict.');
    }
    if (
      (cropResolution.choice !== 'current' &&
        cropResolution.choice !== 'incoming' &&
        cropResolution.choice !== 'custom') ||
      !isCropEditSettings(cropResolution.value)
    ) {
      throw new Error('The pending crop resolution is malformed or out of range.');
    }
    if (
      cropResolution.choice === 'current' &&
      !cropEditSettingsEqual(cropResolution.value, preview.cropConflict.current)
    ) {
      throw new Error('The current crop resolution does not match the preview.');
    }
    if (
      cropResolution.choice === 'incoming' &&
      !cropEditSettingsEqual(cropResolution.value, preview.cropConflict.incoming)
    ) {
      throw new Error('The incoming crop resolution does not match the preview.');
    }
    copiedCropResolution = {
      choice: cropResolution.choice,
      value: copyCropEditSettings(cropResolution.value),
    };
  }

  let copiedResizeResolution: ResizeImageMergeResolution | null = null;
  if (resizeResolution) {
    if (!preview.resizeConflict) {
      throw new Error('The pending resize resolution is not an actual conflict.');
    }
    if (
      resizeResolution.choice !== 'current' &&
      resizeResolution.choice !== 'incoming' &&
      resizeResolution.choice !== 'custom'
    ) {
      throw new Error('The pending resize resolution is malformed or out of range.');
    }
    const resizeValue = validateResizeEditSettings(
      resizeResolution.value,
      'The pending resize resolution',
    );
    if (
      resizeResolution.choice === 'current' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.current)
    ) {
      throw new Error('The current resize resolution does not match the preview.');
    }
    if (
      resizeResolution.choice === 'incoming' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.incoming)
    ) {
      throw new Error('The incoming resize resolution does not match the preview.');
    }
    copiedResizeResolution = {
      choice: resizeResolution.choice,
      value: resizeValue,
    };
  }

  let copiedLevelsResolution: LevelsImageMergeResolution | null = null;
  if (levelsResolution) {
    if (!preview.levelsConflict) {
      throw new Error('The pending levels resolution is not an actual conflict.');
    }
    if (
      !isImageMergeResolutionChoice(levelsResolution.choice) ||
      !isLevelsEditSettings(levelsResolution.value)
    ) {
      throw new Error('The pending levels resolution is malformed or out of range.');
    }
    if (
      levelsResolution.choice === 'current' &&
      !levelsEditSettingsEqual(levelsResolution.value, preview.levelsConflict.current)
    ) {
      throw new Error('The current levels resolution does not match the preview.');
    }
    if (
      levelsResolution.choice === 'incoming' &&
      !levelsEditSettingsEqual(levelsResolution.value, preview.levelsConflict.incoming)
    ) {
      throw new Error('The incoming levels resolution does not match the preview.');
    }
    copiedLevelsResolution = {
      choice: levelsResolution.choice,
      value: copyLevelsEditSettings(levelsResolution.value),
    };
  }

  let copiedChannelGainsResolution: ChannelGainsImageMergeResolution | null = null;
  if (channelGainsResolution) {
    if (!preview.channelGainsConflict) {
      throw new Error('The pending channel-gains resolution is not an actual conflict.');
    }
    if (
      !isImageMergeResolutionChoice(channelGainsResolution.choice) ||
      !isChannelGainsEditSettings(channelGainsResolution.value)
    ) {
      throw new Error('The pending channel-gains resolution is malformed or out of range.');
    }
    if (
      channelGainsResolution.choice === 'current' &&
      !channelGainsEditSettingsEqual(
        channelGainsResolution.value,
        preview.channelGainsConflict.current,
      )
    ) {
      throw new Error('The current channel-gains resolution does not match the preview.');
    }
    if (
      channelGainsResolution.choice === 'incoming' &&
      !channelGainsEditSettingsEqual(
        channelGainsResolution.value,
        preview.channelGainsConflict.incoming,
      )
    ) {
      throw new Error('The incoming channel-gains resolution does not match the preview.');
    }
    copiedChannelGainsResolution = {
      choice: channelGainsResolution.choice,
      value: copyChannelGainsEditSettings(channelGainsResolution.value),
    };
  }

  return {
    currentBranch: preview.currentBranch,
    incomingBranch: preview.incomingBranch,
    expectedCurrentRevisionId: preview.currentRevisionId,
    expectedIncomingRevisionId: preview.incomingRevisionId,
    expectedBaseRevisionId: preview.baseRevisionId,
    resolutions: copiedResolutions,
    cropResolution: copiedCropResolution,
    resizeResolution: copiedResizeResolution,
    levelsResolution: copiedLevelsResolution,
    channelGainsResolution: copiedChannelGainsResolution,
  };
};

export const restorePendingImageMerge = (
  state: ImageRepositoryState,
  value: unknown,
): RestoredPendingImageMerge => {
  if (!isRecord(value)) throw new Error('The pending merge is malformed.');
  const {
    currentBranch,
    incomingBranch,
    expectedCurrentRevisionId,
    expectedIncomingRevisionId,
    expectedBaseRevisionId,
    resolutions: rawResolutions,
    cropResolution: rawCropResolution,
    resizeResolution: rawResizeResolution,
    levelsResolution: rawLevelsResolution,
    channelGainsResolution: rawChannelGainsResolution,
  } = value;

  if (
    typeof currentBranch !== 'string' ||
    typeof incomingBranch !== 'string' ||
    typeof expectedCurrentRevisionId !== 'string' ||
    typeof expectedIncomingRevisionId !== 'string' ||
    typeof expectedBaseRevisionId !== 'string' ||
    !isRecord(rawResolutions) ||
    (rawCropResolution !== null && !isRecord(rawCropResolution)) ||
    (rawResizeResolution !== null && !isRecord(rawResizeResolution)) ||
    (rawLevelsResolution !== null && !isRecord(rawLevelsResolution)) ||
    (rawChannelGainsResolution !== null && !isRecord(rawChannelGainsResolution))
  ) {
    throw new Error('The pending merge is malformed.');
  }
  if (currentBranch !== state.currentBranch) {
    throw new Error('The pending merge current branch does not match the open project.');
  }
  if (incomingBranch === currentBranch) {
    throw new Error('A pending merge cannot merge a branch into itself.');
  }

  const current = requireBranchHead(state, currentBranch);
  const incoming = requireBranchHead(state, incomingBranch);
  if (current.id !== expectedCurrentRevisionId) {
    throw new Error('The current branch head changed after the merge preview was created.');
  }
  if (incoming.id !== expectedIncomingRevisionId) {
    throw new Error('The incoming branch head changed after the merge preview was created.');
  }

  const preview = previewImageBranchMerge(state, incomingBranch);
  if (preview.baseRevisionId !== expectedBaseRevisionId) {
    throw new Error('The common ancestor changed after the merge preview was created.');
  }

  const conflicts = new Map(preview.conflicts.map((conflict) => [conflict.key, conflict]));
  const resolutions: PendingImageMerge['resolutions'] = {};
  const workingEdits = copyEdits(preview.mergedEdits);

  for (const [rawKey, rawResolution] of Object.entries(rawResolutions)) {
    if (!isScalarEditSettingKey(rawKey)) {
      throw new Error(`The pending merge contains an unknown resolution key: ${rawKey}.`);
    }
    const conflict = conflicts.get(rawKey);
    if (!conflict) {
      throw new Error(`The pending merge resolution for ${rawKey} is not an actual conflict.`);
    }
    if (
      !isRecord(rawResolution) ||
      (rawResolution.choice !== 'current' &&
        rawResolution.choice !== 'incoming' &&
        rawResolution.choice !== 'custom') ||
      !isEditSettingValue(rawKey, rawResolution.value)
    ) {
      throw new Error(`The pending merge resolution for ${rawKey} is malformed or out of range.`);
    }
    if (rawResolution.choice === 'current' && rawResolution.value !== conflict.current) {
      throw new Error(`The current resolution value for ${rawKey} does not match the preview.`);
    }
    if (rawResolution.choice === 'incoming' && rawResolution.value !== conflict.incoming) {
      throw new Error(`The incoming resolution value for ${rawKey} does not match the preview.`);
    }

    const resolution: ImageMergeResolution = {
      choice: rawResolution.choice,
      value: rawResolution.value,
    };
    resolutions[rawKey] = resolution;
    assignEditValue(workingEdits, rawKey, resolution.value);
  }

  let cropResolution: CropImageMergeResolution | null = null;
  if (rawCropResolution !== null) {
    if (!preview.cropConflict) {
      throw new Error('The pending crop resolution is not an actual conflict.');
    }
    if (
      !isRecord(rawCropResolution) ||
      (rawCropResolution.choice !== 'current' &&
        rawCropResolution.choice !== 'incoming' &&
        rawCropResolution.choice !== 'custom') ||
      !isCropEditSettings(rawCropResolution.value)
    ) {
      throw new Error('The pending crop resolution is malformed or out of range.');
    }
    if (
      rawCropResolution.choice === 'current' &&
      !cropEditSettingsEqual(rawCropResolution.value, preview.cropConflict.current)
    ) {
      throw new Error('The current crop resolution does not match the preview.');
    }
    if (
      rawCropResolution.choice === 'incoming' &&
      !cropEditSettingsEqual(rawCropResolution.value, preview.cropConflict.incoming)
    ) {
      throw new Error('The incoming crop resolution does not match the preview.');
    }
    cropResolution = {
      choice: rawCropResolution.choice,
      value: copyCropEditSettings(rawCropResolution.value),
    };
    assignCropEditSettings(workingEdits, cropResolution.value);
  }

  let resizeResolution: ResizeImageMergeResolution | null = null;
  if (rawResizeResolution !== null) {
    if (!preview.resizeConflict) {
      throw new Error('The pending resize resolution is not an actual conflict.');
    }
    if (
      !isRecord(rawResizeResolution) ||
      (rawResizeResolution.choice !== 'current' &&
        rawResizeResolution.choice !== 'incoming' &&
        rawResizeResolution.choice !== 'custom')
    ) {
      throw new Error('The pending resize resolution is malformed or out of range.');
    }
    const resizeValue = validateResizeEditSettings(
      rawResizeResolution.value,
      'The pending resize resolution',
    );
    if (
      rawResizeResolution.choice === 'current' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.current)
    ) {
      throw new Error('The current resize resolution does not match the preview.');
    }
    if (
      rawResizeResolution.choice === 'incoming' &&
      !resizeEditSettingsEqual(resizeValue, preview.resizeConflict.incoming)
    ) {
      throw new Error('The incoming resize resolution does not match the preview.');
    }
    resizeResolution = {
      choice: rawResizeResolution.choice,
      value: resizeValue,
    };
    assignResizeEditSettings(workingEdits, resizeResolution.value);
  }

  let levelsResolution: LevelsImageMergeResolution | null = null;
  if (rawLevelsResolution !== null) {
    if (!preview.levelsConflict) {
      throw new Error('The pending levels resolution is not an actual conflict.');
    }
    if (
      !isRecord(rawLevelsResolution) ||
      !isImageMergeResolutionChoice(rawLevelsResolution.choice) ||
      !isLevelsEditSettings(rawLevelsResolution.value)
    ) {
      throw new Error('The pending levels resolution is malformed or out of range.');
    }
    if (
      rawLevelsResolution.choice === 'current' &&
      !levelsEditSettingsEqual(rawLevelsResolution.value, preview.levelsConflict.current)
    ) {
      throw new Error('The current levels resolution does not match the preview.');
    }
    if (
      rawLevelsResolution.choice === 'incoming' &&
      !levelsEditSettingsEqual(rawLevelsResolution.value, preview.levelsConflict.incoming)
    ) {
      throw new Error('The incoming levels resolution does not match the preview.');
    }
    levelsResolution = {
      choice: rawLevelsResolution.choice,
      value: copyLevelsEditSettings(rawLevelsResolution.value),
    };
    assignLevelsEditSettings(workingEdits, levelsResolution.value);
  }

  let channelGainsResolution: ChannelGainsImageMergeResolution | null = null;
  if (rawChannelGainsResolution !== null) {
    if (!preview.channelGainsConflict) {
      throw new Error('The pending channel-gains resolution is not an actual conflict.');
    }
    if (
      !isRecord(rawChannelGainsResolution) ||
      !isImageMergeResolutionChoice(rawChannelGainsResolution.choice) ||
      !isChannelGainsEditSettings(rawChannelGainsResolution.value)
    ) {
      throw new Error('The pending channel-gains resolution is malformed or out of range.');
    }
    if (
      rawChannelGainsResolution.choice === 'current' &&
      !channelGainsEditSettingsEqual(
        rawChannelGainsResolution.value,
        preview.channelGainsConflict.current,
      )
    ) {
      throw new Error('The current channel-gains resolution does not match the preview.');
    }
    if (
      rawChannelGainsResolution.choice === 'incoming' &&
      !channelGainsEditSettingsEqual(
        rawChannelGainsResolution.value,
        preview.channelGainsConflict.incoming,
      )
    ) {
      throw new Error('The incoming channel-gains resolution does not match the preview.');
    }
    channelGainsResolution = {
      choice: rawChannelGainsResolution.choice,
      value: copyChannelGainsEditSettings(rawChannelGainsResolution.value),
    };
    assignChannelGainsEditSettings(workingEdits, channelGainsResolution.value);
  }

  const pendingMerge: PendingImageMerge = {
    currentBranch,
    incomingBranch,
    expectedCurrentRevisionId,
    expectedIncomingRevisionId,
    expectedBaseRevisionId,
    resolutions,
    cropResolution,
    resizeResolution,
    levelsResolution,
    channelGainsResolution,
  };
  return {
    pendingMerge,
    preview,
    workingEdits,
    unresolvedConflicts: preview.conflicts.filter((conflict) => !resolutions[conflict.key]),
    unresolvedCropConflict: preview.cropConflict && !cropResolution ? preview.cropConflict : null,
    unresolvedResizeConflict:
      preview.resizeConflict && !resizeResolution ? preview.resizeConflict : null,
    unresolvedLevelsConflict:
      preview.levelsConflict && !levelsResolution ? preview.levelsConflict : null,
    unresolvedChannelGainsConflict:
      preview.channelGainsConflict && !channelGainsResolution ? preview.channelGainsConflict : null,
  };
};

export const commitImageMerge = (
  state: ImageRepositoryState,
  incomingBranch: string,
  edits: EditSettings,
  rawMessage: string,
  pendingMerge: PendingImageMerge,
  now: number = Date.now(),
): ImageRepositoryState => {
  if (incomingBranch === state.currentBranch) {
    throw new Error('A branch cannot be merged into itself.');
  }
  if (!isEditSettings(edits)) throw new Error('Edit settings are outside the supported ranges.');

  const restored = restorePendingImageMerge(state, pendingMerge);
  if (restored.pendingMerge.incomingBranch !== incomingBranch) {
    throw new Error('The pending merge incoming branch does not match the requested merge.');
  }
  if (
    restored.unresolvedConflicts.length > 0 ||
    restored.unresolvedCropConflict ||
    restored.unresolvedResizeConflict ||
    restored.unresolvedLevelsConflict ||
    restored.unresolvedChannelGainsConflict
  ) {
    throw new Error('Every merge conflict must be explicitly resolved before committing.');
  }
  if (!editsEqual(restored.workingEdits, edits)) {
    throw new Error('The merge edit values do not match the validated conflict decisions.');
  }

  const current = getCurrentRevision(state);
  const incoming = requireBranchHead(state, incomingBranch);
  const message = rawMessage.trim() || `Merge ${incomingBranch} into ${state.currentBranch}`;
  const createdAt = new Date(now).toISOString();
  const id = computeLegacyRevisionId({
    parentId: current.id as LegacyRevisionId,
    mergeParentId: incoming.id as LegacyRevisionId,
    branch: state.currentBranch,
    message,
    edits,
    createdAt,
    identitySalt: '',
  });
  const revision: ImageRevision = {
    id,
    parentId: current.id,
    mergeParentId: incoming.id,
    branch: state.currentBranch,
    message,
    createdAt,
    edits: copyEdits(edits),
  };

  return {
    ...state,
    branches: { ...state.branches, [state.currentBranch]: id },
    revisions: { ...state.revisions, [id]: revision },
  };
};

export const isImageRepositoryState = (value: unknown): value is ImageRepositoryState => {
  if (!isRecord(value) || typeof value.currentBranch !== 'string') return false;
  if (!isRecord(value.branches) || !isRecord(value.revisions)) return false;

  const branches = value.branches;
  const revisions = value.revisions;
  if (typeof branches[value.currentBranch] !== 'string') return false;

  for (const [id, rawRevision] of Object.entries(revisions)) {
    if (!isRecord(rawRevision)) return false;
    if (
      rawRevision.id !== id ||
      typeof rawRevision.branch !== 'string' ||
      typeof rawRevision.message !== 'string' ||
      typeof rawRevision.createdAt !== 'string' ||
      Number.isNaN(Date.parse(rawRevision.createdAt)) ||
      !isEditSettings(rawRevision.edits)
    ) {
      return false;
    }
    if (rawRevision.parentId !== null && typeof rawRevision.parentId !== 'string') return false;
    if (rawRevision.mergeParentId !== undefined && typeof rawRevision.mergeParentId !== 'string') {
      return false;
    }
  }

  for (const [branch, head] of Object.entries(branches)) {
    if (!branch || typeof head !== 'string' || !revisions[head]) return false;
  }

  for (const rawRevision of Object.values(revisions)) {
    if (!isRecord(rawRevision)) return false;
    for (const parentId of [rawRevision.parentId, rawRevision.mergeParentId]) {
      if (typeof parentId === 'string' && !revisions[parentId]) return false;
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    const rawRevision: unknown = revisions[id];
    if (!isRecord(rawRevision)) return false;

    visiting.add(id);
    for (const parentId of [rawRevision.parentId, rawRevision.mergeParentId]) {
      if (typeof parentId === 'string' && !visit(parentId)) return false;
    }
    visiting.delete(id);
    visited.add(id);
    return true;
  };

  for (const rawHead of Object.values(branches)) {
    if (typeof rawHead !== 'string' || !visit(rawHead)) return false;
  }

  return visited.size === Object.keys(revisions).length;
};

export const editsEqual = (left: EditSettings, right: EditSettings): boolean =>
  EDIT_SETTING_KEYS.every((key) => left[key] === right[key]);
