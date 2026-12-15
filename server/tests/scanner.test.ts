import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveUpscalerAssets, scanModels } from '../src/scanner.js';

let base: string;
beforeEach(async () => { base = await mkdtemp(join(tmpdir(), 'tela-scanner-')); });
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

async function fixture(displayName: string): Promise<string> {
  const file = join(base, ...displayName.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, 'weights');
  return file;
}

describe('scanModels', () => {
  it('reads only the whitelisted roots, recursively', async () => {
    const accepted = [
      'loras/MiniMaxH3/nested/character.safetensors',
      'loras/Pika_H3/motion.safetensors',
      'loras/H3-IMAGE/look.safetensors',
    ];
    const paths = await Promise.all(accepted.map(fixture));
    await Promise.all([
      'loras/Krea2/other.safetensors', 'loras/Krea2-风格/other.safetensors',
      'loras/Z-Image/other.safetensors', 'loras/Qwen-Image-2.1/other.safetensors',
      'loras/MOSS-IMAGE/other.safetensors', 'loras/RelayVSR/other.safetensors',
      'loras/unlisted/MiniMaxH3/other.safetensors',
      'loras/MiniMaxH3/ignored.bin', 'loras/loose.safetensors',
      'diffusion_models/unlisted/other.safetensors', 'vae/unlisted/audio_vae.safetensors',
    ].map(fixture));
    const result = await scanModels(base);
    expect(result.loras.map(asset => asset.displayName).sort()).toEqual(accepted.sort());
    expect(result.loras.map(asset => asset.absPath).sort()).toEqual(paths.sort());
    expect(result.loras.every(asset => isAbsolute(asset.absPath) && asset.sizeBytes === 7 &&
      asset.category === 'loras')).toBe(true);
    expect(result.loras.find(asset => asset.displayName.includes('H3-IMAGE'))?.group).toBe('image');
    expect(result.checkpoints).toEqual([]);
    expect(result.audioVaes).toEqual([]);
  });

  it('classifies checkpoints, compatible text encoders and VAEs, then chooses defaults by mode family', async () => {
    const checkpoint = await fixture('diffusion_models/minimax_h3/nested/model_NVFP4.safetensors');
    const imageCheckpoint = await fixture('diffusion_models/H3-IMAGE/image_bf16.safetensors');
    const imageVae = await fixture('vae/H3-IMAGE/deep/h3_image_vae.safetensors');
    const audioVae = await fixture('vae/minimax/deep/audio_vae.safetensors');
    const videoVae = await fixture('vae/minimax/deep/video_vae.safetensors');
    const videoText = await fixture('text_encoders/deep/minimax_h3.safetensors');
    const imageText = await fixture('text_encoders/deep/Qwen3VL.safetensors');
    await fixture('text_encoders/deep/unrelated.safetensors');
    await fixture('diffusion_models/minimax_h3/model_bf16.safetensors');
    const result = await scanModels(base);
    expect(result.textEncoders).toHaveLength(2);
    expect(result.defaults.video).toEqual({ checkpoint, audioVae, videoVae, textEncoder: videoText });
    expect(result.defaults.image).toEqual({ checkpoint: imageCheckpoint, imageVae, textEncoder: imageText });
  });

  it('does not traverse links into unlisted LoRA directories', async () => {
    const file = await fixture('loras/unlisted/outside.safetensors');
    await symlink(dirname(file), join(base, 'loras', 'MiniMaxH3'), 'junction');
    const result = await scanModels(base);
    expect(result.loras).toEqual([]);
  });

  it('scans only MiniMax H3 safetensors directly in the flat model directories', async () => {
    const paths = await Promise.all([
      'diffusion_models/MiniMaxH3_ref2va.safetensors',
      'diffusion_models/minimax-h3-image-int4.safetensors',
      'vae/minimax_h3_video_vae_int8_convrot.safetensors',
      'vae/MiniMax-H3_audio_vae.safetensors',
      'vae/minimax_h3_image_vae.safetensors',
    ].map(fixture));
    await Promise.all([
      ...['Krea2', 'Z-Image', 'Qwen-Image-2.1', 'MOSS-IMAGE', 'RelayVSR'].flatMap(name =>
        [`diffusion_models/${name}.safetensors`, `vae/${name}_video_vae.safetensors`]),
      'diffusion_models/unlisted/minimax_h3.safetensors',
      'vae/unlisted/minimax_h3_video_vae.safetensors',
      'diffusion_models/minimax_h3.bin',
      'loras/minimax_h3.safetensors',
    ].map(fixture));
    const result = await scanModels(base);
    expect(result.checkpoints.map(asset => asset.absPath).sort()).toEqual(paths.slice(0, 2).sort());
    expect(result.videoVaes.map(asset => asset.absPath)).toEqual([paths[2]]);
    expect(result.audioVaes.map(asset => asset.absPath)).toEqual([paths[3]]);
    expect(result.imageVaes.map(asset => asset.absPath)).toEqual([paths[4]]);
    expect(result.defaults.image.checkpoint).toBe(paths[1]);
    expect(result.defaults.image.imageVae).toBe(paths[4]);
    expect(result.loras).toEqual([]);
  });

  it('prefers the NVFP4 text encoder within each model family', async () => {
    await fixture('text_encoders/aaa_minimax-h3.safetensors');
    const image = await fixture('text_encoders/aaa_qwen3_vl.safetensors');
    const video = await fixture('text_encoders/minimax-h3_NVFP4.safetensors');
    expect((await scanModels(base)).defaults.image.textEncoder).toBe(image);
    const quantizedImage = await fixture('text_encoders/nvfp4_Qwen3-VL.safetensors');
    const { defaults } = await scanModels(base);
    expect(defaults.video.textEncoder).toBe(video);
    expect(defaults.image.textEncoder).toBe(quantizedImage);
  });

  it('reports an unavailable model directory', async () => {
    const result = await scanModels(join(base, 'missing'));
    expect(result.warnings).toHaveLength(1);
    expect(result.checkpoints).toEqual([]);
  });
});

describe('SeedVR2 asset discovery', () => {
  it('selects local FP16 3B weights and the matching VAE for the 2x preset', async () => {
    await fixture('SEEDVR2/seedvr2_ema_3b_fp8_e4m3fn.safetensors');
    const model = await fixture('SEEDVR2/seedvr2_ema_3b_fp16.safetensors');
    const vae = await fixture('SEEDVR2/ema_vae_fp16.safetensors');

    expect(await resolveUpscalerAssets(base, { model: 'seedvr2' })).toEqual({ model, vae, scale: 2 });
    expect(await resolveUpscalerAssets(base, { model: 'seedvr2-7b' })).toEqual({ model: 'seedvr2-7b' });

    const model7b = await fixture('SEEDVR2/seedvr2_7b_sharp_fp16.safetensors');
    expect(await resolveUpscalerAssets(base, { model: 'seedvr2-7b' })).toEqual({ model: model7b, vae, scale: 2 });
  });

  it('still finds weights in the legacy directory and preserves explicit settings', async () => {
    const model = await fixture('diffusion_models/seedvr2_ema_3b_fp16.safetensors');
    const vae = await fixture('vae/custom.safetensors');
    expect(await resolveUpscalerAssets(base, { model: 'seedvr2', vae, scale: 3 })).toEqual({ model, vae, scale: 3 });
  });
});
