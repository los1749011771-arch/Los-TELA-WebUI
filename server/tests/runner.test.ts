import { describe, expect, it } from 'vitest';
import { buildShotsJson, createProgressTracker, parseDoctorText, parseProgress } from '../src/runner.js';
import type { RenderRequest } from '../src/types.js';

const baseRequest: RenderRequest = {
  mode: 'Ref2VA', prompt: '', width: 640, height: 384, frames: 22,
};

describe('buildShotsJson', () => {
  it('keeps every ref on the first and unchained shots, but only audio on chained shots', () => {
    const refs = [
      { absPath: 'first.png', kind: 'image' as const },
      { absPath: 'guide.mp4', kind: 'video' as const, size: '640x384' },
      { absPath: 'sound.wav', kind: 'audio' as const },
      { absPath: 'fallback.mp3' },
    ];
    expect(buildShotsJson({ ...baseRequest, refs, shots: [
      { prompt: 'one', chain: true }, { prompt: 'two', chain: false }, { prompt: 'three', chain: true },
    ] })).toEqual([
      { prompt: 'one', chain: true, ref: ['first.png', 'guide.mp4:640x384', 'sound.wav', 'fallback.mp3'] },
      { prompt: 'two', chain: false, ref: ['first.png', 'guide.mp4:640x384', 'sound.wav', 'fallback.mp3'] },
      { prompt: 'three', chain: true, ref: ['sound.wav', 'fallback.mp3'] },
    ]);
  });

  it('omits ref from a chained shot when all references are visual', () => {
    expect(buildShotsJson({
      ...baseRequest,
      refs: [{ absPath: 'first.png' }, { absPath: 'guide.mp4', kind: 'video' }],
      shots: [{ prompt: 'one' }, { prompt: 'two', chain: true }],
    })).toEqual([
      { prompt: 'one', ref: ['first.png', 'guide.mp4'] },
      { prompt: 'two', chain: true },
    ]);
  });

  it('propagates plain and sized references into every shot', () => {
    const refs = [{ absPath: 'C:\\media\\first.png' }, { absPath: 'C:\\media\\second.png', size: '640x384' }];
    expect(buildShotsJson({ ...baseRequest, refs, shots: [{ prompt: 'one' }, { prompt: 'two' }] })).toEqual([
      { prompt: 'one', ref: ['C:\\media\\first.png', 'C:\\media\\second.png:640x384'] },
      { prompt: 'two', ref: ['C:\\media\\first.png', 'C:\\media\\second.png:640x384'] },
    ]);
  });

  it.each([undefined, []])('omits ref when refs is %s', refs => {
    expect(buildShotsJson({ ...baseRequest, refs, shots: [{ prompt: 'one' }] })).toEqual([{ prompt: 'one' }]);
  });

  it('preserves optional shot fields, including zero and false', () => {
    expect(buildShotsJson({
      ...baseRequest,
      shots: [{ prompt: 'one', promptNeg: 'avoid blur', frames: 22, seed: 0, cfg: 0, chain: false }],
    })).toEqual([{
      prompt: 'one', prompt_neg: 'avoid blur', frames: 22, seed: 0, cfg: 0, chain: false,
    }]);
  });
});

describe('parseProgress', () => {
  it.each([
    [1, 8, 30],
    [3, 5, 63],
    [4, 8, 90],
  ])('maps window %i and step %i to %i% overall', (window, step, progress) => {
    expect(parseProgress(`window_step window=${window}/4 step=${step}/8`)).toEqual({
      progress, step, total: 8, window, totalWindows: 4,
      stage: `Window ${window}/4 · Step ${step}/8`,
    });
  });

  it.each(['step=3/8', '[dit-step 3/8] Sampling'])('maps single-window telemetry %s', line => {
    expect(parseProgress(line)).toEqual({ progress: 40, step: 3, total: 8, stage: 'Step 3/8' });
  });

  it.each([
    ['sfumato - tela', 4, 'Loading model'],
    ['dit_load', 4, 'Loading model'],
    ['text_encoder', 7, 'Encoding prompt'],
    ['text_weights', 7, 'Encoding prompt'],
    ['evicted text_encoder', 10, 'Preparing diffusion'],
    ['dit_stream', 10, 'Preparing diffusion'],
    ['vae-decode', 93, 'Decoding output'],
    ['video_vae', 93, 'Decoding output'],
    ['mux', 97, 'Writing output'],
  ])('maps lifecycle telemetry %s', (line, progress, stage) => {
    expect(parseProgress(line)).toEqual({ progress, stage });
  });

  it.each(['window_step window=0/4 step=8/8', 'window_step window=2/1 step=8/8', 'step=3/0', 'GPU 99%'])(
    'ignores invalid or unrelated progress in %s', line => expect(parseProgress(line)).toBeUndefined(),
  );
});

