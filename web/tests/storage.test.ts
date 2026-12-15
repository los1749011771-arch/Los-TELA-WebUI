import { applyScene, currentScene, samplingSteps } from '../src/lib/presets';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { samplers, type UploadedMedia } from '../src/api/client';
import { MAX_SEED, seedControls, windowPresets } from '../src/lib/math';
import { clearWorkbenchState, loadWorkbenchState, saveWorkbenchState, type WorkbenchState } from '../src/lib/storage';

const key = 'tela-webui:workbench:v1';
const fallback: WorkbenchState = {
  draft: {
    mode: 'T2VA', prompt: '', negativePrompt: '', aspect: '16:9', mp: '0.92', frames: 124,
    sampler: 'lcm', steps: '8', cfg: '1', seed: '19', seedControl: 'randomize', audioMode: 'generate',
  },
  media: {},
  modelPicks: { video: {}, image: {} },
  loraPicks: { video: [], image: [] },
  refmodPicks: [],
  acceleration: { quant: 'auto', spark: 'off', stepCache: 'off', windowPreset: 'auto' },
};

const image: UploadedMedia = {
  id: 'img', filename: 'img.png', originalName: 'first frame.png',
  absPath: 'D:/tela/uploads/img.png', kind: 'image', sizeBytes: 1024, url: '/api/uploads/img.png',
};
const audio: UploadedMedia = {
  id: 'audio', filename: 'audio.wav',
  absPath: 'D:/tela/uploads/audio.wav', kind: 'audio', sizeBytes: 512, url: '/api/uploads/audio.wav',
};
const stylePath = 'D:/models/style.safetensors';

