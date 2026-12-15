import { extname, isAbsolute } from 'node:path';
import { InputError, isObject, vramBudgets } from './config.js';
import { samplers, upscalerModels, type Config, type LoraSelection, type MaskOptions, type MediaKind, type RefModSelection, type RenderReference, type RenderRequest, type StoryboardShot, type UpscalerOptions } from './types.js';

const mediaExtensions: Record<string, MediaKind> = {
  '.jpg': 'image', '.jpeg': 'image', '.png': 'image', '.webp': 'image', '.bmp': 'image',
  '.mp4': 'video', '.mov': 'video', '.webm': 'video', '.mkv': 'video', '.avi': 'video', '.m4v': 'video',
  '.wav': 'audio', '.mp3': 'audio', '.flac': 'audio', '.m4a': 'audio', '.aac': 'audio',
  '.ogg': 'audio', '.opus': 'audio', '.aiff': 'audio',
};

export function mediaKind(path: string): MediaKind | undefined {
  return mediaExtensions[extname(path).toLowerCase()];
}

function choice<const T extends string>(value: unknown, label: string, choices: readonly T[]): T {
  const result = choices.find(entry => entry === value);
  if (result === undefined) throw new InputError(`Invalid ${label}`);
  return result;
}

function number(value: unknown, label: string, min: number, max = Infinity, integer = true): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
      (integer && !Number.isSafeInteger(value))) {
    throw new InputError(`Invalid ${label}`);
  }
  return value;
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.includes('\0')) throw new InputError(`Invalid ${label}`);
  return value;
}

function absolute(value: unknown, label: string): string {
  const path = string(value, label);
  if (!isAbsolute(path)) throw new InputError(`${label} must be an absolute path`);
  return path;
}

function list<T>(value: unknown, label: string, parse: (value: unknown) => T): T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new InputError(`${label} must be an array`);
  return value.map(parse);
}

function parseLora(value: unknown): LoraSelection {
  if (!isObject(value)) throw new InputError('Invalid LoRA selection');
  return {
    absPath: absolute(value.absPath, 'LoRA path'),
    strength: value.strength === undefined ? undefined : number(value.strength, 'LoRA strength', -Infinity, Infinity, false),
    mode: value.mode === undefined ? undefined : choice(value.mode, 'LoRA mode', ['fold', 'branch', 'ref']),
  };
}

export function parseReference(value: unknown): RenderReference {
  if (!isObject(value)) throw new InputError('Invalid reference');
  const absPath = absolute(value.absPath, 'Reference path');
  const kind = mediaKind(absPath);
  if (!kind || (value.kind !== undefined && value.kind !== kind)) throw new InputError('Invalid reference media type');
  const size = value.size === undefined ? undefined : string(value.size, 'Reference size');
  if (size !== undefined && (kind === 'audio' || !/^(?:[1-9]\d*x[1-9]\d*|\d+(?:\.\d+)?mp)$/i.test(size) ||
      (size.toLowerCase().endsWith('mp') && !(parseFloat(size) > 0)))) {
    throw new InputError('Invalid reference size');
  }
  return { absPath, kind, size };
}

function visualPath(value: unknown, label: string, imageOnly = false): string {
  const path = absolute(value, label);
  const kind = mediaKind(path);
  if (kind !== 'image' && (imageOnly || kind !== 'video')) throw new InputError(`${label} must be ${imageOnly ? 'an image' : 'an image or video'}`);
  return path;
}

function parseMask(value: unknown, imageOnly: boolean): MaskOptions {
  if (!isObject(value)) throw new InputError('Invalid mask');
  const mask: MaskOptions = { absPath: visualPath(value.absPath, 'mask path', imageOnly) };
  if (value.invert !== undefined) {
    if (typeof value.invert !== 'boolean') throw new InputError('Invalid mask invert');
    mask.invert = value.invert;
  }
  if (value.grow !== undefined) mask.grow = number(value.grow, 'mask grow', 0, 512);
  if (value.feather !== undefined) mask.feather = number(value.feather, 'mask feather', 0, 512);
  return mask;
}

