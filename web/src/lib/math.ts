import type { Config, RenderMode, RenderRequest } from '../api/client';

export const aspects = ['16:9', '9:16', '1:1', '21:9'] as const;
export const videoMegapixels = ['0.5', '0.75', '0.92', '1.0', '1.5', '2.0'] as const;
export const imageMegapixels = [...videoMegapixels, '4.0', '6.0', '8.0', '12.0', '16.0'] as const;
export const megapixels = imageMegapixels;
export type Aspect = typeof aspects[number];
export type Megapixels = typeof megapixels[number];

export function megapixelsForMode(mode: RenderMode) {
  return mode === 'H3-Image' ? imageMegapixels : videoMegapixels;
}

export function clampMegapixelsForMode(mp: string, mode: RenderMode): Megapixels {
  const preset = megapixelsForMode(mode).find(value => value === mp);
  if (preset !== undefined) return preset;
  return mode !== 'H3-Image' && Number(mp) > 2 ? '2.0' : '0.92';
}

export function computeGridDimensions(aspect: Aspect, megapixels: number) {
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
  flag('--prompt', request.prompt);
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
    'pix-fmt': request.pixFmt, sampler: request.sampler, steps: request.steps, cfg: request.cfg,
    spark: request.spark, 'step-cache': request.stepCache,
    'window-frames': request.windowFrames, 'window-overlap': request.windowOverlap,
  };
  for (const [name, value] of Object.entries(options)) flag(`--${name}`, value);
  if (request.quant && request.quant !== 'auto') flag('--quant', `dit=${request.quant.replace(/^dit=/, '')}`);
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