describe('createProgressTracker', () => {
  it.each([undefined, 1])('preserves single-shot monotonic and windowed progress with %s shots', totalShots => {
    const track = createProgressTracker(totalShots);
    expect(track('encode')).toEqual({ progress: 7, stage: 'Encoding prompt' });
    expect(track('step 1/8')).toEqual({ progress: 20, step: 1, total: 8, stage: 'Step 1/8' });
    expect(track('decode')).toEqual({ progress: 93, stage: 'Decoding output' });
    expect(track('encode')).toBeUndefined();

    const windowed = createProgressTracker(totalShots);
    expect(windowed('window_step window=1/2 step=3/8')).toEqual({
      progress: 25, step: 3, total: 8, window: 1, totalWindows: 2,
      stage: 'Window 1/2 · Step 3/8',
    });
    expect(windowed('step 8/8')).toBeUndefined();
    expect(windowed('window_step window=2/2 step=8/8')).toEqual({
      progress: 90, step: 8, total: 8, window: 2, totalWindows: 2,
      stage: 'Window 2/2 · Step 8/8',
    });
  });

  it('resets progress and windowed state between two shots, then reports concatenation', () => {
    const track = createProgressTracker(2);
    expect(track('encode')).toEqual({ progress: 7, stage: 'Encoding prompt', shot: 1, totalShots: 2 });
    expect(track('step 1/8')).toEqual({ progress: 20, step: 1, total: 8, stage: 'Step 1/8', shot: 1, totalShots: 2 });
    expect(track('decode')).toEqual({ progress: 93, stage: 'Decoding output', shot: 1, totalShots: 2 });
    expect(track('shot i=1/2 frames=362')).toEqual({ progress: 0, shot: 2, totalShots: 2, stage: 'Starting shot' });
    expect(track('encode')).toEqual({ progress: 7, stage: 'Encoding prompt', shot: 2, totalShots: 2 });
    expect(track('step 1/8')).toEqual({ progress: 20, step: 1, total: 8, stage: 'Step 1/8', shot: 2, totalShots: 2 });
    expect(track('decode')).toEqual({ progress: 93, stage: 'Decoding output', shot: 2, totalShots: 2 });
    expect(track('shot i=2/2 frames=243')).toEqual({ progress: 97, shot: 2, totalShots: 2, stage: 'Concatenating shots' });
  });

  it('accepts single-window steps after a windowed previous shot', () => {
    const track = createProgressTracker(2);
    expect(track('window_step window=1/2 step=3/8')?.shot).toBe(1);
    expect(track('step 8/8')).toBeUndefined();
    expect(track('shot i=1/2 frames=362')?.progress).toBe(0);
    expect(track('step 1/8')).toEqual({
      progress: 20, step: 1, total: 8, stage: 'Step 1/8', shot: 2, totalShots: 2,
    });
  });
});

describe('parseDoctorText', () => {
  it('extracts GPU name and architecture from tela v0.5.18 text doctor output', () => {
    const sample = '  .:=#  sfumato - tela doctor  v0.5.18 (abi v5)\n  .:=#  gpu         RTX 5060 Ti (sm_120) | 14.0 GB / 15.9 GB free | supported\n';
    expect(parseDoctorText(sample)).toEqual({
      gpu: { ok: true, name: 'RTX 5060 Ti', architecture: 'sm_120', support: 'supported' },
      raw: sample,
    });
  });
});