function parseShot(value: unknown): StoryboardShot {
  if (!isObject(value)) throw new InputError('Invalid storyboard shot');
  const prompt = string(value.prompt, 'shot prompt');
  if (!prompt.trim()) throw new InputError('Shot prompt is required');
  const shot: StoryboardShot = { prompt };
  if (value.promptNeg !== undefined) shot.promptNeg = string(value.promptNeg, 'shot negative prompt');
  if (value.frames !== undefined) {
    shot.frames = number(value.frames, 'shot frames', 5);
    if ((shot.frames - 5) % 17) throw new InputError('Shot frames must follow 17k + 5');
  }
  if (value.seed !== undefined) shot.seed = number(value.seed, 'shot seed', -1);
  if (value.cfg !== undefined) shot.cfg = number(value.cfg, 'shot cfg', 0, Infinity, false);
  if (value.chain !== undefined) {
    if (typeof value.chain !== 'boolean') throw new InputError('Invalid shot chain');
    shot.chain = value.chain;
  }
  return shot;
}

function parseRefmod(value: unknown): RefModSelection {
  if (!isObject(value)) throw new InputError('Invalid RefMod');
  const absPath = absolute(value.absPath, 'RefMod path');
  if (extname(absPath).toLowerCase() !== '.safetensors') throw new InputError('RefMod must be a .safetensors file');
  return { absPath,
    strength: value.strength === undefined ? undefined : number(value.strength, 'RefMod strength', 0, 1, false),
    copies: value.copies === undefined ? undefined : number(value.copies, 'RefMod copies', 1, 10),
  };
}

export function parseUpscaler(value: unknown): UpscalerOptions {
  if (!isObject(value)) throw new InputError('Invalid upscaler options');
  const rawModel = string(value.model, 'upscaler model').trim();
  if (!rawModel) throw new InputError('Upscaler model is required');
  const preset = upscalerModels.find(entry => entry === rawModel);
  if (!preset) {
    const absPath = absolute(rawModel, 'upscaler model');
    if (extname(absPath).toLowerCase() !== '.safetensors') {
      throw new InputError('Custom upscaler checkpoint must be a .safetensors file');
    }
  }
  const upscaler: UpscalerOptions = { model: preset ?? rawModel };
  if (value.scale !== undefined) upscaler.scale = number(value.scale, 'upscaler scale', 1, 8);
  if (value.vae !== undefined) {
    const vaePath = absolute(value.vae, 'upscaler vae');
    if (extname(vaePath).toLowerCase() !== '.safetensors') {
      throw new InputError('Custom upscaler VAE must be a .safetensors file');
    }
    upscaler.vae = vaePath;
  }
  if (value.quant !== undefined) upscaler.quant = choice(value.quant, 'upscaler quant', ['auto', 'int8', 'bf16']);
  if (value.detail !== undefined) upscaler.detail = number(value.detail, 'upscaler detail', 0, 1, false);
  if (value.interval !== undefined) upscaler.interval = number(value.interval, 'upscaler interval', 1);
  if (value.colorFix !== undefined) upscaler.colorFix = choice(value.colorFix, 'upscaler colorFix', ['lab', 'wavelet', 'adain', 'off']);
  return upscaler;
}

export function buildUpscalerArg(upscaler: UpscalerOptions): string {
  const parts = [upscaler.model];
  if (upscaler.scale !== undefined) parts.push(`x${upscaler.scale}`);
  if (upscaler.vae) parts.push(`vae=${upscaler.vae}`);
  if (upscaler.quant && upscaler.quant !== 'auto') parts.push(`quant=${upscaler.quant}`);
  if (upscaler.detail !== undefined) parts.push(`detail=${upscaler.detail}`);
  if (upscaler.interval !== undefined) parts.push(`interval=${upscaler.interval}`);
  if (upscaler.colorFix !== undefined) parts.push(`color-fix=${upscaler.colorFix}`);
  return parts.join(':');
}