describe('workbench storage', () => {
  it('applies scene parameters, detects edits and restores an explicit custom choice', () => {
    const action = applyScene({ ...fallback, acceleration: { ...fallback.acceleration, spark: 'on' } }, 'action');
    expect(currentScene(fallback)).toBe('balanced');
    expect(action.draft).toMatchObject({ sampler: 'er_sde', cfg: '1', steps: '15', seed: '19' });
    expect(samplingSteps(action.draft)).toBe('15');
    expect(action.acceleration).toMatchObject({ spark: 'on', windowPreset: 'single', stepCache: 'off' });
    saveWorkbenchState(action);
    expect(currentScene(loadWorkbenchState(fallback))).toBe('action');
    expect(currentScene({ ...action, acceleration: { ...action.acceleration, stepCache: 'tea' } })).toBe('custom');
    const edited = { ...action.draft, knots: '1, 0.5, 0' };
    expect(samplingSteps(edited)).toBe('2');
    expect(currentScene({ ...action, draft: edited })).toBe('custom');
    saveWorkbenchState(applyScene(action, 'custom'));
    expect(currentScene(loadWorkbenchState(fallback))).toBe('custom');
    expect(applyScene(action, 'balanced').draft).toMatchObject({ knots: '', sampler: 'lcm', steps: '8' });
  });

  const entries = new Map<string, string>();

  beforeEach(() => {
    entries.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => entries.set(key, value),
      removeItem: (key: string) => entries.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('round-trips workbench inputs and uploads in every slot', () => {
    const state: WorkbenchState = {
      draft: {
        mode: 'Ref2VA', prompt: 'A scene\nwith movement', negativePrompt: 'blur', aspect: '9:16', mp: '0.75',
        frames: 73, sampler: 'euler', steps: '14', cfg: '2.5', seed: '42', seedControl: 'fixed', audioMode: 'custom',
        maskInvert: true, maskGrow: '12', maskFeather: '8', denoise: '0.45', diffDiffusion: 'on', facefix: true,
        shotsEnabled: true, shots: [
          { prompt: 'Close-up', frames: 39, seed: '-1', chain: false },
          { prompt: 'Wide shot', frames: 73, seed: '12', chain: true },
        ],
      },
      media: { refs: [image, audio], first: [image], last: [image], audio: [audio], image: [image], canvas: [image], mask: [image] },
      modelPicks: { video: { checkpoint: 'D:/models/video.safetensors', textEncoder: '' }, image: { imageVae: 'off' } },
      loraPicks: { video: [{ absPath: stylePath, strength: 5, mode: 'branch' }], image: [{ absPath: stylePath, strength: 0.75 }] },
      refmodPicks: [{ absPath: stylePath, strength: 0.8, copies: 2 }],
      acceleration: { quant: 'nvfp4a8', vramBudget: '12gb', spark: 'on', stepCache: 'tea', windowPreset: 'custom', windowFrames: 56, windowOverlap: 0 },
    };

    saveWorkbenchState(state);

    expect(entries.get(key)).toBeDefined();
    expect(loadWorkbenchState(fallback)).toStrictEqual(state);
  });

  it('restores a legacy multi-shot draft and keeps the first shot unchained', () => {
    entries.set(key, JSON.stringify({ draft: { prompt: 'Old prompt', frames: 124, shotsEnabled: true,
      shots: [
        { prompt: 'First', frames: 39, seed: '-1', chain: true },
        { prompt: 'Second', frames: 70, seed: '42', chain: true },
      ] } }));

    expect(loadWorkbenchState(fallback).draft).toMatchObject({
      shotsEnabled: true, shots: [
        { prompt: 'First', frames: 39, seed: '-1', chain: false },
        { prompt: 'Second', frames: 73, seed: '42', chain: true },
      ],
    });
  });

  it.each([
    { shots: [] },
    { shots: [{ prompt: 'Only shot', frames: 39, seed: '-1', chain: false }] },
  ])('normalizes a storyboard with fewer than two shots to single-shot mode', ({ shots }) => {
      entries.set(key, JSON.stringify({ draft: { prompt: 'Original', frames: 124, shotsEnabled: true, shots } }));

      expect(loadWorkbenchState(fallback).draft).toMatchObject({
        shotsEnabled: false, shots: [], prompt: shots[0]?.prompt ?? 'Original', frames: shots[0]?.frames ?? 124,
      });
  });

  it.each(seedControls)('persists the %s seed control', seedControl => {
    saveWorkbenchState({ ...fallback, draft: { ...fallback.draft, seed: '0', seedControl } });

    expect(loadWorkbenchState(fallback).draft).toMatchObject({ seed: '0', seedControl });
  });

  it.each(samplers)('persists the %s sampler', sampler => {
    saveWorkbenchState({ ...fallback, draft: { ...fallback.draft, sampler } });

    expect(loadWorkbenchState(fallback).draft.sampler).toBe(sampler);
  });

  it.each(['lcm', 'euler', 'piflow'])('restores legacy %s sampler drafts', sampler => {
    entries.set(key, JSON.stringify({ draft: { sampler } }));

    expect(loadWorkbenchState(fallback).draft.sampler).toBe(sampler);
  });

  it('uses the lcm fallback for a missing or invalid saved sampler', () => {
    entries.set(key, JSON.stringify({ draft: {} }));
    expect(loadWorkbenchState(fallback).draft.sampler).toBe('lcm');

    entries.set(key, JSON.stringify({ draft: { sampler: 'not_a_sampler' } }));
    expect(loadWorkbenchState(fallback).draft.sampler).toBe('lcm');
  });

  it.each(['-1', '', '1.5', String(MAX_SEED + 1)])('migrates invalid saved seed %j to a concrete seed', seed => {
    entries.set(key, JSON.stringify({ draft: { seed, seedControl: 'unknown' } }));

    expect(loadWorkbenchState(fallback).draft).toMatchObject({ seed: '19', seedControl: 'randomize' });
  });

  it.each(windowPresets)('persists the %s window preset', windowPreset => {
    const acceleration = { ...fallback.acceleration, windowPreset, windowOverlap: 0 };
    saveWorkbenchState({ ...fallback, acceleration });

    expect(loadWorkbenchState(fallback).acceleration).toStrictEqual(acceleration);
  });

  it('restores legacy window numbers as a custom preset', () => {
    entries.set(key, JSON.stringify({ acceleration: { windowOverlap: 0 } }));

    expect(loadWorkbenchState(fallback).acceleration).toMatchObject({ windowPreset: 'custom', windowOverlap: 0 });
  });

  it('falls back to auto for an invalid window preset', () => {
    entries.set(key, JSON.stringify({ acceleration: { windowPreset: 'unknown', windowFrames: 124 } }));

    expect(loadWorkbenchState(fallback).acceleration).toMatchObject({ windowPreset: 'auto', windowFrames: 124 });
  });

  it('ignores a saved LoRA strength above 5 while retaining the selection', () => {
    saveWorkbenchState({
      ...fallback,
      loraPicks: { video: [{ absPath: stylePath, strength: 5.01, mode: 'branch' }], image: [] },
    });

    expect(loadWorkbenchState(fallback).loraPicks.video).toStrictEqual([{ absPath: stylePath, mode: 'branch' }]);
  });

  it('keeps valid fields in partial storage and falls back for malformed fields', () => {
    entries.set(key, JSON.stringify({
      draft: { prompt: 'Recovered prompt', aspect: ['9:16'], seed: 'not a number', frames: 123 },
      media: { refs: [null, image, { ...audio, url: '//example.com/audio.wav' }], first: [audio], audio: [] },
      modelPicks: { video: { checkpoint: false, textEncoder: 'D:/models/encoder.safetensors' }, image: null },
      loraPicks: { video: [false, { absPath: stylePath, strength: '0.75', mode: 'wrong' }], image: 'invalid' },
      acceleration: { quant: 'w4a4', vramBudget: '12gb', windowFrames: -1 },
    }));

    expect(loadWorkbenchState(fallback)).toStrictEqual({
      draft: { ...fallback.draft, prompt: 'Recovered prompt' },
      media: { refs: [image], audio: [] },
      modelPicks: { video: { textEncoder: 'D:/models/encoder.safetensors' }, image: {} },
      loraPicks: { video: [{ absPath: stylePath }], image: [] },
      refmodPicks: [],
      acceleration: { ...fallback.acceleration, vramBudget: '12gb' },
    });
  });

  it('round-trips a 16.0 MP H3-Image draft', () => {
    const state: WorkbenchState = { ...fallback, draft: { ...fallback.draft, mode: 'H3-Image', mp: '16.0' } };

    saveWorkbenchState(state);

    expect(loadWorkbenchState(fallback)).toStrictEqual(state);
  });

  it.each(['T2VA', 'FL2VA', 'Ref2VA'] as const)('falls back for an image-only preset saved in %s', mode => {
    entries.set(key, JSON.stringify({ draft: { mode, mp: '16.0' } }));

    expect(loadWorkbenchState(fallback).draft).toMatchObject({ mode, mp: fallback.draft.mp });
  });

  it.each(['{', 'null', '[]', '42'])('falls back for unusable saved JSON (%s)', raw => {
    entries.set(key, raw);
    expect(loadWorkbenchState(fallback)).toEqual(fallback);
  });

  it('clears only the workbench key', () => {
    saveWorkbenchState(fallback);
    entries.set('other', 'keep');

    clearWorkbenchState();

    expect(entries.has(key)).toBe(false);
    expect(entries.get('other')).toBe('keep');
    expect(loadWorkbenchState(fallback)).toBe(fallback);
  });

  it('tolerates unavailable storage and a full quota', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadWorkbenchState(fallback)).toBe(fallback);
    expect(() => saveWorkbenchState(fallback)).not.toThrow();
    expect(() => clearWorkbenchState()).not.toThrow();

    vi.stubGlobal('localStorage', {
      setItem() { throw new DOMException('Full', 'QuotaExceededError'); },
    });
    expect(() => saveWorkbenchState(fallback)).not.toThrow();
  });
});
