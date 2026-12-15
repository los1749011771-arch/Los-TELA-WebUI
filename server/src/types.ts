export type EngineMode = 'auto' | 'real' | 'mock';
export type VramBudget = 'auto' | '6gb' | '8gb' | '12gb' | '16gb' | '24gb';

export interface Config {
  modelsDir: string;
  outputsDir: string;
  uploadsDir: string;
  telaPath: string;
  engineMode: EngineMode;
  servePort: number;
  residentEngine: boolean;
  defaultVramBudget: VramBudget;
}

export type ModelCategory = 'checkpoints' | 'textEncoders' | 'videoVaes' | 'audioVaes' | 'imageVaes' | 'loras';
export type ModelGroup = 'video' | 'image' | 'shared';

export interface ModelAsset {
  absPath: string;
  displayName: string;
  category: ModelCategory;
  group: ModelGroup;
  sizeBytes: number;
}

export interface ModelDefaults {
  checkpoint?: string;
  textEncoder?: string;
  videoVae?: string;
  audioVae?: string;
  imageVae?: string;
}

export interface ScannedModels extends Record<ModelCategory, ModelAsset[]> {
  warnings: string[];
  defaults: { video: ModelDefaults; image: ModelDefaults };
}

export type RenderMode = 'T2VA' | 'FL2VA' | 'Ref2VA' | 'H3-Image' | 'Upscale';
export const samplers = [
  'lcm', 'euler', 'piflow', 'res_2s', 'res_multistep', 'er_sde', 'euler_ancestral',
  'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde',
] as const;
export type SamplerType = (typeof samplers)[number];
export type MediaKind = 'image' | 'video' | 'audio';
export type QuantType = 'nvfp4' | 'nvfp4a8' | 'w4a8' | 'int8' | 'bf16';

export const upscalerModels = ['relayvsr', 'relayvsr-x2', 'relayvsr-x4', 'seedvr2', 'seedvr2-7b'] as const;
export type UpscalerModel = (typeof upscalerModels)[number];
export type UpscalerQuant = 'auto' | 'int8' | 'bf16';
export type UpscalerColorFix = 'lab' | 'wavelet' | 'adain' | 'off';

export interface UpscalerOptions {
  model: UpscalerModel | string;
  scale?: number;
  vae?: string;
  quant?: UpscalerQuant;
  detail?: number;
  interval?: number;
  colorFix?: UpscalerColorFix;
}

export interface RenderReference {
  absPath: string;
  kind?: MediaKind;
  size?: string;
}

export interface LoraSelection {
  absPath: string;
  strength?: number;
  mode?: 'fold' | 'branch' | 'ref';
}

export interface MaskOptions { absPath: string; invert?: boolean; grow?: number; feather?: number }
export interface StoryboardShot { prompt: string; promptNeg?: string; frames?: number; seed?: number; cfg?: number; chain?: boolean }
export interface RefModSelection { absPath: string; strength?: number; copies?: number }
export interface RefModMediaMeta { absPath: string; filename?: string; originalName?: string; kind?: MediaKind; url?: string; size?: string }
export interface RefModMeta { refs: RefModMediaMeta[]; mask?: RefModMediaMeta; concept?: string; retention?: string; description?: string }
export interface RefModAsset { name: string; absPath: string; sizeBytes: number; modifiedAt: string; meta?: RefModMeta }
export interface CreateRefModPayload {
  name: string;
  refs: RenderReference[];
  concept?: string;
  description?: string;
  retention?: string;
  mask?: string;
  size?: string;
  dtype?: 'f32' | 'f16' | 'bf16';
  refMeta?: RefModMediaMeta[];
  maskMeta?: RefModMediaMeta;
}
export interface UpdateRefModPayload extends Omit<CreateRefModPayload, 'refs'> { refs?: RenderReference[] }

export interface RenderRequest {
  mode: RenderMode;
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  frames: number;
  checkpoint?: string;
  textEncoder?: string;
  videoVae?: string;
  audioVae?: string;
  imageVae?: string;
  loras?: LoraSelection[];
  firstFrame?: string;
  lastFrame?: string;
  refs?: RenderReference[];
  canvas?: string;
  mask?: MaskOptions;
  denoise?: number;
  diffDiffusion?: 'auto' | 'on' | 'off';
  facefix?: boolean;
  shots?: StoryboardShot[];
  refmods?: RefModSelection[];
  seed?: number;
  audio?: string;
  crf?: number;
  pixFmt?: 'yuv420p' | 'yuv444p';
  sampler?: SamplerType;
  steps?: number;
  knots?: string;
  cfg?: number;
  vaeVideoDecQuant?: 'auto' | 'int8' | 'int8:bf16';
  quant?: 'auto' | QuantType | `dit=${QuantType}`;
  spark?: 'on' | 'off';
  stepCache?: 'off' | 'reuse' | 'tea' | 'taylor';
  vramBudget?: VramBudget;
  windowFrames?: number;
  windowOverlap?: number;
  upscaler?: UpscalerOptions;
  upscaleInput?: string;
  swigluQuant?: 'on' | 'off';
}

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface JobRecord {
  id: string;
  request: RenderRequest;
  status: JobStatus;
  progress: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  outputFilename: string;
  outputPath: string;
  outputUrl?: string;
  error?: string;
}

export type SseEvent =
  | { type: 'log'; data: { line: string; stream: 'stdout' | 'stderr' } }
  | { type: 'progress'; data: { progress: number; step?: number; total?: number; window?: number; totalWindows?: number; stage?: string; shot?: number; totalShots?: number } }
  | { type: 'preview'; data: { dataUrl: string; width: number; height: number } }
  | { type: 'status' | 'done'; data: { job: JobRecord } }
  | { type: 'error'; data: { message: string; job: JobRecord } };

export interface DoctorResponse {
  ok: boolean;
  engineMode: 'real' | 'mock';
  diagnostics: unknown;
  modelCounts: Record<ModelCategory, number>;
  warnings: string[];
  error?: string;
}

export interface FaceBox { id: number; x: number; y: number; w: number; h: number }
export interface FaceScan {
  id: string; width: number; height: number; originalFrames: number; boxes: FaceBox[][]; hasAudio: boolean;
}