export function validateRenderRequest(value: unknown): RenderRequest {
  if (!isObject(value)) throw new InputError('Render request must be an object');
  const mode = choice(value.mode, 'mode', ['T2VA', 'FL2VA', 'Ref2VA', 'H3-Image', 'Upscale']);
  const prompt = value.prompt === undefined && mode === 'Upscale' ? '' : string(value.prompt, 'prompt');
  const shots = list(value.shots, 'shots', parseShot);
  if (shots && shots.length > 32) throw new InputError('A storyboard supports at most 32 shots');
  if ((mode === 'H3-Image' || mode === 'Upscale') && shots !== undefined) throw new InputError(`${mode} does not support shots`);
  if (mode !== 'Upscale' && !prompt.trim() && !shots?.length) throw new InputError('Prompt is required');

  if (mode === 'Upscale') {
    const upscaleInput = visualPath(value.upscaleInput, 'upscaleInput', false);
    const upscaler = parseUpscaler(value.upscaler);
    const width = value.width === undefined ? 32 : number(value.width, 'width', 1);
    const height = value.height === undefined ? 32 : number(value.height, 'height', 1);
    const frames = value.frames === undefined ? (mediaKind(upscaleInput) === 'image' ? 1 : 5) : number(value.frames, 'frames', 1);
    const request: RenderRequest = { mode, prompt, width, height, frames, upscaleInput, upscaler };
    if (value.crf !== undefined) request.crf = number(value.crf, 'crf', 0, 51);
    if (value.pixFmt !== undefined) request.pixFmt = choice(value.pixFmt, 'pixFmt', ['yuv420p', 'yuv444p']);
    if (value.vramBudget !== undefined) request.vramBudget = choice(value.vramBudget, 'vramBudget', vramBudgets);
    return request;
  }

  const width = number(value.width, 'width', 32);
  const height = number(value.height, 'height', 32);
  if (width % 32 || height % 32) throw new InputError('Width and height must be multiples of 32');
  const frames = number(value.frames, 'frames', 1);
  if (mode === 'H3-Image' ? frames !== 1 : frames < 5 || (frames - 5) % 17 !== 0) {
    throw new InputError(mode === 'H3-Image' ? 'H3-Image requires one frame' : 'Video frames must follow 17k + 5');
  }

  const request: RenderRequest = { mode, prompt, width, height, frames, shots };
  for (const key of ['checkpoint', 'textEncoder', 'videoVae', 'audioVae', 'firstFrame', 'lastFrame'] as const) {
    if (value[key] !== undefined) request[key] = absolute(value[key], key);
  }
  for (const key of ['firstFrame', 'lastFrame'] as const) {
    if (request[key] && mediaKind(request[key]) !== 'image') throw new InputError(`${key} must be an image`);
  }

  request.loras = list(value.loras, 'loras', parseLora);
  request.refs = list(value.refs, 'refs', parseReference);
  request.refmods = list(value.refmods, 'refmods', parseRefmod);
  if (value.canvas !== undefined) request.canvas = visualPath(value.canvas, 'canvas', mode === 'H3-Image');
  if (value.mask !== undefined) {
    request.mask = parseMask(value.mask, mode === 'H3-Image');
    if (!request.canvas) throw new InputError('Mask requires canvas');
  }
  if (value.facefix !== undefined) {
    if (typeof value.facefix !== 'boolean') throw new InputError('Invalid facefix');
    request.facefix = value.facefix;
    if (request.facefix && (!request.canvas || !request.mask)) throw new InputError('FaceFix requires canvas and mask');
  }
  if (value.denoise !== undefined) request.denoise = number(value.denoise, 'denoise', 0, 1, false);
  if (value.diffDiffusion !== undefined) request.diffDiffusion = choice(value.diffDiffusion, 'diffDiffusion', ['auto', 'on', 'off']);
  const visualRefs = request.refs?.some(ref => ref.kind !== 'audio') ?? false;
  if (mode === 'FL2VA') {
    if (!request.firstFrame) throw new InputError('FL2VA requires firstFrame');
    if (visualRefs) throw new InputError('FL2VA cannot use visual references');
  } else if (request.firstFrame || request.lastFrame) {
    throw new InputError('First and last frames are only supported in FL2VA');
  }
  if (mode === 'T2VA' && visualRefs) throw new InputError('T2VA cannot use visual references');
  if (mode === 'Ref2VA' && !visualRefs && !request.refmods?.length && !request.canvas) throw new InputError('Ref2VA requires a visual reference, RefMod, or canvas');

  if (value.negativePrompt !== undefined) request.negativePrompt = string(value.negativePrompt, 'negativePrompt');
  if (value.imageVae !== undefined) {
    request.imageVae = value.imageVae === 'auto' || value.imageVae === 'off' ? value.imageVae : absolute(value.imageVae, 'imageVae');
  }
  if (value.audio !== undefined) {
    request.audio = value.audio === 'forced' || value.audio === 'generate' || value.audio === 'none'
      ? value.audio : absolute(value.audio, 'audio');
  }
  if (value.seed !== undefined) request.seed = number(value.seed, 'seed', -1);
  if (value.steps !== undefined) request.steps = number(value.steps, 'steps', 1);
  if (value.knots !== undefined) {
    const knots = parseKnots(value.knots);
    if (knots) request.knots = knots;
  }
  if (value.cfg !== undefined) request.cfg = number(value.cfg, 'cfg', 0, Infinity, false);
  if (value.crf !== undefined) request.crf = number(value.crf, 'crf', 0, 51);
  if (value.windowFrames !== undefined) request.windowFrames = number(value.windowFrames, 'windowFrames', 0);
  if (value.windowOverlap !== undefined) request.windowOverlap = number(value.windowOverlap, 'windowOverlap', 0);
  if (value.pixFmt !== undefined) request.pixFmt = choice(value.pixFmt, 'pixFmt', ['yuv420p', 'yuv444p']);
  if (value.sampler !== undefined) request.sampler = choice(value.sampler, 'sampler', samplers);
  if (value.vaeVideoDecQuant !== undefined) request.vaeVideoDecQuant = validateVaeVideoDecQuant(value.vaeVideoDecQuant);
  if (value.spark !== undefined && value.spark !== 'auto') request.spark = choice(value.spark, 'spark', ['on', 'off']);
  if (value.stepCache !== undefined) request.stepCache = choice(value.stepCache, 'stepCache', ['off', 'reuse', 'tea', 'taylor']);
  if (value.vramBudget !== undefined) request.vramBudget = choice(value.vramBudget, 'vramBudget', vramBudgets);
  if (value.quant !== undefined) {
    request.quant = normalizeQuant(value.quant);
  }
  if (value.upscaler !== undefined) request.upscaler = parseUpscaler(value.upscaler);
  if (value.swigluQuant !== undefined) request.swigluQuant = choice(value.swigluQuant, 'swigluQuant', ['on', 'off']);
  return request;
}

