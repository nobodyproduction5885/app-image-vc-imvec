import {
  DEFAULT_EDITS,
  MAX_RENDER_OUTPUT_PIXELS,
  isEditSettings,
  renderedOutputDimensions,
  validateRenderOutputDimensions,
  type EditSettings,
} from '@imagevc/engine';

export const CLI_MAX_RENDER_OUTPUT_PIXELS = MAX_RENDER_OUTPUT_PIXELS;

export const planCliEditOutputDimensions = (
  sourceWidth: number,
  sourceHeight: number,
  edits: EditSettings,
): { width: number; height: number } => {
  if (edits.resizeEnabled === 1) {
    validateRenderOutputDimensions(edits.resizeWidth, edits.resizeHeight);
  }
  return renderedOutputDimensions(sourceWidth, sourceHeight, edits);
};

const parseAdjustment = (
  value: unknown,
  label: string,
  minimum: number,
  maximum: number,
): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${label} must be between ${minimum} and ${maximum}.`);
  }
  return parsed;
};

export const rotationQuarterTurnsForDegrees = (
  value: unknown,
): EditSettings['rotationQuarterTurns'] => {
  const rotation = Number(value);
  if (!Number.isSafeInteger(rotation) || ![0, 90, 180, 270].includes(rotation)) {
    throw new Error('rotate must be exactly 0, 90, 180, or 270.');
  }
  return (rotation / 90) as EditSettings['rotationQuarterTurns'];
};

export const parseCropOption = (
  value: unknown,
): Pick<EditSettings, 'cropEnabled' | 'cropX' | 'cropY' | 'cropWidth' | 'cropHeight'> => {
  if (value === undefined) {
    return { cropEnabled: 0, cropX: 0, cropY: 0, cropWidth: 0, cropHeight: 0 };
  }
  if (typeof value !== 'string') {
    throw new Error('crop must be exactly x,y,width,height.');
  }
  const fields = value.split(',');
  if (fields.length !== 4 || fields.some((field) => !/^(0|[1-9]\d*)$/.test(field))) {
    throw new Error('crop must be exactly four comma-separated non-negative integers.');
  }
  const [cropX, cropY, cropWidth, cropHeight] = fields.map(Number);
  if (
    ![cropX, cropY, cropWidth, cropHeight].every(Number.isSafeInteger) ||
    cropWidth! <= 0 ||
    cropHeight! <= 0
  ) {
    throw new Error('crop width and height must be positive safe integers.');
  }
  return {
    cropEnabled: 1,
    cropX: cropX!,
    cropY: cropY!,
    cropWidth: cropWidth!,
    cropHeight: cropHeight!,
  };
};

export const parseResizeOption = (
  value: unknown,
): Pick<EditSettings, 'resizeEnabled' | 'resizeWidth' | 'resizeHeight'> => {
  if (value === undefined) {
    return { resizeEnabled: 0, resizeWidth: 0, resizeHeight: 0 };
  }
  if (typeof value !== 'string') {
    throw new Error('resize must be exactly width,height.');
  }
  const fields = value.split(',');
  if (fields.length !== 2 || fields.some((field) => !/^[1-9]\d*$/.test(field))) {
    throw new Error('resize must be exactly two comma-separated positive integers.');
  }
  const [resizeWidth, resizeHeight] = fields.map(Number);
  const resize = {
    resizeEnabled: 1 as const,
    resizeWidth: resizeWidth!,
    resizeHeight: resizeHeight!,
  };
  if (
    !isEditSettings({
      ...parseCropOption(undefined),
      ...resize,
      levelsEnabled: DEFAULT_EDITS.levelsEnabled,
      inputBlack: DEFAULT_EDITS.inputBlack,
      inputWhite: DEFAULT_EDITS.inputWhite,
      outputBlack: DEFAULT_EDITS.outputBlack,
      outputWhite: DEFAULT_EDITS.outputWhite,
      channelGainsEnabled: DEFAULT_EDITS.channelGainsEnabled,
      redGain: DEFAULT_EDITS.redGain,
      greenGain: DEFAULT_EDITS.greenGain,
      blueGain: DEFAULT_EDITS.blueGain,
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
    })
  ) {
    throw new Error('resize dimensions exceed the supported output limits.');
  }
  return resize;
};

const parseExactUnsignedIntegerTuple = (
  value: unknown,
  label: string,
  memberCount: number,
): number[] => {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be exactly ${memberCount} comma-separated integers.`);
  }
  const fields = value.split(',');
  if (fields.length !== memberCount || fields.some((field) => !/^(0|[1-9]\d*)$/.test(field))) {
    throw new Error(
      `${label} must be exactly ${memberCount} comma-separated non-negative integers.`,
    );
  }
  const parsed = fields.map(Number);
  if (!parsed.every(Number.isSafeInteger)) {
    throw new Error(`${label} values must be safe integers.`);
  }
  return parsed;
};

