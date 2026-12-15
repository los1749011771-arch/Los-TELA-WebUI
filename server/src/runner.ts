import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureTelaModelsBridge } from './bridge.js';
import { errorMessage, isObject } from './config.js';
import { createPreviewStream, rgbPreview } from './preview-stream.js';
import { modelCategories, resolveUpscalerAssets, scanModels } from './scanner.js';
import { canUseResidentServe, serveManager } from './serve.js';
import { buildRenderArgs, mediaKind } from './tela-args.js';
import { writableStoragePath } from './storage.js';
import type { Config, DoctorResponse, JobRecord, RenderRequest, SseEvent } from './types.js';

type RunnerEvent = Extract<SseEvent, { type: 'log' | 'progress' | 'preview' }>;
type Progress = Extract<RunnerEvent, { type: 'progress' }>['data'];
type PreviewListener = (preview: Extract<RunnerEvent, { type: 'preview' }>['data']) => void;
type LogStream = 'stdout' | 'stderr';
type LineListener = (line: string, stream: LogStream) => void;

interface ProcessResult {
  code: number | null;
  exitSignal: NodeJS.Signals | null;
}

function runProcess(
  command: string, args: string[], signal: AbortSignal, onLine: LineListener, onPreview?: PreviewListener,
): Promise<ProcessResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: onPreview ? { ...process.env, TELA_PREVIEW_PROTO: 'ansi' } : process.env,
    });
    createInterface({ input: child.stdout }).on('line', line => onLine(line, 'stdout'));
    if (onPreview) {
      const stderr = createPreviewStream(line => onLine(line, 'stderr'), onPreview);
      child.stderr.on('data', stderr.write);
      child.stderr.once('end', stderr.end);
    } else {
      createInterface({ input: child.stderr }).on('line', line => onLine(line, 'stderr'));
    }
    let spawnError: Error | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const kill = () => {
      child.kill();
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    };
    signal.addEventListener('abort', kill, { once: true });
    child.on('error', error => { spawnError = error; });
    child.once('close', (code, exitSignal) => {
      signal.removeEventListener('abort', kill);
      clearTimeout(killTimer);
      if (signal.aborted || spawnError) reject(signal.aborted ? signal.reason : spawnError);
      else resolve({ code, exitSignal });
    });
  });
}

async function capture(command: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const lines = { stdout: [] as string[], stderr: [] as string[] };
  const { code } = await runProcess(command, args, AbortSignal.timeout(15_000), (line, stream) => lines[stream].push(line));
  return { code, stdout: lines.stdout.join('\n'), stderr: lines.stderr.join('\n') };
}

export async function engineState(config: Config): Promise<{ engineMode: 'real' | 'mock'; telaAvailable: boolean }> {
  const telaAvailable = await stat(config.telaPath).then(info => info.isFile(), () => false);
  return { telaAvailable, engineMode: telaAvailable && config.engineMode !== 'mock' ? 'real' : 'mock' };
}

export async function getTelaVersion(config: Config): Promise<string | null> {
  try {
    const result = await capture(config.telaPath, ['--version']);
    return result.code === 0 ? result.stdout.trim() || result.stderr.trim() || null : null;
  } catch {
    return null;
  }
}

const renderStages = [
  [/\b(?:evicted\s+text_encoder|dit_stream)\b/i, 10, 'Preparing diffusion'],
  [/\b(?:upscal(?:e|er|ing)|relayvsr|seedvr2)\b/i, 95, 'Upscaling output'],
  [/^decode$|\b(?:vae-decode|video_vae)\b/i, 93, 'Decoding output'],
  [/\bmux\b/i, 97, 'Writing output'],
  [/^encode$|\b(?:text[-_]encoder|text_weights)\b/i, 7, 'Encoding prompt'],
  [/\b(?:dit_load|sfumato\s*-\s*tela)\b/i, 4, 'Loading model'],
] as const;

