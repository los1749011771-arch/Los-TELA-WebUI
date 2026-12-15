import type { Config, RenderMode, RenderRequest } from '../api/client';

export const seedControls = ['randomize', 'fixed', 'increment', 'decrement'] as const;
export type SeedControl = typeof seedControls[number];

export const MAX_SEED = 2_147_483_647;

export function randomSeed(): number {
  return Math.floor(Math.random() * (MAX_SEED + 1));
}

export function resolveRenderSeed(rawSeed: string, rng = randomSeed): number {
  const text = rawSeed.trim();
  const seed = Number(text);
  return /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)
    && Number.isInteger(seed) && seed >= 0 && seed <= MAX_SEED ? seed : rng();
}

export function nextSeedAfterRender(usedSeed: number, control: SeedControl, rng = randomSeed): number {
  switch (control) {
    case 'fixed': return usedSeed;
    case 'increment': return usedSeed >= MAX_SEED ? 0 : usedSeed + 1;
    case 'decrement': return usedSeed <= 0 ? MAX_SEED : usedSeed - 1;
    case 'randomize': return rng();
  }
}

export const aspects = ['16:9', '9:16', '1:1', '21:9'] as const;
export const videoMegapixels = ['0.5', '0.75', '0.92', '1.0', '1.5', '2.0'] as const;
export const imageMegapixels = [...videoMegapixels, '4.0', '6.0', '8.0', '12.0', '16.0'] as const;
export const megapixels = imageMegapixels;
export const windowPresets = ['auto', 'single', 'balanced', 'smooth', 'custom'] as const;
export type Aspect = typeof aspects[number];
export type Megapixels = typeof megapixels[number];
export type WindowPreset = typeof windowPresets[number];

export function megapixelsForMode(mode: RenderMode) {
  return mode === 'H3-Image' ? imageMegapixels : videoMegapixels;
}

export function clampMegapixelsForMode(mp: string, mode: RenderMode): Megapixels {
  const preset = megapixelsForMode(mode).find(value => value === mp);
  if (preset !== undefined) return preset;
  return mode !== 'H3-Image' && Number(mp) > 2 ? '2.0' : '0.92';
}

export function computeGridDimensions(aspect: Aspect, megapixels: number) {
  // Use the 32px-aligned 1080p format for the landscape 2 MP preset.
  if (aspect === '16:9' && megapixels === 2) return { width: 1920, height: 1088 };
  const [wide, high] = aspect.split(':').map(Number);
  const ratio = wide / high;
  const area = megapixels * 1_000_000;
  const grid = (pixels: number) => Math.max(1, Math.round(pixels / 32)) * 32;
  return { width: grid(Math.sqrt(area * ratio)), height: grid(Math.sqrt(area / ratio)) };
}

export function alignFrames(n: number, mode?: RenderMode): number {
  if (mode === 'H3-Image') return 1;
  return 5 + 17 * Math.max(0, Math.round((n - 5) / 17));
}

export const framesToSeconds = (frames: number, fps = 24) => frames / fps;
export const secondsToAlignedFrames = (seconds: number, fps = 24, mode?: RenderMode) =>
  alignFrames(seconds * fps, mode);

export function estimateWindows(totalFrames: number, windowFrames?: number, overlap?: number): number | undefined {
  if (windowFrames === undefined) return undefined;
  if (windowFrames <= 0 || windowFrames >= totalFrames) return 1;
  const stride = Math.max(1, windowFrames - Math.min(overlap ?? 0, windowFrames - 1));
  return 1 + Math.ceil((totalFrames - windowFrames) / stride);
}

export function resolveWindowPreset(preset: WindowPreset, frames: number, customFrames?: number, customOverlap?: number): {
  windowFrames?: number; windowOverlap?: number; estimatedWindows?: number; hint: string;
} {
  switch (preset) {
    case 'auto':
      return { windowFrames: undefined, windowOverlap: undefined, estimatedWindows: undefined, hint: '由引擎按显存自动决定' };
    case 'single':
      return {
        windowFrames: frames, windowOverlap: 0, estimatedWindows: 1,
        hint: frames > 243 ? '强制单窗防重复；>10 秒建议配 0.5–0.75 MP + Spark' : '单窗一次演完，不重复剧情',
      };
    case 'balanced':
      return frames <= 124
        ? { windowFrames: undefined, windowOverlap: undefined, estimatedWindows: 1, hint: '当前 ≤5 秒，自动单窗无需切分' }
        : { windowFrames: 124, windowOverlap: 17, estimatedWindows: estimateWindows(frames, 124, 17), hint: '适合单一连续动作/氛围长镜头' };
    case 'smooth':
      return frames <= 158
        ? { windowFrames: undefined, windowOverlap: undefined, estimatedWindows: 1, hint: '当前 ≤6.6 秒，自动单窗无需切分' }
        : { windowFrames: 158, windowOverlap: 34, estimatedWindows: estimateWindows(frames, 158, 34), hint: '重叠约 1.4 秒，窗口更少、过渡更顺' };
    case 'custom':
      return {
        windowFrames: customFrames, windowOverlap: customOverlap, estimatedWindows: estimateWindows(frames, customFrames, customOverlap),
        hint: '自定义分窗参数（留空为引擎自动）',
      };
  }
}