export const parseLevelsOption = (
  value: unknown,
): Pick<
  EditSettings,
  'levelsEnabled' | 'inputBlack' | 'inputWhite' | 'outputBlack' | 'outputWhite'
> => {
  if (value === undefined) {
    return {
      levelsEnabled: 0,
      inputBlack: 0,
      inputWhite: 255,
      outputBlack: 0,
      outputWhite: 255,
    };
  }
  const [inputBlack, inputWhite, outputBlack, outputWhite] = parseExactUnsignedIntegerTuple(
    value,
    'levels',
    4,
  );
  if (
    inputBlack! >= inputWhite! ||
    inputWhite! > 255 ||
    outputBlack! > outputWhite! ||
    outputWhite! > 255
  ) {
    throw new Error(
      'levels must satisfy 0 <= inputBlack < inputWhite <= 255 and 0 <= outputBlack <= outputWhite <= 255.',
    );
  }
  return {
    levelsEnabled: 1,
    inputBlack: inputBlack!,
    inputWhite: inputWhite!,
    outputBlack: outputBlack!,
    outputWhite: outputWhite!,
  };
};

export const parseChannelGainsOption = (
  value: unknown,
): Pick<EditSettings, 'channelGainsEnabled' | 'redGain' | 'greenGain' | 'blueGain'> => {
  if (value === undefined) {
    return {
      channelGainsEnabled: 0,
      redGain: 100,
      greenGain: 100,
      blueGain: 100,
    };
  }
  const [redGain, greenGain, blueGain] = parseExactUnsignedIntegerTuple(value, 'channel-gains', 3);
  if ([redGain, greenGain, blueGain].some((gain) => gain! > 400)) {
    throw new Error('channel-gains values must be between 0 and 400.');
  }
  return {
    channelGainsEnabled: 1,
    redGain: redGain!,
    greenGain: greenGain!,
    blueGain: blueGain!,
  };
};

export const parseEditOptions = (opts: Record<string, unknown>): EditSettings => {
  const crop = parseCropOption(opts.crop);
  const resize = parseResizeOption(opts.resize);
  const levels = parseLevelsOption(opts.levels);
  const channelGains = parseChannelGainsOption(opts.channelGains);
  const edits: EditSettings = {
    ...crop,
    ...resize,
    ...levels,
    ...channelGains,
    rotationQuarterTurns: rotationQuarterTurnsForDegrees(opts.rotate),
    flipHorizontal: opts.flipHorizontal === true ? 1 : 0,
    flipVertical: opts.flipVertical === true ? 1 : 0,
    brightness: parseAdjustment(opts.brightness, 'brightness', 0, 200),
    contrast: parseAdjustment(opts.contrast, 'contrast', 0, 200),
    saturation: parseAdjustment(opts.saturation, 'saturation', 0, 200),
    grayscale: parseAdjustment(opts.grayscale, 'grayscale', 0, 100),
    sepia: parseAdjustment(opts.sepia, 'sepia', 0, 100),
    invert: parseAdjustment(opts.invert, 'invert', 0, 100),
    hue: parseAdjustment(opts.hue, 'hue', -180, 180),
  };
  if (!isEditSettings(edits)) {
    throw new Error('One or more edit settings are outside the supported ranges.');
  }
  return edits;
};