export function parseProgress(line: string): Progress | undefined {
  const windowStep = line.match(/\bwindow=(\d+)\/(\d+)\s+step=(\d+)\/(\d+)\b/i);
  if (windowStep) {
    const window = Number(windowStep[1]);
    const totalWindows = Number(windowStep[2]);
    const step = Number(windowStep[3]);
    const total = Number(windowStep[4]);
    if (![window, totalWindows, step, total].every(Number.isSafeInteger) ||
        window < 1 || window > totalWindows || total < 1 || step > total) return;
    const fraction = ((window - 1) * total + step) / (totalWindows * total);
    const stage = totalWindows > 1 ? `Window ${window}/${totalWindows} · Step ${step}/${total}` : `Step ${step}/${total}`;
    return { progress: Math.round(10 + 80 * fraction), step, total, window, totalWindows, stage };
  }
  const singleStep = line.match(/\b(?:dit[ _-]+)?step\s*[:=]?\s*(\d+)\s*(?:\/|of)\s*(\d+)\b/i);
  if (singleStep) {
    const step = Number(singleStep[1]);
    const total = Number(singleStep[2]);
    if (Number.isSafeInteger(step) && Number.isSafeInteger(total) && total > 0 && step <= total) {
      return { progress: Math.round(10 + 80 * step / total), step, total, stage: `Step ${step}/${total}` };
    }
    return;
  }
  for (const [pattern, progress, stage] of renderStages) {
    if (pattern.test(line)) return { progress, stage };
  }
}

export function createProgressTracker(totalShots?: number): (line: string) => Progress | undefined {
  const multiShot = totalShots !== undefined && totalShots > 1;
  let currentShot = 1;
  let lastProgress = 0;
  let windowedDiffusion = false;

  return line => {
    if (multiShot) {
      const shotDone = /\bshot\b.*\bi=(\d+)\/(\d+)\b/i.exec(line);
      if (shotDone) {
        const completedShot = Number(shotDone[1]);
        if (completedShot < totalShots) {
          currentShot = completedShot + 1;
          lastProgress = 0;
          windowedDiffusion = false;
          return { progress: 0, shot: currentShot, totalShots, stage: 'Starting shot' };
        }
        lastProgress = 97;
        return { progress: 97, shot: totalShots, totalShots, stage: 'Concatenating shots' };
      }
    }

    const progress = parseProgress(line);
    if (!progress) return;
    if ((progress.totalWindows ?? 0) > 1) windowedDiffusion = true;
    if (windowedDiffusion && progress.step !== undefined && progress.window === undefined) return;
    if (progress.progress < lastProgress) return;
    lastProgress = progress.progress;
    return multiShot ? { ...progress, shot: currentShot, totalShots } : progress;
  };
}

export function buildShotsJson(request: RenderRequest) {
  return (request.shots ?? []).map((shot, index) => {
    const refs = index > 0 && shot.chain === true
      ? request.refs?.filter(ref => (ref.kind ?? mediaKind(ref.absPath)) === 'audio')
      : request.refs;
    return {
      prompt: shot.prompt,
      ...(shot.promptNeg ? { prompt_neg: shot.promptNeg } : {}),
      ...(shot.frames !== undefined ? { frames: shot.frames } : {}),
      ...(shot.seed !== undefined ? { seed: shot.seed } : {}),
      ...(shot.cfg !== undefined ? { cfg: shot.cfg } : {}),
      ...(shot.chain !== undefined ? { chain: shot.chain } : {}),
      ...(refs?.length ? { ref: refs.map(ref => (ref.size ? `${ref.absPath}:${ref.size}` : ref.absPath)) } : {}),
    };
  });
}

