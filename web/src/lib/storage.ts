import { samplers, type LoraSelection, type MediaKind, type ModelDefaults, type UploadedMedia } from '../api/client';
import type { Draft, Media, MediaSlot } from '../components/Composition';
import type { Acceleration } from '../components/ModelRail';
import { alignFrames, aspects, clampMegapixelsForMode, megapixelsForMode, resolveRenderSeed, seedControls, windowPresets } from './math';

const storageKey = 'tela-webui:workbench:v1';

export interface WorkbenchState {
  draft: Draft;
  media: Media;
  modelPicks: { video: ModelDefaults; image: ModelDefaults };
  loraPicks: { video: LoraSelection[]; image: LoraSelection[] };
  acceleration: Acceleration;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function choice<const T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return options.find(option => option === value);
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && !value.includes('\0') ? value : undefined;
}

function absolutePath(value: unknown): string | undefined {
  const path = string(value);
  return path && /^(?:[a-z]:[/\\]|[/\\]{2}|\/)/i.test(path) ? path : undefined;
}

function integer(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function numericInput(value: unknown, min: number, whole = true): string | undefined {
  if (typeof value !== 'string' || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return;
  const number = Number(value);
  if (whole ? integer(number, min) : Number.isFinite(number) && number >= min) return value;
}

function loadDraft(value: unknown, fallback: Draft): Draft {
  const draft = record(value);
  const mode = choice(draft.mode, ['T2VA', 'FL2VA', 'Ref2VA', 'H3-Image']) ?? fallback.mode;
  return {
    mode,
    prompt: string(draft.prompt) ?? fallback.prompt,
    negativePrompt: string(draft.negativePrompt) ?? fallback.negativePrompt,
    aspect: choice(draft.aspect, aspects) ?? fallback.aspect,
    mp: choice(draft.mp, megapixelsForMode(mode)) ?? clampMegapixelsForMode(fallback.mp, mode),
    frames: integer(draft.frames, 5) && alignFrames(draft.frames) === draft.frames ? draft.frames : fallback.frames,
    sampler: choice(draft.sampler, samplers) ?? fallback.sampler,
    steps: numericInput(draft.steps, 1) ?? fallback.steps,
    cfg: numericInput(draft.cfg, 0, false) ?? fallback.cfg,
    seed: String(resolveRenderSeed(string(draft.seed) ?? '', () => Number(fallback.seed))),
    seedControl: choice(draft.seedControl, seedControls) ?? fallback.seedControl,
    audioMode: choice(draft.audioMode, ['generate', 'forced', 'none', 'custom']) ?? fallback.audioMode,
  };
}

function loadModelPicks(value: unknown, fallback: ModelDefaults): ModelDefaults {
  const stored = record(value);
  const picks = { ...fallback };
  for (const key of ['checkpoint', 'textEncoder', 'videoVae', 'audioVae', 'imageVae'] as const) {
    const pick = stored[key];
    const path = pick === '' || (key === 'imageVae' && (pick === 'auto' || pick === 'off')) ? pick : absolutePath(pick);
    if (path !== undefined) picks[key] = path;
  }
  return picks;
}

function loadList<T>(value: unknown, parse: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return;
  const items = value.map(parse).filter(item => item !== undefined);
  return value.length === 0 || items.length > 0 ? items : undefined;
}

function loadLora(value: unknown): LoraSelection | undefined {
  const lora = record(value);
  const absPath = absolutePath(lora.absPath);
  if (!absPath) return;
  const result: LoraSelection = { absPath };
  if (typeof lora.strength === 'number' && lora.strength >= 0 && lora.strength <= 5) result.strength = lora.strength;
  const mode = choice(lora.mode, ['fold', 'branch', 'ref']);
  if (mode !== undefined) result.mode = mode;
  return result;
}

function loadUpload(value: unknown, kinds: readonly MediaKind[]): UploadedMedia | undefined {
  const upload = record(value);
  const { id, filename, originalName, url, sizeBytes } = upload;
  const absPath = absolutePath(upload.absPath);
  const kind = choice(upload.kind, kinds);
  if (!absPath || !kind || typeof id !== 'string' || !id ||
      typeof filename !== 'string' || !/^[\w-]+\.[a-z0-9]+$/i.test(filename) ||
      url !== `/api/uploads/${filename}` || !integer(sizeBytes, 0)) return;
  const item: UploadedMedia = { id, filename, absPath, kind, sizeBytes, url };
  if (typeof originalName === 'string') item.originalName = originalName;
  return item;
}

const slotKinds: Record<MediaSlot, readonly MediaKind[]> = {
  first: ['image'], last: ['image'], image: ['image'], audio: ['audio'], refs: ['image', 'video', 'audio'],
};

function loadMedia(value: unknown, fallback: Media): Media {
  const stored = record(value);
  const media = { ...fallback };
  for (const slot of Object.keys(slotKinds) as MediaSlot[]) {
    const items = loadList(stored[slot], item => loadUpload(item, slotKinds[slot]));
    if (items) media[slot] = slot === 'refs' ? items : items.slice(0, 1);
  }
  return media;
}

function loadAcceleration(value: unknown, fallback: Acceleration): Acceleration {
  const stored = record(value);
  const acceleration = { ...fallback };
  const quant = choice(stored.quant, ['auto', 'nvfp4', 'nvfp4a8', 'w4a8', 'int8', 'bf16']);
  const vramBudget = choice(stored.vramBudget, ['auto', '6gb', '8gb', '12gb', '16gb', '24gb']);
  const spark = choice(stored.spark, ['on', 'off']);
  const stepCache = choice(stored.stepCache, ['off', 'reuse', 'tea', 'taylor']);
  if (quant !== undefined) acceleration.quant = quant;
  if (vramBudget !== undefined) acceleration.vramBudget = vramBudget;
  if (spark !== undefined) acceleration.spark = spark;
  if (stepCache !== undefined) acceleration.stepCache = stepCache;
  if (integer(stored.windowFrames, 0)) acceleration.windowFrames = stored.windowFrames;
  if (integer(stored.windowOverlap, 0)) acceleration.windowOverlap = stored.windowOverlap;
  const legacyCustom = stored.windowPreset === undefined &&
    (integer(stored.windowFrames, 0) || integer(stored.windowOverlap, 0));
  acceleration.windowPreset = choice(stored.windowPreset, windowPresets) ??
    (legacyCustom ? 'custom' : fallback.windowPreset ?? 'auto');
  return acceleration;
}

const standaloneDirKey = 'tela-webui.standalone-models-dir';

export function loadStandaloneDir(): string | undefined {
  try {
    return localStorage.getItem(standaloneDirKey) ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveStandaloneDir(path: string): void {
  try {
    localStorage.setItem(standaloneDirKey, path);
  } catch {
    // The initialized path remains available for this session.
  }
}

export function loadWorkbenchState(fallback: WorkbenchState): WorkbenchState {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === null) return fallback;
    const stored = record(JSON.parse(raw));
    const modelPicks = record(stored.modelPicks);
    const loraPicks = record(stored.loraPicks);
    return {
      draft: loadDraft(stored.draft, fallback.draft),
      media: loadMedia(stored.media, fallback.media),
      modelPicks: {
        video: loadModelPicks(modelPicks.video, fallback.modelPicks.video),
        image: loadModelPicks(modelPicks.image, fallback.modelPicks.image),
      },
      loraPicks: {
        video: loadList(loraPicks.video, loadLora) ?? fallback.loraPicks.video,
        image: loadList(loraPicks.image, loadLora) ?? fallback.loraPicks.image,
      },
      acceleration: loadAcceleration(stored.acceleration, fallback.acceleration),
    };
  } catch {
    return fallback;
  }
}

export function saveWorkbenchState(state: WorkbenchState): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Storage can be blocked or full. The current workbench remains usable.
  }
}

export function clearWorkbenchState(): void {
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Storage can be blocked by browser settings.
  }
}
