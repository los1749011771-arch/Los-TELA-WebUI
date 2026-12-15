import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { setTimeout as delay } from 'node:timers/promises';
import { errorMessage, isObject } from './config.js';
import { buildLoraArgs, normalizeQuant, validateVaeVideoDecQuant } from './tela-args.js';
import type { Config, RenderRequest, SseEvent } from './types.js';

const IDLE_FREE_MS = 60_000;
type Log = (line: string, stream: 'stdout' | 'stderr') => void;
type Emit = (event: Extract<SseEvent, { type: 'progress' }>) => void;

function isAudioMode(audio: string | undefined) {
  return audio === 'forced' || audio === 'generate' || audio === 'none';
}

export function canUseResidentServe(request: RenderRequest): boolean {
  return request.mode !== 'H3-Image' && request.mode !== 'Upscale' && !request.upscaler && !request.swigluQuant &&
    !request.knots && !request.shots?.length && !request.refmods?.length &&
    !request.canvas && !request.mask && !request.facefix && request.denoise === undefined &&
    request.diffDiffusion === undefined && !request.refs?.some(ref => ref.size) &&
    (request.audio === undefined || isAudioMode(request.audio));
}

export function computeServeFingerprint(request: RenderRequest, config: Config, effectiveModelsDir: string): string {
  return JSON.stringify({
    telaPath: config.telaPath, modelsDir: effectiveModelsDir, servePort: config.servePort,
    checkpoint: request.checkpoint ?? null, textEncoder: request.textEncoder ?? null,
    videoVae: request.videoVae ?? null, audioVae: request.audioVae ?? null, imageVae: request.imageVae ?? null,
    quant: request.quant && request.quant !== 'auto' ? normalizeQuant(request.quant) : null,
    vaeVideoDecQuant: request.vaeVideoDecQuant && request.vaeVideoDecQuant !== 'auto' ? request.vaeVideoDecQuant : null,
    spark: request.spark ?? null, stepCache: request.stepCache ?? null,
    vramBudget: request.vramBudget ?? config.defaultVramBudget,
    loras: (request.loras ?? []).map(l => ({ absPath: l.absPath, strength: l.strength ?? null, mode: l.mode ?? null })),
  });
}

export function buildServeArgs(request: RenderRequest, config: Config, effectiveModelsDir: string): string[] {
  const args = ['serve', '--models', effectiveModelsDir, '--listen', `127.0.0.1:${config.servePort}`,
    '--vram-budget', request.vramBudget ?? config.defaultVramBudget];
  const flags = { checkpoint: request.checkpoint, 'text-encoder': request.textEncoder, 'video-vae': request.videoVae,
    'audio-vae': request.audioVae, 'image-vae': request.imageVae, spark: request.spark, 'step-cache': request.stepCache };
  for (const [flag, value] of Object.entries(flags)) {
    if (value !== undefined) args.push('--' + flag, value);
  }
  if (request.quant && request.quant !== 'auto') args.push('--quant', 'dit=' + normalizeQuant(request.quant));
  if (request.vaeVideoDecQuant && request.vaeVideoDecQuant !== 'auto') {
    args.push('--quant', `vae-video-dec=${validateVaeVideoDecQuant(request.vaeVideoDecQuant)}`);
  }
  return [...args, ...buildLoraArgs(request.loras)];
}

export function buildServeVideoPayload(request: RenderRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    prompt: request.prompt, width: request.width, height: request.height, frames: request.frames,
    seed: request.seed ?? -1, crf: request.crf ?? 18,
  };
  const optional = {
    pix_fmt: request.pixFmt, sampler: request.sampler, steps: request.steps, cfg: request.cfg,
    window_frames: request.windowFrames, window_overlap: request.windowOverlap,
    first_frame: request.firstFrame, last_frame: request.lastFrame,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) payload[key] = value;
  }
  if (request.negativePrompt) payload.negative_prompt = request.negativePrompt;
  if (isAudioMode(request.audio)) payload.audio = request.audio;
  if (request.refs?.length) payload.refs = request.refs.map(ref => ref.size ? `${ref.absPath}:${ref.size}` : ref.absPath);
  return payload;
}

