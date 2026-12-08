import { extname, isAbsolute } from 'node:path';
import { InputError, isObject, vramBudgets } from './config.js';
import { samplers, type Config, type LoraSelection, type MediaKind, type RenderReference, type RenderRequest } from './types.js';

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

function parseReference(value: unknown): RenderReference {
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

export function validateRenderRequest(value: unknown): RenderRequest {
  if (!isObject(value)) throw new InputError('Render request must be an object');
  const mode = choice(value.mode, 'mode', ['T2VA', 'FL2VA', 'Ref2VA', 'H3-Image']);
  const prompt = string(value.prompt, 'prompt');
  if (!prompt.trim()) throw new InputError('Prompt is required');
  const width = number(value.width, 'width', 32);
  const height = number(value.height, 'height', 32);
  if (width % 32 || height % 32) throw new InputError('Width and height must be multiples of 32');
  const frames = number(value.frames, 'frames', 1);
  if (mode === 'H3-Image' ? frames !== 1 : frames < 5 || (frames - 5) % 17 !== 0) {
    throw new InputError(mode === 'H3-Image' ? 'H3-Image requires one frame' : 'Video frames must follow 17k + 5');
  }

  const request: RenderRequest = { mode, prompt, width, height, frames };
  for (const key of ['checkpoint', 'textEncoder', 'videoVae', 'audioVae', 'firstFrame', 'lastFrame'] as const) {
    if (value[key] !== undefined) request[key] = absolute(value[key], key);
  }
  for (const key of ['firstFrame', 'lastFrame'] as const) {
    if (request[key] && mediaKind(request[key]) !== 'image') throw new InputError(`${key} must be an image`);
  }

  request.loras = list(value.loras, 'loras', parseLora);
  request.refs = list(value.refs, 'refs', parseReference);
  const visualRefs = request.refs?.some(ref => ref.kind !== 'audio') ?? false;
  if (mode === 'FL2VA') {
    if (!request.firstFrame) throw new InputError('FL2VA requires firstFrame');
    if (visualRefs) throw new InputError('FL2VA cannot use visual references');
  } else if (request.firstFrame || request.lastFrame) {
    throw new InputError('First and last frames are only supported in FL2VA');
  }
  if (mode === 'T2VA' && visualRefs) throw new InputError('T2VA cannot use visual references');
  if (mode === 'Ref2VA' && !visualRefs) throw new InputError('Ref2VA requires a visual reference');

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
  if (value.cfg !== undefined) request.cfg = number(value.cfg, 'cfg', 0, Infinity, false);
  if (value.crf !== undefined) request.crf = number(value.crf, 'crf', 0, 51);
  if (value.windowFrames !== undefined) request.windowFrames = number(value.windowFrames, 'windowFrames', 0);
  if (value.windowOverlap !== undefined) request.windowOverlap = number(value.windowOverlap, 'windowOverlap', 0);
  if (value.pixFmt !== undefined) request.pixFmt = choice(value.pixFmt, 'pixFmt', ['yuv420p', 'yuv444p']);
  if (value.sampler !== undefined) request.sampler = choice(value.sampler, 'sampler', samplers);
  if (value.spark !== undefined) request.spark = choice(value.spark, 'spark', ['on', 'off']);
  if (value.stepCache !== undefined) request.stepCache = choice(value.stepCache, 'stepCache', ['off', 'reuse', 'tea', 'taylor']);
  if (value.vramBudget !== undefined) request.vramBudget = choice(value.vramBudget, 'vramBudget', vramBudgets);
  if (value.quant !== undefined) {
    const quant = string(value.quant, 'quant');
    request.quant = choice(quant.replace(/^dit=/, ''), 'quant for sm_120',
      quant === 'auto' ? ['auto'] : ['nvfp4', 'nvfp4a8', 'w4a8', 'int8', 'bf16']);
  }
  return request;
}

export interface RenderFiles {
  outputPath: string;
  promptFile: string;
  negativePromptFile?: string;
}

export function buildRenderArgs(value: unknown, config: Config, files: RenderFiles): string[] {
  const request = validateRenderRequest(value);
  const args = [
    'render', '--models', config.modelsDir, '--preview', 'on',
    '--prompt', `@${files.promptFile}`, '--size', `${request.width}x${request.height}`,
    '--frames', String(request.frames), '--seed', String(request.seed ?? -1),
    '--vram-budget', request.vramBudget ?? config.defaultVramBudget,
    '--crf', String(request.crf ?? 18), '-o', files.outputPath,
  ];
  if (request.negativePrompt) {
    if (!files.negativePromptFile) throw new Error('Negative prompt file is required');
    args.push('--prompt-neg', `@${files.negativePromptFile}`);
  }
  const options = {
    checkpoint: request.checkpoint, 'text-encoder': request.textEncoder,
    'video-vae': request.videoVae, 'audio-vae': request.audioVae, 'image-vae': request.imageVae,
    'first-frame': request.firstFrame, 'last-frame': request.lastFrame, audio: request.audio,
    'pix-fmt': request.pixFmt, sampler: request.sampler, steps: request.steps, cfg: request.cfg,
    spark: request.spark, 'step-cache': request.stepCache,
    'window-frames': request.windowFrames, 'window-overlap': request.windowOverlap,
  };
  for (const [flag, option] of Object.entries(options)) {
    if (option !== undefined) args.push(`--${flag}`, String(option));
  }
  if (request.quant && request.quant !== 'auto') args.push('--quant', `dit=${request.quant}`);
  for (const ref of request.refs ?? []) args.push('--ref', ref.size ? `${ref.absPath}:${ref.size}` : ref.absPath);
  if (!request.loras?.length) args.push('--lora', 'none');
  for (const lora of request.loras ?? []) {
    const strength = lora.strength ?? (lora.mode ? 1 : undefined);
    const suffix = lora.mode ? `:${lora.mode}` : '';
    args.push('--lora', strength === undefined ? lora.absPath : `${lora.absPath}:${strength}${suffix}`);
  }
  return args;
}