export interface RenderFiles {
  outputPath: string;
  promptFile?: string;
  negativePromptFile?: string;
  shotsFile?: string;
}

export function parseKnots(value: unknown): string | undefined {
  const raw = string(value, 'knots').trim();
  if (!raw) return undefined;
  const parts = raw.split(/[,\s]+/).filter(Boolean);
  if (parts.length < 2) throw new InputError('Knots must contain at least 2 numbers');
  const numbers = parts.map(part => {
    const parsed = Number(part);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
      throw new InputError('Knots must be numbers between 0 and 1');
    }
    return parsed;
  });
  for (let i = 1; i < numbers.length; i++) {
    const prev = numbers[i - 1]!;
    const curr = numbers[i]!;
    if (curr >= prev) {
      throw new InputError('Knots must be strictly decreasing and end with 0');
    }
  }
  if (numbers[numbers.length - 1] !== 0) {
    throw new InputError('Knots must be strictly decreasing and end with 0');
  }
  return parts.join(',');
}

export function validateVaeVideoDecQuant(value: unknown) {
  return choice(value, 'vaeVideoDecQuant for sm_120', ['auto', 'int8', 'int8:bf16']);
}

export function normalizeQuant(value: unknown) {
  const quant = string(value, 'quant');
  return choice(quant.replace(/^dit=/, ''), 'quant for sm_120',
    quant === 'auto' ? ['auto'] : ['nvfp4', 'nvfp4a8', 'w4a8', 'int8', 'bf16']);
}

