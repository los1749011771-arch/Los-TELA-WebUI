import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureTelaModelsBridge } from './bridge.js';
import { errorMessage, isObject } from './config.js';
import { modelCategories, scanModels } from './scanner.js';
import { buildRenderArgs } from './tela-args.js';
import { writableStoragePath } from './storage.js';
import type { Config, DoctorResponse, JobRecord, SseEvent } from './types.js';

type RunnerEvent = Extract<SseEvent, { type: 'log' | 'progress' }>;
type LogStream = 'stdout' | 'stderr';
type LineListener = (line: string, stream: LogStream) => void;

interface ProcessResult {
  code: number | null;
  exitSignal: NodeJS.Signals | null;
}

function runProcess(command: string, args: string[], signal: AbortSignal, onLine: LineListener): Promise<ProcessResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    createInterface({ input: child.stdout }).on('line', line => onLine(line, 'stdout'));
    createInterface({ input: child.stderr }).on('line', line => onLine(line, 'stderr'));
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

export function parseProgress(line: string): Extract<RunnerEvent, { type: 'progress' }>['data'] | undefined {
  const step = line.match(/\b(?:dit[ _-]+)?step\s*[:=]?\s*(\d+)\s*(?:\/|of)\s*(\d+)/i);
  if (step) {
    const current = Number(step[1]);
    const total = Number(step[2]);
    if (total > 0 && current <= total) return { progress: Math.min(99, Math.round(current / total * 100)), step: current, total };
  }
  const percent = line.match(/\b(\d{1,3}(?:\.\d+)?)\s*%/);
  if (percent && Number(percent[1]) <= 100) return { progress: Math.min(99, Math.round(Number(percent[1]))) };
}

async function runMock(job: JobRecord, signal: AbortSignal, emit: (event: RunnerEvent) => void, log: LineListener): Promise<void> {
  const { width, height, frames, mode, steps = 8, crf = 18, pixFmt = 'yuv420p' } = job.request;
  const stage = async (line: string, progress: number, step?: number) => {
    signal.throwIfAborted();
    log(line, 'stdout');
    emit({ type: 'progress', data: { progress, step, total: step === undefined ? undefined : steps } });
    await delay(65, undefined, { signal });
  };
  await stage('[init] Mock render', 3);
  await stage('[text-encoder] Encoding prompt', 12);
  const updates = Math.min(steps, 24);
  for (let index = 0; index < updates; index++) {
    const step = updates === 1 ? 1 : 1 + Math.round(index * (steps - 1) / (updates - 1));
    await stage(`[dit-step ${step}/${steps}] Sampling`, 12 + Math.round(72 * step / steps), step);
  }
  await stage('[vae-decode] Decoding output', 91);
  await stage('[mux] Writing output', 96);
  const input = `testsrc2=size=${width}x${height}:rate=24`;
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-n', '-f', 'lavfi', '-i', input];
  if (mode === 'H3-Image') {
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
    const temporary = await mkdtemp(join(tmpdir(), 'tela-prompts-'));
    try {
      const promptFile = join(temporary, 'prompt.txt');
      const negativePromptFile = join(temporary, 'negative.txt');
      await writeFile(promptFile, job.request.prompt, 'utf8');
      if (job.request.negativePrompt) await writeFile(negativePromptFile, job.request.negativePrompt, 'utf8');
      const models = await scanModels(config.modelsDir);
      const isImage = job.request.mode === 'H3-Image';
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
      };
      const effectiveModelsDir = await ensureTelaModelsBridge(config.modelsDir);
      const args = buildRenderArgs(request, { ...config, modelsDir: effectiveModelsDir }, { outputPath: job.outputPath, promptFile, negativePromptFile });
      let lastStderr = '';
      let lastErrorStderr = '';
      const result = await runProcess(config.telaPath, args, signal, (line, stream) => {
        log(line, stream);
        if (stream === 'stderr') {
          const detail = line.trim();
          if (detail) lastStderr = detail;
          if (/tela:|error/i.test(detail)) lastErrorStderr = detail;
        }
        const progress = parseProgress(line);
        if (progress) emit({ type: 'progress', data: progress });
      });
      if (result.code !== 0) {
        const detail = lastErrorStderr || lastStderr;
        const message = `Tela exited with ${result.code ?? result.exitSignal}`;
        throw new Error(detail ? `${message}: ${detail}`.slice(0, 240).trimEnd() : message);
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  const output = await stat(job.outputPath);
  if (!output.isFile() || !output.size) throw new Error('The renderer did not produce an output file');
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
        abi_version: 2,
        gpu: { ok: true, name: 'NVIDIA GeForce RTX 5060 Ti', cc: 120, architecture: 'sm_120', vram_total_mb: 16384, support: 'supported' },
        media: { ffmpeg, ffprobe },
      },
    };
  }
  try {
    const effectiveModelsDir = await ensureTelaModelsBridge(config.modelsDir);
    const result = await capture(config.telaPath, ['doctor', '--json', '--models', effectiveModelsDir]);
    const diagnostics: unknown = JSON.parse(result.stdout);
    return { ...summary, ok: isObject(diagnostics) && typeof diagnostics.ok === 'boolean' ? diagnostics.ok : result.code === 0, diagnostics };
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
