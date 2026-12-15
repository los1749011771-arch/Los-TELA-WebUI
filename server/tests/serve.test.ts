import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigStore, defaultConfig, InputError } from '../src/config.js';
import { buildServeArgs, buildServeVideoPayload, canUseResidentServe, computeServeFingerprint, resolveServeVideoPayload, serveManager } from '../src/serve.js';
import type { RenderRequest } from '../src/types.js';

const base: RenderRequest = { mode: 'T2VA', prompt: 'scene', width: 640, height: 384, frames: 22 };
const models = resolve('models');
const ref = resolve('ref.png');
const adapter = resolve('adapter.safetensors');
const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));

describe('resident request mapping', () => {
  it.each<Partial<RenderRequest>>([
    {}, { mode: 'FL2VA', firstFrame: ref }, { mode: 'Ref2VA', refs: [{ absPath: ref }] },
    { audio: 'none' }, { audio: 'forced' }, { audio: 'generate' },
  ])('accepts supported video inputs %j', patch => expect(canUseResidentServe({ ...base, ...patch })).toBe(true));

  it.each<Partial<RenderRequest>>([
    { mode: 'H3-Image' }, { mode: 'Upscale', upscaleInput: ref, upscaler: { model: 'relayvsr' } },
    { upscaler: { model: 'relayvsr' } }, { swigluQuant: 'off' }, { knots: '1,0.5,0' },
    { shots: [{ prompt: 'scene' }] }, { refmods: [{ absPath: adapter }] },
    { canvas: ref }, { mask: { absPath: ref } }, { facefix: true }, { denoise: 0 },
    { diffDiffusion: 'off' }, { audio: resolve('input.wav') }, { refs: [{ absPath: ref, size: '640x384' }] },
  ])('falls back for %j', patch => expect(canUseResidentServe({ ...base, ...patch })).toBe(false));

  it('encodes local reference files as base64 data URIs for HTTP /v1/videos', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tela-datauri-'));
    try {
      const png = join(directory, 'frame.png');
      const wav = join(directory, 'voice.wav');
      await writeFile(png, 'pngbytes');
      await writeFile(wav, 'wavbytes');
      const payload = await resolveServeVideoPayload({
        ...base,
        mode: 'Ref2VA',
        firstFrame: png,
        refs: [{ absPath: png }, { absPath: wav }],
      });
      expect(payload.first_frame).toBe(`data:image/png;base64,${Buffer.from('pngbytes').toString('base64')}`);
      expect(payload.refs).toEqual([
        `data:image/png;base64,${Buffer.from('pngbytes').toString('base64')}`,
        `data:audio/wav;base64,${Buffer.from('wavbytes').toString('base64')}`,
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('fingerprints startup options independently of video inputs', () => {
    const fingerprint = (patch: Partial<RenderRequest>, config = defaultConfig) =>
      computeServeFingerprint({ ...base, ...patch }, config, models);
    const changes: Partial<RenderRequest>[] = [{ checkpoint: ref }, { quant: 'nvfp4' }, { loras: [{ absPath: adapter }] }];
    for (const patch of changes) {
      expect(fingerprint(patch)).not.toBe(fingerprint({}));
    }
    expect(fingerprint({}, { ...defaultConfig, servePort: 1234 })).not.toBe(fingerprint({}));
    expect(fingerprint({ quant: 'dit=nvfp4' })).toBe(fingerprint({ quant: 'nvfp4' }));
    expect(fingerprint({ prompt: 'new', negativePrompt: 'fog', seed: 7, steps: 3, cfg: 1, sampler: 'euler',
      refs: [{ absPath: ref }], width: 320, height: 320, frames: 39, crf: 12, pixFmt: 'yuv444p',
      audio: 'none', firstFrame: ref, lastFrame: ref, windowFrames: 22, windowOverlap: 5 })).toBe(fingerprint({}));
  });

  it('builds startup arguments with the shared LoRA and quantization rules', () => {
    const args = (patch: Partial<RenderRequest>) => buildServeArgs({ ...base, ...patch }, defaultConfig, models);
    expect(args({ quant: 'auto' })).toEqual(['serve', '--models', models, '--listen', '127.0.0.1:' + defaultConfig.servePort,
      '--vram-budget', defaultConfig.defaultVramBudget, '--lora', 'none']);
    expect(args({ quant: 'dit=nvfp4a8', loras: [{ absPath: adapter }, { absPath: adapter, mode: 'branch' },
      { absPath: adapter, strength: 0, mode: 'fold' }] }).slice(7)).toEqual([
      '--quant', 'dit=nvfp4a8', '--lora', adapter, '--lora', adapter + ':1:branch', '--lora', adapter + ':0:fold',
    ]);
    for (const quant of ['w4a4', 'dit=w4a4', 'vae-video-dec=int4']) {
      expect(() => args({ quant } as Partial<RenderRequest>)).toThrow(InputError);
    }
  });

  it('binds decoder quantization to the resident process lifetime', () => {
    const args = (patch: Partial<RenderRequest>) => buildServeArgs({ ...base, ...patch }, defaultConfig, models);
    const fingerprint = (patch: Partial<RenderRequest>) => computeServeFingerprint({ ...base, ...patch }, defaultConfig, models);
    for (const vaeVideoDecQuant of ['int8', 'int8:bf16'] as const) {
      expect(args({ vaeVideoDecQuant })).toContain(`vae-video-dec=${vaeVideoDecQuant}`);
      expect(fingerprint({ vaeVideoDecQuant })).not.toBe(fingerprint({}));
    }
    expect(fingerprint({ vaeVideoDecQuant: 'int8' })).not.toBe(fingerprint({ vaeVideoDecQuant: 'int8:bf16' }));
    expect(fingerprint({ vaeVideoDecQuant: 'auto' })).toBe(fingerprint({}));
    expect(args({ vaeVideoDecQuant: 'auto' })).toEqual(args({}));
    // @ts-expect-error Exercise the runtime guard for untyped callers.
    expect(() => args({ vaeVideoDecQuant: 'int4' })).toThrow(InputError);
  });

  it('sends only supported video fields and preserves explicit zeroes', () => {
    expect(buildServeVideoPayload({ ...base, negativePrompt: 'fog', seed: 0, crf: 0, cfg: 0,
      steps: 4, sampler: 'lcm', audio: 'none', pixFmt: 'yuv420p', windowFrames: 22, windowOverlap: 0,
      firstFrame: ref, lastFrame: ref, refs: [{ absPath: ref }, { absPath: ref, size: '1mp' }],
      shots: [{ prompt: 'shot' }], refmods: [{ absPath: adapter }], canvas: ref, mask: { absPath: ref },
      facefix: true, denoise: 0, diffDiffusion: 'on',
    })).toEqual({ prompt: 'scene', negative_prompt: 'fog', width: 640, height: 384, frames: 22,
      seed: 0, crf: 0, cfg: 0, steps: 4, sampler: 'lcm', audio: 'none', pix_fmt: 'yuv420p',
      window_frames: 22, window_overlap: 0, first_frame: ref, last_frame: ref, refs: [ref, ref + ':1mp'] });
    expect(buildServeVideoPayload({ ...base, audio: ref })).toEqual({
      prompt: 'scene', width: 640, height: 384, frames: 22, seed: -1, crf: 18,
    });
  });
});

it('defaults residentEngine to true and persists only boolean updates', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tela-config-'));
  try {
    const store = await ConfigStore.open(directory);
    expect(store.get().residentEngine).toBe(true);
    await store.update({ residentEngine: false });
    await expect(store.update({ residentEngine: 'false' })).rejects.toThrow(InputError);
    expect((await ConfigStore.open(directory)).get().residentEngine).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('resident process lifecycle', () => {
  afterEach(async () => {
    await serveManager.stop();
    vi.unstubAllGlobals();
    spawn.mockReset();
  });

  it('leaves an external listener alone', async () => {
    const http = vi.fn(async () => Response.json({ ready: true }));
    vi.stubGlobal('fetch', http);
    const log = vi.fn();
    expect(await serveManager.runVideoRender(base, defaultConfig, models, '', new AbortController().signal, vi.fn(), log))
      .toBe('fallback-cli');
    expect(http).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('external tela serve'), 'stderr');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('reuses a warm process, streams content, and kills an in-progress job on cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tela-serve-'));
    const output = join(directory, 'result.mp4');
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null,
      kill: vi.fn(() => { child.emit('exit', null, 'SIGTERM'); child.emit('close'); }),
    });
    spawn.mockReturnValue(child);
    const abort = new AbortController();
    let cancel = false;
    const http = vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith('/health')) return Response.json({ ready: true }, { status: spawn.mock.calls.length ? 200 : 503 });
      if (url.endsWith('/v1/videos')) return Response.json({ id: 'render/1' });
      if (url.endsWith('/content')) return new Response('video bytes');
      if (!url.endsWith('/render%2F1')) throw new Error('Unexpected URL ' + url);
      if (options.method === 'DELETE') return new Response(null, { status: cancel ? 409 : 204 });
      return Response.json({ status: cancel ? 'in_progress' : 'completed', progress: cancel ? 10 : 100 });
    });
    vi.stubGlobal('fetch', http);
    try {
      for (const prompt of ['first', 'second']) {
        expect(await serveManager.runVideoRender({ ...base, prompt }, defaultConfig, models, output,
          abort.signal, vi.fn(), vi.fn())).toBe('completed');
      }
      expect(await readFile(output, 'utf8')).toBe('video bytes');
      expect(spawn).toHaveBeenCalledTimes(1);
      cancel = true;
      const reason = new Error('cancelled by user');
      await expect(serveManager.runVideoRender(base, defaultConfig, models, output, abort.signal,
        () => abort.abort(reason), vi.fn())).rejects.toBe(reason);
      expect(child.kill).toHaveBeenCalledOnce();
      expect(serveManager.isManagedRunning()).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