const mimeByExt: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.m4v': 'video/mp4',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/opus', '.aiff': 'audio/aiff',
};

async function fileToDataUri(absPath: string): Promise<string> {
  const mime = mimeByExt[extname(absPath).toLowerCase()] ?? 'application/octet-stream';
  const bytes = await readFile(absPath);
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

export async function resolveServeVideoPayload(request: RenderRequest): Promise<Record<string, unknown>> {
  const payload = buildServeVideoPayload(request);
  if (request.firstFrame) payload.first_frame = await fileToDataUri(request.firstFrame);
  if (request.lastFrame) payload.last_frame = await fileToDataUri(request.lastFrame);
  if (request.refs?.length) {
    payload.refs = await Promise.all(request.refs.map(ref => fileToDataUri(ref.absPath)));
  }
  return payload;
}

function detail(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value;
  if (isObject(value)) return detail(value.error ?? value.message, fallback);
  return fallback;
}

async function checked(url: string, options: RequestInit): Promise<Response> {
  const response = await fetch(url, { ...options, redirect: 'error' });
  if (response.ok) return response;
  const body = await response.text();
  let message: unknown = body;
  try { message = JSON.parse(body); } catch { /* Plain-text error response. */ }
  throw new Error(detail(message, `Tela serve returned HTTP ${response.status}`));
}

async function ready(base: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await checked(base + '/health', { signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) });
    const data: unknown = await response.json();
    return isObject(data) && data.ok !== false && data.ready === true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

interface Managed {
  child: ChildProcess;
  fingerprint: string;
  port: number;
  exited: AbortSignal;
  closed: Promise<void>;
}

class ServeManager {
  private managed?: Managed;
  private idleTimer?: NodeJS.Timeout;
  private activeLog?: Log;

  private clearIdle() {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  isManagedRunning(): boolean {
    const child = this.managed?.child;
    return !!child && !child.killed && child.exitCode === null && child.signalCode === null;
  }

  async free(config: Config): Promise<{ ok: boolean; message: string }> {
    this.clearIdle();
    const port = this.managed?.port ?? config.servePort;
    try {
      const response = await checked(`http://127.0.0.1:${port}/free`, { method: 'POST', signal: AbortSignal.timeout(15_000) });
      const data: unknown = await response.json().catch(() => undefined);
      if (isObject(data) && data.ok === false) throw new Error(detail(data, 'Tela /free failed'));
      return { ok: true, message: 'Tela VRAM released' };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  }

  async stop(): Promise<void> {
    this.clearIdle();
    const managed = this.managed;
    if (!managed) return;
    managed.child.kill();
    const timer = setTimeout(() => managed.child.kill('SIGKILL'), 2000).unref();
    try { await managed.closed; } finally { clearTimeout(timer); }
  }

  private start(config: Config, args: string[], fingerprint: string): Managed {
    const child = spawn(config.telaPath, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const exit = new AbortController();
    const recent: string[] = [];
    for (const stream of ['stdout', 'stderr'] as const) {
      createInterface({ input: child[stream] }).on('line', (line: string) => {
        if (stream === 'stderr') {
          recent.push(line);
          if (recent.length > 5) recent.shift();
        }
        this.activeLog?.(line, stream);
      });
    }
    child.on('error', error => exit.abort(error));
    child.once('exit', (code, signal) => exit.abort(new Error(`Tela serve exited (${code ?? signal}): ${recent.join('\n')}`)));
    const closed = new Promise<void>(resolve => child.once('close', () => {
      if (this.managed?.child === child) {
        this.managed = undefined;
        this.clearIdle();
      }
      resolve();
    }));
    return this.managed = { child, closed, fingerprint, exited: exit.signal, port: config.servePort };
  }

  async runVideoRender(request: RenderRequest, config: Config, effectiveModelsDir: string, outputPath: string,
    signal: AbortSignal, emit: Emit, log: Log): Promise<'completed' | 'fallback-cli'> {
    this.clearIdle();
    const fingerprint = computeServeFingerprint(request, config, effectiveModelsDir);
    const base = `http://127.0.0.1:${config.servePort}`;
    this.activeLog = log;
    let jobUrl: string | undefined;
    let submitting = false;
    try {
      signal.throwIfAborted();
      if (this.managed && (!this.isManagedRunning() || this.managed.fingerprint !== fingerprint || !await ready(base, signal))) {
        await this.stop();
      }
      let managed = this.managed;
      if (!managed) {
        const probe = await fetch(base + '/health', { redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) }).catch(() => undefined);
        await probe?.body?.cancel();
        signal.throwIfAborted();
        if (probe?.ok) {
          log(`[serve] Detected an external tela serve on port ${config.servePort}; falling back to CLI`, 'stderr');
          return 'fallback-cli';
        }
        managed = this.start(config, buildServeArgs(request, config, effectiveModelsDir), fingerprint);
        const startup = AbortSignal.any([signal, managed.exited, AbortSignal.timeout(120_000)]);
        try {
          while (!await ready(base, startup)) await delay(250, undefined, { signal: startup });
          startup.throwIfAborted();
        } catch (error) {
          await this.stop();
          throw startup.reason ?? error;
        }
      }
      const payload = await resolveServeVideoPayload(request);
      const active = AbortSignal.any([signal, managed.exited]);
      const timed = () => AbortSignal.any([active, AbortSignal.timeout(15_000)]);
      submitting = true;
      const response = await checked(base + '/v1/videos', { method: 'POST', signal: timed(),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const submission: unknown = await response.json();
      if (!isObject(submission) || typeof submission.id !== 'string' || !submission.id) throw new Error('Missing Tela serve video id');
      jobUrl = base + '/v1/videos/' + encodeURIComponent(submission.id);
      submitting = false;
      let progress = 0;
      for (;;) {
        const poll = await checked(jobUrl, { signal: timed() });
        const data: unknown = await poll.json();
        if (!isObject(data)) throw new Error('Invalid Tela serve video status');
        const stage = data.status;
        if (stage === 'failed') throw new Error(detail(data.error, 'Tela serve render failed'));
        if (stage !== 'completed' && stage !== 'queued' && stage !== 'in_progress') throw new Error('Unknown Tela serve video status');
        if (typeof data.progress === 'number' && Number.isFinite(data.progress)) {
          progress = Math.max(progress, Math.min(100, data.progress));
        }
        emit({ type: 'progress', data: { progress, stage } });
        if (stage === 'completed') break;
        await delay(1000, undefined, { signal: active });
      }
      const content = await checked(jobUrl + '/content', { signal: active });
      if (!content.body) throw new Error('Missing Tela serve video content');
      const stream = Readable.fromWeb(content.body as NodeReadableStream<Uint8Array>);
      await pipeline(stream, createWriteStream(outputPath), { signal: active });
      return 'completed';
    } catch (error) {
      // A lost submission response can leave an untracked render using VRAM.
      if (submitting) await this.stop();
      throw signal.reason ?? this.managed?.exited.reason ?? error;
    } finally {
      try {
        if (jobUrl && this.isManagedRunning()) {
          const deletion = await fetch(jobUrl, { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(15_000) });
          await deletion.body?.cancel();
          if (deletion.status === 409) await this.stop();
        }
      } catch {
        if (signal.aborted) await this.stop();
      } finally {
        this.activeLog = undefined;
        if (this.isManagedRunning()) {
          this.idleTimer = setTimeout(() => void this.free(config).catch(() => undefined), IDLE_FREE_MS).unref();
        }
      }
    }
  }
}

export const serveManager = new ServeManager();
