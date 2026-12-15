import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultConfig, InputError } from '../src/config.js';
import { buildRenderArgs, validateRenderRequest } from '../src/tela-args.js';
import { samplers, type RenderRequest } from '../src/types.js';

const base: RenderRequest = {
  mode: 'T2VA', prompt: 'A "quoted" description\nwith a second line', width: 640, height: 384, frames: 22,
};
const files = {
  outputPath: resolve('out.mp4'), promptFile: resolve('prompt file.txt'), negativePromptFile: resolve('negative.txt'), shotsFile: resolve('shots.json'),
};
const image = resolve('first frame.png');
const audio = resolve('audio.wav');
const args = (patch: Record<string, unknown> = {}) => buildRenderArgs({ ...base, ...patch }, defaultConfig, files);

function values(argv: string[], flag: string): (string | undefined)[] {
  return argv.flatMap((value, index) => value === flag ? [argv[index + 1]] : []);
}

describe('render arguments', () => {
  it('uses prompt files and v0.5.8 flags with the configured VRAM default', () => {
    const argv = args({ negativePrompt: 'avoid noise' });
    expect(values(argv, '--prompt')).toEqual([`@${files.promptFile}`]);
    expect(values(argv, '--prompt-neg')).toEqual([`@${files.negativePromptFile}`]);
    expect(values(argv, '--preview')).toEqual(['on']);
    expect(values(argv, '--vram-budget')).toEqual(['16gb']);
    expect(values(argv, '--size')).toEqual(['640x384']);
    expect(argv).not.toContain(base.prompt);
  });

  it.each(samplers)('accepts and emits v0.5.8 sampler %s', sampler => {
    expect(validateRenderRequest({ ...base, sampler }).sampler).toBe(sampler);
    expect(values(args({ sampler }), '--sampler')).toEqual([sampler]);
  });

  it.each(['', 'unknown', 'dpmpp_2m_sde_extra', 'w4a4'])('rejects invalid sampler %j', sampler => {
    expect(() => validateRenderRequest({ ...base, sampler })).toThrow(/Invalid sampler/);
    expect(() => args({ sampler })).toThrow(/Invalid sampler/);
  });

  it.each([5, 22, 39, 56, 73, 90, 107, 124])('accepts aligned video frames %i', frames => {
    expect(values(args({ frames }), '--frames')).toEqual([String(frames)]);
  });

  it.each([0, 1, 4, 6, 21, 22.5, '22'])('rejects misaligned video frames %s', frames => {
    expect(() => args({ frames })).toThrow(/frames/);
  });

  it('requires one frame in H3-Image mode', () => {
    expect(values(args({ mode: 'H3-Image', frames: 1 }), '--frames')).toEqual(['1']);
    expect(() => args({ mode: 'H3-Image' })).toThrow(/one frame/);
  });

  it.each([{ width: 641 }, { height: 383 }, { width: 0 }, { height: -32 }, { width: '640' }])(
    'rejects invalid resolution %o', patch => {
      expect(() => args(patch)).toThrow(/width|height/i);
    },
  );

  it('enforces FL2VA and Ref2VA input constraints while allowing audio references', () => {
    const visual = { absPath: image, size: '640x384' };
    expect(() => args({ mode: 'FL2VA', firstFrame: image, refs: [visual] })).toThrow(/visual references/);
    expect(() => args({ mode: 'FL2VA', lastFrame: image })).toThrow(/firstFrame/);
    expect(() => args({ mode: 'Ref2VA', firstFrame: image, refs: [visual] })).toThrow(/first and last frames/i);
    expect(() => args({ mode: 'Ref2VA', refs: [{ absPath: audio }] })).toThrow(/visual reference/);
    expect(() => args({ refs: [visual] })).toThrow(/visual references/);
    expect(values(args({ mode: 'FL2VA', firstFrame: image, refs: [{ absPath: audio }] }), '--ref')).toEqual([audio]);
    expect(values(args({ mode: 'Ref2VA', refs: [visual] }), '--ref')).toEqual([`${image}:640x384`]);
    expect(() => args({ refs: [{ absPath: image, kind: 'audio' }] })).toThrow(/reference media type/);
  });

  it.each(['w4a4', 'dit=w4a4', 'vae-video-dec=int4', 'dit=auto'])('rejects unsafe or invalid quant %s', quant => {
    expect(() => args({ quant })).toThrow(/quant/);
  });

  it.each(['nvfp4', 'nvfp4a8', 'w4a8', 'int8', 'bf16'])('emits dit quant %s', quant => {
    expect(values(args({ quant }), '--quant')).toEqual([`dit=${quant}`]);
    expect(validateRenderRequest({ ...base, quant: `dit=${quant}` }).quant).toBe(quant);
  });

  it.each(['int8', 'int8:bf16'])('emits the supported video decoder quant %s', vaeVideoDecQuant => {
    expect(values(args({ quant: 'nvfp4', vaeVideoDecQuant }), '--quant'))
      .toEqual(['dit=nvfp4', `vae-video-dec=${vaeVideoDecQuant}`]);
  });

  it('omits automatic decoder quantization and rejects int4', () => {
    expect(values(args({ vaeVideoDecQuant: 'auto' }), '--quant')).toEqual([]);
    expect(() => validateRenderRequest({ ...base, vaeVideoDecQuant: 'int4' })).toThrow(InputError);
  });

  it('omits automatic quant and clears preset LoRAs when empty', () => {
    expect(values(args({ quant: 'auto', loras: [] }), '--quant')).toEqual([]);
    expect(values(args(), '--lora')).toEqual(['none']);
  });

  it('formats repeated LoRAs with absolute paths and optional strength and mode', () => {
    const first = resolve('LoRAs', 'one.safetensors');
    const second = resolve('LoRAs', 'two.safetensors');
    const third = resolve('LoRAs', 'third.safetensors');
    const argv = args({ loras: [{ absPath: first }, { absPath: second, strength: 0.45, mode: 'branch' }, { absPath: third, mode: 'ref' }] });
    expect(values(argv, '--lora')).toEqual([first, `${second}:0.45:branch`, `${third}:1:ref`]);
    expect(() => args({ loras: [{ absPath: 'relative.safetensors' }] })).toThrow(/absolute path/);
  });

  it('formats inpainting and FaceFix flags and rejects invalid combinations', () => {
    const argv = args({ canvas: image, mask: { absPath: image, invert: true, grow: 0, feather: 32 }, denoise: 0.5, diffDiffusion: 'on', facefix: true });
    expect(values(argv, '--canvas')).toEqual([image]);
    expect(values(argv, '--mask')).toEqual([`${image}:invert:grow=0:feather=32`]);
    expect(values(argv, '--denoise')).toEqual(['0.5']);
    expect(values(argv, '--diff-diffusion')).toEqual(['on']);
    expect(argv).toContain('--facefix');
    expect(() => args({ mask: { absPath: image } })).toThrow(/requires canvas/);
    expect(() => args({ facefix: true, canvas: image })).toThrow(/requires canvas and mask/);
    expect(() => args({ canvas: audio })).toThrow(/image or video/);
    expect(() => args({ mode: 'H3-Image', frames: 1, canvas: resolve('video.mp4') })).toThrow(/image/);
    expect(() => args({ canvas: image, mask: { absPath: image, grow: 513 } })).toThrow(/grow/);
  });

  it('validates storyboards and requires a shots file', () => {
    const shots = [{ prompt: 'First shot', frames: 22, seed: -1, cfg: 1.5, chain: false }];
    expect(values(args({ prompt: '', shots }), '--shots')).toEqual([`@${files.shotsFile}`]);
    expect(() => buildRenderArgs({ ...base, shots }, defaultConfig, { ...files, shotsFile: undefined })).toThrow(/shots file/);
    expect(() => args({ mode: 'H3-Image', frames: 1, shots })).toThrow(/does not support shots/);
    expect(() => args({ prompt: '', shots: [] })).toThrow(/Prompt is required/);
    expect(() => args({ shots: [{ prompt: ' ', frames: 22 }] })).toThrow(/Shot prompt/);
    expect(() => args({ shots: [{ prompt: 'one', frames: 23 }] })).toThrow(/17k/);
    expect(() => args({ shots: Array.from({ length: 33 }, () => ({ prompt: 'scene' })) })).toThrow(/at most 32/);
  });

  it('formats RefMods and permits Ref2VA with a RefMod or canvas', () => {
    const path = resolve('character.safetensors');
    expect(values(args({ mode: 'Ref2VA', refmods: [{ absPath: path }, { absPath: path, copies: 2 }] }), '--refmod')).toEqual([path, `${path}:1:2`]);
    expect(() => args({ mode: 'Ref2VA', canvas: image })).not.toThrow();
    expect(() => args({ refmods: [{ absPath: path, strength: 1.1 }] })).toThrow(/strength/);
    expect(() => args({ refmods: [{ absPath: resolve('bad.png') }] })).toThrow(/safetensors/);
  });

  it('supports res_2s sampler, chained upscaler, swigluQuant, and standalone Upscale mode', () => {
    const chained = args({
      sampler: 'res_2s',
      swigluQuant: 'off',
      upscaler: { model: 'relayvsr', scale: 2, quant: 'int8', detail: 0.8, interval: 15 },
    });
    expect(values(chained, '--sampler')).toEqual(['res_2s']);
    expect(values(chained, '--swiglu-quant')).toEqual(['off']);
    expect(values(chained, '--upscaler')).toEqual(['relayvsr:x2:quant=int8:detail=0.8:interval=15']);

    const videoIn = resolve('clip.mp4');
    const standalone = args({ mode: 'Upscale', prompt: '', upscaleInput: videoIn, upscaler: { model: 'seedvr2-7b', quant: 'bf16', colorFix: 'wavelet' } });
    expect(values(standalone, '-i')).toEqual([videoIn]);
    expect(values(standalone, '--upscaler')).toEqual(['seedvr2-7b:quant=bf16:color-fix=wavelet']);
    expect(standalone).not.toContain('--prompt');
    expect(() => args({ mode: 'Upscale', prompt: '', upscaleInput: audio, upscaler: { model: 'relayvsr' } })).toThrow(/image or video/);

    const customKnots = args({ steps: 20, knots: '1, 0.99, 0.975, 0' });
    expect(values(customKnots, '--knots')).toEqual(['1,0.99,0.975,0']);
    expect(customKnots).not.toContain('--steps');
    expect(() => args({ knots: '1, 0.5, 0.8, 0' })).toThrow(/strictly decreasing/);
    expect(() => args({ knots: '1, 0.5, 0.1' })).toThrow(/end with 0/);

    const storyboard = args({ prompt: 'Top-level prompt should be omitted', shots: [{ prompt: 'Shot one', frames: 22 }, { prompt: 'Shot two', frames: 39 }] });
    expect(values(storyboard, '--shots')).toEqual([`@${files.shotsFile}`]);
    expect(storyboard).not.toContain('--prompt');
  });
});
