import { lstat, open, readdir } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { errorMessage, hasCode } from './config.js';
import type { ModelCategory, ModelDefaults, ModelGroup, ScannedModels, UpscalerOptions } from './types.js';

export const modelCategories = ['checkpoints', 'textEncoders', 'videoVaes', 'audioVaes', 'imageVaes', 'loras'] as const;

interface ScanRoot {
  segments: string[];
  group: ModelGroup | ((name: string) => ModelGroup);
  classify: (name: string) => ModelCategory | undefined;
  flat?: true;
}

const h3Filename = /minimax[_-]?h3/i;
const flatGroup = (name: string) => /minimax[_-]?h3[_-]?image/i.test(name) ? 'image' : 'video';

const roots: ScanRoot[] = [
  { segments: ['diffusion_models', 'minimax_h3'], group: 'video', classify: () => 'checkpoints' },
  { segments: ['diffusion_models', 'H3-IMAGE'], group: 'image', classify: () => 'checkpoints' },
  { segments: ['text_encoders'], group: 'shared', classify: name => /minimax[_-]?h3|qwen3[_-]?vl/i.test(name) ? 'textEncoders' : undefined },
  { segments: ['vae', 'minimax'], group: 'video', classify: name => classifyVae(name, 'videoVaes') },
  { segments: ['vae', 'H3-IMAGE'], group: 'image', classify: name => classifyVae(name, 'imageVaes') },
  { segments: ['loras', 'MiniMaxH3'], group: 'video', classify: () => 'loras' },
  { segments: ['loras', 'Pika_H3'], group: 'video', classify: () => 'loras' },
  { segments: ['loras', 'H3-IMAGE'], group: 'image', classify: () => 'loras' },
  { segments: ['diffusion_models'], flat: true, group: flatGroup,
    classify: name => h3Filename.test(name) ? 'checkpoints' : undefined },
  { segments: ['vae'], flat: true, group: flatGroup,
    classify: name => h3Filename.test(name) ? classifyVae(name, 'videoVaes') : undefined },
];

export const h3ModelSubdirs = roots.filter(root => !root.flat).map(root => root.segments.join('/'));

function classifyVae(name: string, fallback: ModelCategory): ModelCategory | undefined {
  if (/audio[-_]?vae|vae[-_]?audio/i.test(name)) return 'audioVaes';
  if (/video[-_]?vae|vae[-_]?video/i.test(name)) return 'videoVaes';
  if (/image[-_]?vae|vae[-_]?image/i.test(name)) return 'imageVaes';
  return /vae/i.test(name) ? fallback : undefined;
}

async function hasAdalnTable(absPath: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(absPath, 'r');
    const lenBuf = Buffer.alloc(8);
    const { bytesRead } = await handle.read(lenBuf, 0, 8, 0);
    if (bytesRead < 8) return false;
    const headerLen = Number(lenBuf.readBigUInt64LE(0));
    if (!Number.isFinite(headerLen) || headerLen <= 0 || headerLen > 16 * 1024 * 1024) return false;
    const headerBuf = Buffer.alloc(headerLen);
    const readHeader = await handle.read(headerBuf, 0, headerLen, 8);
    if (readHeader.bytesRead < headerLen) return false;
    return headerBuf.toString('utf8').includes('"adaln_t_table"');
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}

async function selectDefaults(models: ScannedModels, group: 'video' | 'image'): Promise<ModelDefaults> {
  const select = (category: ModelCategory, preferred: RegExp, preferredGroup: ModelGroup) => {
    const candidates = models[category].filter(asset => asset.group === preferredGroup);
    return (candidates.find(asset => preferred.test(asset.displayName)) ?? candidates[0])?.absPath;
  };
  let checkpoint = select('checkpoints', /nvfp4/i, group);
  if (group === 'video') {
    const videoCheckpoints = models.checkpoints.filter(asset => asset.group === 'video');
    for (const candidate of videoCheckpoints) {
      if (await hasAdalnTable(candidate.absPath)) {
        checkpoint = candidate.absPath;
        break;
      }
    }
  }
  const family = group === 'image' ? /qwen3[_-]?vl/i : /minimax[_-]?h3/i;
  const nvfp4Encoder = models.textEncoders.find(asset =>
    asset.group === 'shared' && family.test(asset.displayName) && /nvfp4/i.test(asset.displayName));
  const defaults: ModelDefaults = {
    checkpoint,
    textEncoder: nvfp4Encoder?.absPath ?? select('textEncoders', family, 'shared'),
  };
  if (group === 'image') {
    defaults.imageVae = select('imageVaes', /image[-_]?vae/i, 'image') ??
      select('imageVaes', /image[-_]?vae/i, 'video');
  } else {
    defaults.videoVae = select('videoVaes', /int8[_-]?convrot/i, 'video') ??
      select('videoVaes', /video[-_]?vae/i, 'video');
    defaults.audioVae = select('audioVaes', /audio[-_]?vae/i, 'video');
  }
  return defaults;
}