export function formatRenderDuration(startedAt?: string, finishedAt?: string): string | undefined {
  if (!startedAt || !finishedAt) return undefined;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return undefined;

  const seconds = (end - start) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;

  const wholeSeconds = Math.floor(seconds);
  const secs = String(wholeSeconds % 60).padStart(2, '0');
  const minutes = Math.floor(wholeSeconds / 60);
  if (minutes < 60) return `${minutes} 分 ${secs} 秒`;

  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${String(minutes % 60).padStart(2, '0')} 分 ${secs} 秒`;
}

// PowerShell passes literal arguments in single quotes and escapes apostrophes by doubling them.
const quote = (value: string | number) => {
  const text = String(value);
  return /^[\w.=:/-]+$/.test(text) ? text : "'" + text.replaceAll("'", "''") + "'";
};

export function buildCliPreview(request: RenderRequest, config?: Pick<Config, 'modelsDir' | 'telaPath' | 'defaultVramBudget'>): string {
  const command = config ? [`& ${quote(config.telaPath)}`, 'render'] : ['tela', 'render'];
  const flag = (key: string, value: string | number | undefined) => {
    if (value !== undefined) command.push(key, quote(value));
  };
  flag('--models', config?.modelsDir);
  flag('--preview', 'on');
  if (!request.shots?.length) flag('--prompt', request.prompt);
  if (request.negativePrompt) flag('--prompt-neg', request.negativePrompt);
  flag('--size', `${request.width}x${request.height}`);
  flag('--frames', alignFrames(request.frames, request.mode));
  flag('--seed', request.seed ?? -1);
  flag('--vram-budget', request.vramBudget ?? config?.defaultVramBudget ?? '16gb');
  flag('--crf', request.crf ?? 18);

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
  for (const [name, value] of Object.entries(options)) flag(`--${name}`, value);
  if (request.quant && request.quant !== 'auto') flag('--quant', `dit=${request.quant.replace(/^dit=/, '')}`);
  flag('--canvas', request.canvas);
  if (request.mask) flag('--mask', `${request.mask.absPath}${request.mask.invert ? ':invert' : ''}${request.mask.grow !== undefined ? `:grow=${request.mask.grow}` : ''}${request.mask.feather !== undefined ? `:feather=${request.mask.feather}` : ''}`);
  flag('--denoise', request.denoise);
  flag('--diff-diffusion', request.diffDiffusion);
  if (request.facefix) command.push('--facefix');
  if (request.shots?.length) flag('--shots', '@storyboard.json');
  for (const refmod of request.refmods ?? []) flag('--refmod', refmod.strength === undefined && refmod.copies === undefined ? refmod.absPath : `${refmod.absPath}:${refmod.strength ?? 1}${refmod.copies === undefined ? '' : `:${refmod.copies}`}`);
  if (request.upscaler) {
    const parts = [request.upscaler.model];
    if (request.upscaler.scale !== undefined) parts.push(`x${request.upscaler.scale}`);
    if (request.upscaler.quant && request.upscaler.quant !== 'auto') parts.push(`quant=${request.upscaler.quant}`);
    flag('--upscaler', parts.join(':'));
  }
  for (const ref of request.refs ?? []) flag('--ref', ref.size ? `${ref.absPath}:${ref.size}` : ref.absPath);
  if (!request.loras?.length) flag('--lora', 'none');
  for (const lora of request.loras ?? []) {
    const strength = lora.strength ?? (lora.mode ? 1 : undefined);
    const suffix = lora.mode ? `:${lora.mode}` : '';
    flag('--lora', strength === undefined ? lora.absPath : `${lora.absPath}:${strength}${suffix}`);
  }
  flag('-o', request.mode === 'H3-Image' ? 'render.png' : 'render.mp4');
  return command.join(' ');
}