function mockPreview(width: number, height: number, fraction: number) {
  const scale = 160 / Math.max(width, height);
  const previewWidth = Math.max(1, Math.round(width * scale));
  const previewHeight = Math.max(1, Math.round(height * scale));
  const rgb = Buffer.alloc(previewWidth * previewHeight * 3);
  const bars = [0xbfbfbf, 0xbfbf00, 0x00bfbf, 0x00bf00, 0xbf00bf, 0xbf0000, 0x0000bf];
  for (let y = 0; y < previewHeight; y++) {
    for (let x = 0; x < previewWidth; x++) {
      const column = Math.floor(x * bars.length / previewWidth);
      const color = bars[y < previewHeight * 0.75 ? column : bars.length - 1 - column] ?? 0;
      const noise = ((x * 31 + y * 17) % 64 - 32) * (1 - fraction);
      const offset = (y * previewWidth + x) * 3;
      rgb[offset] = Math.max(0, (color >> 16) + noise);
      rgb[offset + 1] = Math.max(0, ((color >> 8) & 255) + noise);
      rgb[offset + 2] = Math.max(0, (color & 255) + noise);
    }
  }
  return rgbPreview(rgb, previewWidth, previewHeight);
}

async function runMock(job: JobRecord, signal: AbortSignal, emit: (event: RunnerEvent) => void, log: LineListener): Promise<void> {
  const { width, height, frames, mode, steps = 8, crf = 18, pixFmt = 'yuv420p', upscaler, upscaleInput } = job.request;
  const stage = async (line: string, step?: number) => {
    signal.throwIfAborted();
    log(line, 'stdout');
    const progress = parseProgress(line);
    if (progress) emit({ type: 'progress', data: progress });
    if (step !== undefined) emit({ type: 'preview', data: mockPreview(width, height, step / steps) });
    await delay(65, undefined, { signal });
  };
  await stage('[init] sfumato - tela mock render');
  if (mode === 'Upscale') {
    await stage(`[upscaler] Upscaling with ${upscaler?.model ?? 'relayvsr'}`);
  } else {
    await stage('[text-encoder] Encoding prompt');
    const updates = Math.min(steps, 24);
    for (let index = 0; index < updates; index++) {
      const step = updates === 1 ? 1 : 1 + Math.round(index * (steps - 1) / (updates - 1));
      await stage(`[dit-step ${step}/${steps}] Sampling`, step);
    }
    await stage('[vae-decode] Decoding output');
    if (upscaler) await stage(`[upscaler] Upscaling with ${upscaler.model}`);
  }
  await stage('[mux] Writing output');
  const scale = upscaler ? (upscaler.scale ?? (upscaler.model === 'relayvsr-x4' ? 4 : 2)) : 1;
  const outWidth = mode === 'Upscale' ? width : width * scale;
  const outHeight = mode === 'Upscale' ? height : height * scale;
  const isImage = mode === 'H3-Image' || (mode === 'Upscale' && Boolean(upscaleInput) && mediaKind(upscaleInput!) === 'image');
  const input = `testsrc2=size=${outWidth}x${outHeight}:rate=24`;
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-n', '-f', 'lavfi', '-i', input];
  if (isImage) {
    args.push('-frames:v', '1', '-c:v', 'png', '-threads', '1', '-update', '1');
  } else {
    if (job.request.audio !== 'none') {
      args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
        '-c:a', 'aac', '-t', String(frames / 24));
    }
    args.push('-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'ultrafast',
      '-crf', String(crf), '-pix_fmt', pixFmt, '-movflags', '+faststart');
  }
  const result = await runProcess('ffmpeg', [...args, job.outputPath], signal, log);
  if (result.code !== 0) throw new Error(`ffmpeg exited with ${result.code ?? result.exitSignal}`);
}