export async function scanModels(modelsDir: string): Promise<ScannedModels> {
  const base = resolve(modelsDir);
  const models: ScannedModels = {
    checkpoints: [], textEncoders: [], videoVaes: [], audioVaes: [], imageVaes: [], loras: [],
    warnings: [], defaults: { video: {}, image: {} },
  };

  async function walk(directory: string, root: ScanRoot): Promise<void> {
    try {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const absPath = join(directory, entry.name);
        if (entry.isDirectory()) {
          if (!root.flat) await walk(absPath, root);
          continue;
        }
        if (!entry.isFile() || !/\.safetensors$/i.test(entry.name)) continue;
        const category = root.classify(entry.name);
        if (!category) continue;
        try {
          const stat = await lstat(absPath);
          if (stat.isFile()) {
            models[category].push({
              absPath, displayName: relative(base, absPath).split(sep).join('/'),
              sizeBytes: stat.size, category, group: typeof root.group === 'function' ? root.group(entry.name) : root.group,
            });
          }
        } catch (error) {
          models.warnings.push(`${absPath}: ${errorMessage(error)}`);
        }
      }
    } catch (error) {
      models.warnings.push(`${directory}: ${errorMessage(error)}`);
    }
  }

  try {
    if (!(await lstat(base)).isDirectory()) throw new Error('Models path must be a directory');
  } catch (error) {
    models.warnings.push(`${base}: ${errorMessage(error)}`);
    return models;
  }

  for (const root of roots) {
    let directory = base;
    try {
      for (const segment of root.segments) {
        directory = join(directory, segment);
        if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a directory inside the models root');
      }
      await walk(directory, root);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) models.warnings.push(`${directory}: ${errorMessage(error)}`);
    }
  }
  for (const category of modelCategories) {
    models[category].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }
  models.defaults = { video: await selectDefaults(models, 'video'), image: await selectDefaults(models, 'image') };
  return models;
}

async function listSafetensors(directory: string): Promise<string[]> {
  const results: string[] = [];
  const visit = async (current: string): Promise<void> => {
    try {
      const entries = await readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        const absPath = join(current, entry.name);
        if (entry.isDirectory()) await visit(absPath);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith('.safetensors')) results.push(absPath);
      }
    } catch {
      // Missing or unreadable subdir is ignored for optional upscaler discovery.
    }
  };
  await visit(directory);
  return results.sort();
}

export async function resolveUpscalerAssets(modelsDir: string, upscaler: UpscalerOptions): Promise<UpscalerOptions> {
  const base = resolve(modelsDir);
  const modelKey = upscaler.model.toLowerCase();
  const isRelay = modelKey.startsWith('relayvsr');
  const isSeed = modelKey.startsWith('seedvr2');
  if (!isRelay && !isSeed) return upscaler;

  const [checkpoints, vaes, seedAssets] = await Promise.all([
    listSafetensors(join(base, 'diffusion_models')),
    listSafetensors(join(base, 'vae')),
    isSeed ? listSafetensors(join(base, 'SEEDVR2')) : [],
  ]);

  let resolvedModel = upscaler.model;
  let resolvedVae = upscaler.vae;
  if (isRelay) {
    const scaleTag = modelKey === 'relayvsr-x4' || upscaler.scale === 4 ? /x4/i : /x2/i;
    const ckpt = checkpoints.find(p => /relayvsr/i.test(p) && !/vae/i.test(p) && scaleTag.test(p))
      ?? checkpoints.find(p => /relayvsr/i.test(p) && !/vae/i.test(p));
    if (ckpt) resolvedModel = ckpt;
    if (!resolvedVae) {
      resolvedVae = vaes.find(p => /relayvsr/i.test(p) && scaleTag.test(p))
        ?? vaes.find(p => /relayvsr/i.test(p));
    }
  } else if (isSeed) {
    const candidates = [...seedAssets, ...checkpoints].filter(path => {
      const filename = basename(path);
      return /seedvr2/i.test(filename) && !/vae/i.test(filename);
    });
    const is7b = (path: string) => /7b/i.test(basename(path));
    const standardModels = candidates.filter(path => !is7b(path));
    const ckpt = modelKey === 'seedvr2-7b'
      ? candidates.find(is7b)
      : standardModels.find(path => /3b.*fp16/i.test(basename(path))) ?? standardModels[0] ?? candidates[0];
    if (ckpt) {
      resolvedModel = ckpt;
      resolvedVae ??= seedAssets.find(path => /^(?:seedvr2_)?ema_vae_fp16\.safetensors$/i.test(basename(path)))
        ?? seedAssets.find(path => /vae/i.test(basename(path)))
        ?? vaes.find(path => /seedvr2/i.test(path));
      return { ...upscaler, model: resolvedModel, scale: upscaler.scale ?? 2, ...(resolvedVae ? { vae: resolvedVae } : {}) };
    }
  }
  return {
    ...upscaler,
    model: resolvedModel,
    ...(resolvedVae ? { vae: resolvedVae } : {}),
  };
}