export function buildLoraArgs(loras: RenderRequest['loras']): string[] {
  if (!loras?.length) return ['--lora', 'none'];
  return loras.flatMap(lora => {
    const strength = lora.strength ?? (lora.mode ? 1 : undefined);
    const suffix = lora.mode ? `:${lora.mode}` : '';
    return ['--lora', strength === undefined ? lora.absPath : `${lora.absPath}:${strength}${suffix}`];
  });
}

export function buildRenderArgs(value: unknown, config: Config, files: RenderFiles): string[] {
  const request = validateRenderRequest(value);
  if (request.mode === 'Upscale') {
    const args = [
      'render', '--models', config.modelsDir, '--preview', 'on',
      '-i', request.upscaleInput!, '--upscaler', buildUpscalerArg(request.upscaler!),
      '--vram-budget', request.vramBudget ?? config.defaultVramBudget,
      '-o', files.outputPath,
    ];
    if (mediaKind(request.upscaleInput!) !== 'image') {
      args.push('--crf', String(request.crf ?? 18));
      if (request.pixFmt) args.push('--pix-fmt', request.pixFmt);
    }
    return args;
  }
  const args = [
    'render', '--models', config.modelsDir, '--preview', 'on',
    '--size', `${request.width}x${request.height}`,
    '--frames', String(request.frames), '--seed', String(request.seed ?? -1),
    '--vram-budget', request.vramBudget ?? config.defaultVramBudget,
    '--crf', String(request.crf ?? 18), '-o', files.outputPath,
  ];
  if (!request.shots?.length) {
    if (!files.promptFile) throw new Error('Prompt file is required');
    args.push('--prompt', `@${files.promptFile}`);
  }
  if (request.negativePrompt) {
    if (!files.negativePromptFile) throw new Error('Negative prompt file is required');
    args.push('--prompt-neg', `@${files.negativePromptFile}`);
  }
  const options = {
    checkpoint: request.checkpoint, 'text-encoder': request.textEncoder,
    'video-vae': request.videoVae, 'audio-vae': request.audioVae, 'image-vae': request.imageVae,
    'first-frame': request.firstFrame, 'last-frame': request.lastFrame, audio: request.audio,
    'pix-fmt': request.pixFmt, sampler: request.sampler,
    steps: request.knots ? undefined : request.steps,
    knots: request.knots,
    cfg: request.cfg,
    spark: request.spark, 'step-cache': request.stepCache,
    'window-frames': request.windowFrames, 'window-overlap': request.windowOverlap,
  };
  for (const [flag, option] of Object.entries(options)) {
    if (option !== undefined) args.push(`--${flag}`, String(option));
  }
  if (request.quant && request.quant !== 'auto') args.push('--quant', `dit=${request.quant}`);
  if (request.vaeVideoDecQuant && request.vaeVideoDecQuant !== 'auto') args.push('--quant', `vae-video-dec=${request.vaeVideoDecQuant}`);
  if (request.canvas) args.push('--canvas', request.canvas);
  if (request.mask) args.push('--mask', `${request.mask.absPath}${request.mask.invert ? ':invert' : ''}${request.mask.grow !== undefined ? `:grow=${request.mask.grow}` : ''}${request.mask.feather !== undefined ? `:feather=${request.mask.feather}` : ''}`);
  if (request.denoise !== undefined) args.push('--denoise', String(request.denoise));
  if (request.diffDiffusion) args.push('--diff-diffusion', request.diffDiffusion);
  if (request.facefix) args.push('--facefix');
  if (request.shots?.length) {
    if (!files.shotsFile) throw new Error('Storyboard shots file is required');
    args.push('--shots', `@${files.shotsFile}`);
  }
  for (const refmod of request.refmods ?? []) {
    args.push('--refmod', refmod.strength === undefined && refmod.copies === undefined ? refmod.absPath
      : `${refmod.absPath}:${refmod.strength ?? 1}${refmod.copies === undefined ? '' : `:${refmod.copies}`}`);
  }
  if (request.upscaler) args.push('--upscaler', buildUpscalerArg(request.upscaler));
  if (request.swigluQuant) args.push('--swiglu-quant', request.swigluQuant);
  for (const ref of request.refs ?? []) args.push('--ref', ref.size ? `${ref.absPath}:${ref.size}` : ref.absPath);
  args.push(...buildLoraArgs(request.loras));
  return args;
}