async function runCliRender(request: RenderRequest, config: Config, effectiveModelsDir: string, job: JobRecord,
  signal: AbortSignal, emit: (event: RunnerEvent) => void, log: LineListener): Promise<void> {
  const temporary = await mkdtemp(join(tmpdir(), 'tela-prompts-'));
  try {
    const shotsFile = request.shots?.length ? join(temporary, 'shots.json') : undefined;
    const promptFile = shotsFile ? undefined : join(temporary, 'prompt.txt');
    const negativePromptFile = join(temporary, 'negative.txt');
    if (promptFile) await writeFile(promptFile, request.prompt, 'utf8');
    if (request.negativePrompt) await writeFile(negativePromptFile, request.negativePrompt, 'utf8');
    if (shotsFile) await writeFile(shotsFile, JSON.stringify(buildShotsJson(request)), 'utf8');
    const args = buildRenderArgs(request, { ...config, modelsDir: effectiveModelsDir }, { outputPath: job.outputPath, promptFile, negativePromptFile, shotsFile });
    let lastStderr = '';
    let lastErrorStderr = '';
    const trackProgress = createProgressTracker(request.shots?.length);
    const result = await runProcess(config.telaPath, args, signal, (line, stream) => {
      log(line, stream);
      if (stream === 'stderr') {
        const detail = line.trim();
        if (detail) lastStderr = detail;
        if (/tela:|error/i.test(detail)) lastErrorStderr = detail;
      }
      const progress = trackProgress(line);
      if (!progress) return;
      emit({ type: 'progress', data: progress });
    }, data => emit({ type: 'preview', data }));
    if (result.code !== 0) {
      const detail = lastErrorStderr || lastStderr;
      const message = `Tela exited with ${result.code ?? result.exitSignal}`;
      throw new Error(detail ? `${message}: ${detail}`.slice(0, 240).trimEnd() : message);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function runRender(
  config: Config, job: JobRecord, signal: AbortSignal, emit: (event: RunnerEvent) => void,
): Promise<void> {
  const { engineMode } = await engineState(config);
  if (await writableStoragePath(job.outputPath, config) !== job.outputPath) {
    throw new Error('The render output path changed after queueing');
  }
  await mkdir(dirname(job.outputPath), { recursive: true });
  const log: LineListener = (line, stream) => emit({ type: 'log', data: { line, stream } });
  if (engineMode === 'mock') {
    await runMock(job, signal, emit, log);
  } else {
    const models = await scanModels(config.modelsDir);
    const isImage = job.request.mode === 'H3-Image' || job.request.mode === 'Upscale';
    const defaults = isImage ? models.defaults.image : models.defaults.video;
    const candidates = models.checkpoints.filter(model => model.group === 'video');
    const mode = job.request.mode.toLowerCase();
    const modeCheckpoint = isImage ? undefined : candidates.find(model => model.displayName.toLowerCase().includes(mode));
    const request = {
      ...job.request,
      checkpoint: job.request.checkpoint ?? modeCheckpoint?.absPath ?? defaults.checkpoint,
      textEncoder: job.request.textEncoder ?? defaults.textEncoder,
      videoVae: job.request.videoVae ?? defaults.videoVae,
      audioVae: job.request.audioVae ?? defaults.audioVae,
      imageVae: job.request.imageVae ?? defaults.imageVae,
      upscaler: job.request.upscaler ? await resolveUpscalerAssets(config.modelsDir, job.request.upscaler) : undefined,
    };
    const effectiveModelsDir = await ensureTelaModelsBridge(config.modelsDir);
    const outcome = config.residentEngine && canUseResidentServe(request)
      ? await serveManager.runVideoRender(request, config, effectiveModelsDir, job.outputPath, signal, emit, log)
      : 'fallback-cli';
    if (outcome === 'fallback-cli') {
      if (serveManager.isManagedRunning()) {
        const released = await serveManager.free(config).catch(() => undefined);
        if (!released?.ok) await serveManager.stop();
        log('[serve] Released resident VRAM before CLI render', 'stdout');
      }
      await runCliRender(request, config, effectiveModelsDir, job, signal, emit, log);
    }
  }
  const output = await stat(job.outputPath);
  if (!output.isFile() || !output.size) throw new Error('The renderer did not produce an output file');
}

export function parseDoctorText(text: string): Record<string, unknown> {
  const gpuMatch = text.match(/\bgpu\s+(.+?)\s+\((sm_\d+)\)\s*\|[^|]*\|\s*(\S+)/i);
  if (!gpuMatch?.[1] || !gpuMatch[2] || !gpuMatch[3]) return { raw: text };
  return {
    gpu: {
      ok: gpuMatch[3].toLowerCase() === 'supported',
      name: gpuMatch[1].trim(),
      architecture: gpuMatch[2],
      support: gpuMatch[3],
    },
    raw: text,
  };
}

export async function runDoctor(config: Config): Promise<DoctorResponse> {
  const [models, { engineMode }] = await Promise.all([scanModels(config.modelsDir), engineState(config)]);
  const modelCounts = {
    checkpoints: 0, textEncoders: 0, videoVaes: 0, audioVaes: 0, imageVaes: 0, loras: 0,
  };
  for (const category of modelCategories) modelCounts[category] = models[category].length;
  const summary = { engineMode, modelCounts, warnings: models.warnings };
  if (engineMode === 'mock') {
    const checkTool = (command: string) => capture(command, ['-version']).then(result => result.code === 0, () => false);
    const [ffmpeg, ffprobe] = await Promise.all([checkTool('ffmpeg'), checkTool('ffprobe')]);
    return {
      ...summary, ok: ffmpeg,
      diagnostics: {
        abi_version: 5,
        gpu: { ok: true, name: 'NVIDIA GeForce RTX 5060 Ti', cc: 120, architecture: 'sm_120', vram_total_mb: 16384, support: 'supported' },
        media: { ffmpeg, ffprobe },
      },
    };
  }
  try {
    const effectiveModelsDir = await ensureTelaModelsBridge(config.modelsDir);
    const result = await capture(config.telaPath, ['doctor', '--json', '--models', effectiveModelsDir]);
    try {
      const diagnostics: unknown = JSON.parse(result.stdout);
      return { ...summary, ok: isObject(diagnostics) && typeof diagnostics.ok === 'boolean' ? diagnostics.ok : result.code === 0, diagnostics };
    } catch (jsonError) {
      const fallback = await capture(config.telaPath, ['doctor', '--models', effectiveModelsDir]);
      if (fallback.code === 0) {
        const text = fallback.stdout || fallback.stderr;
        return { ...summary, ok: true, diagnostics: parseDoctorText(text) };
      }
      throw jsonError;
    }
  } catch (error) {
    return { ...summary, ok: false, diagnostics: null, error: errorMessage(error) };
  }
}

function serveRequest(config: Config, path: '/health' | '/free', method: 'GET' | 'POST'): Promise<Response> {
  return fetch(`http://127.0.0.1:${config.servePort}${path}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(method === 'GET' ? 1000 : 15_000),
  });
}

export async function isServeRunning(config: Config): Promise<boolean> {
  try {
    const response = await serveRequest(config, '/health', 'GET');
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

export async function freeVram(config: Config) {
  if (serveManager.isManagedRunning()) {
    const result = await serveManager.free(config);
    return { ...result, freedAt: result.ok ? new Date().toISOString() : null };
  }
  const { engineMode } = await engineState(config);
  const done = (message: string) => ({ ok: true, freedAt: new Date().toISOString(), message });
  if (engineMode === 'mock') return done('Mock VRAM released');
  if (!(await isServeRunning(config))) return done('Tela is idle');
  try {
    const response = await serveRequest(config, '/free', 'POST');
    const result: unknown = await response.json().catch(() => undefined);
    if (!response.ok || (isObject(result) && result.ok === false)) throw new Error(`Tela /free failed (HTTP ${response.status})`);
    return done('Tela VRAM released');
  } catch (error) {
    return { ok: false, freedAt: null, message: errorMessage(error) };
  }
}
