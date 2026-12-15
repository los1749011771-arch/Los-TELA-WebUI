import { describe, expect, it } from 'vitest';
import {
  alignFrames, aspects, buildCliPreview, clampMegapixelsForMode, computeGridDimensions, formatRenderDuration,
  framesToSeconds, MAX_SEED, megapixels, megapixelsForMode, nextSeedAfterRender, resolveRenderSeed,
  resolveWindowPreset, secondsToAlignedFrames, windowPresets,
} from '../src/lib/math';
import type { RenderRequest } from '../src/api/client';

describe('render seeds', () => {
  const rng = () => 73;

  it.each([0, 42, MAX_SEED])('uses the valid seed %i', seed => {
    expect(resolveRenderSeed(String(seed), rng)).toBe(seed);
  });

  it.each(['', ' ', '-1', '1.5', '4x', '0x10', 'Infinity', String(MAX_SEED + 1)])('rolls a seed for invalid input %j', rawSeed => {
    expect(resolveRenderSeed(rawSeed, rng)).toBe(73);
  });

  it('advances the seed according to the selected mode', () => {
    expect(nextSeedAfterRender(42, 'fixed', rng)).toBe(42);
    expect(nextSeedAfterRender(42, 'increment', rng)).toBe(43);
    expect(nextSeedAfterRender(42, 'decrement', rng)).toBe(41);
    expect(nextSeedAfterRender(42, 'randomize', rng)).toBe(73);
  });

  it('wraps at both ends of the allowed range', () => {
    expect(nextSeedAfterRender(MAX_SEED, 'increment')).toBe(0);
    expect(nextSeedAfterRender(0, 'decrement')).toBe(MAX_SEED);
  });
});

describe('resolution', () => {
  it.each(['T2VA', 'FL2VA', 'Ref2VA'] as const)('caps %s presets at 2.0 MP', mode => {
    expect(megapixelsForMode(mode)).toEqual(['0.5', '0.75', '0.92', '1.0', '1.5', '2.0']);
    expect(clampMegapixelsForMode('16.0', mode)).toBe('2.0');
    expect(clampMegapixelsForMode('1.5', mode)).toBe('1.5');
    expect(clampMegapixelsForMode('invalid', mode)).toBe('0.92');
  });

  it('supports image presets through 16.0 MP', () => {
    expect(megapixelsForMode('H3-Image')).toEqual([
      '0.5', '0.75', '0.92', '1.0', '1.5', '2.0', '4.0', '6.0', '8.0', '12.0', '16.0',
    ]);
    expect(clampMegapixelsForMode('16.0', 'H3-Image')).toBe('16.0');
    expect(clampMegapixelsForMode('20.0', 'H3-Image')).toBe('0.92');
  });

  it('snaps each aspect and megapixel preset to the 32px grid', () => {
    for (const aspect of aspects) {
      for (const mp of megapixels) {
        const { width, height } = computeGridDimensions(aspect, Number(mp));
        expect(width).toBeGreaterThan(0);
        expect(height).toBeGreaterThan(0);
        expect(width % 32).toBe(0);
        expect(height % 32).toBe(0);
        if (aspect === '16:9' && mp === '2.0') {
          expect({ width, height }).toEqual({ width: 1920, height: 1088 });
          continue;
        }
        // Rounding to the nearest 32px can shift each dimension by up to 16px.
        const targetArea = Number(mp) * 1_000_000;
        expect(targetArea).toBeGreaterThanOrEqual((width - 16) * (height - 16));
        expect(targetArea).toBeLessThanOrEqual((width + 16) * (height + 16));
      }
    }
    expect(computeGridDimensions('16:9', 0.92)).toEqual({ width: 1280, height: 704 });
    expect(computeGridDimensions('16:9', 16.0)).toEqual({ width: 5344, height: 3008 });
  });
});

describe('frame cadence', () => {
  it('selects the nearest valid frame count', () => {
    expect([0, 13, 14, 30, 31, 120].map(n => alignFrames(n))).toEqual([5, 5, 22, 22, 39, 124]);
    expect(alignFrames(124, 'H3-Image')).toBe(1);
  });

  it('round-trips aligned durations and accepts a custom frame rate', () => {
    expect(secondsToAlignedFrames(framesToSeconds(107))).toBe(107);
    expect(secondsToAlignedFrames(5, 25)).toBe(124);
    expect(secondsToAlignedFrames(5, 24, 'H3-Image')).toBe(1);
  });
});

describe('render duration', () => {
  const start = '2026-12-05T00:00:00.000Z';

  it.each([
    [start, '0.0 秒'],
    ['2026-12-05T00:00:12.400Z', '12.4 秒'],
    ['2026-12-05T00:00:59.990Z', '60.0 秒'],
    ['2026-12-05T00:01:00.000Z', '1 分 00 秒'],
    ['2026-12-05T00:06:42.900Z', '6 分 42 秒'],
    ['2026-12-05T00:59:59.999Z', '59 分 59 秒'],
    ['2026-12-05T01:00:00.000Z', '1 小时 00 分 00 秒'],
    ['2026-12-05T02:03:04.000Z', '2 小时 03 分 04 秒'],
  ])('formats a finish at %s as %s', (finish, expected) => {
    expect(formatRenderDuration(start, finish)).toBe(expected);
  });

  it.each([
    [undefined, undefined],
    [undefined, start],
    [start, undefined],
    ['invalid', start],
    [start, 'invalid'],
    [start, '2026-12-04T23:59:59.999Z'],
  ])('omits the duration for %s to %s', (startedAt, finishedAt) => {
    expect(formatRenderDuration(startedAt, finishedAt)).toBeUndefined();
  });
});

describe('MultiDiffusion window presets', () => {
  it.each([
    { frames: 124, balancedFrames: undefined, smoothFrames: undefined, balancedWindows: 1, smoothWindows: 1, customWindows: 2 },
    { frames: 243, balancedFrames: 124, smoothFrames: 158, balancedWindows: 3, smoothWindows: 2, customWindows: 3 },
    { frames: 362, balancedFrames: 124, smoothFrames: 158, balancedWindows: 4, smoothWindows: 3, customWindows: 5 },
  ])('resolves all presets at $frames frames', ({ frames, balancedFrames, smoothFrames, balancedWindows, smoothWindows, customWindows }) => {
    expect(windowPresets.map(preset => resolveWindowPreset(preset, frames, 100, 20))).toStrictEqual([
      { windowFrames: undefined, windowOverlap: undefined, estimatedWindows: undefined, hint: '由引擎按显存自动决定' },
      {
        windowFrames: frames, windowOverlap: 0, estimatedWindows: 1,
        hint: frames === 362 ? '强制单窗防重复；>10 秒建议配 0.5–0.75 MP + Spark' : '单窗一次演完，不重复剧情',
      },
      {
        windowFrames: balancedFrames, windowOverlap: balancedFrames && 17, estimatedWindows: balancedWindows,
        hint: balancedFrames ? '适合单一连续动作/氛围长镜头' : '当前 ≤5 秒，自动单窗无需切分',
      },
      {
        windowFrames: smoothFrames, windowOverlap: smoothFrames && 34, estimatedWindows: smoothWindows,
        hint: smoothFrames ? '重叠约 1.4 秒，窗口更少、过渡更顺' : '当前 ≤6.6 秒，自动单窗无需切分',
      },
      { windowFrames: 100, windowOverlap: 20, estimatedWindows: customWindows, hint: '自定义分窗参数（留空为引擎自动）' },
    ]);
  });

  it('starts using smooth window flags beyond 158 frames', () => {
    expect(resolveWindowPreset('smooth', 158)).toMatchObject({ windowFrames: undefined, windowOverlap: undefined, estimatedWindows: 1 });
    expect(resolveWindowPreset('smooth', 175)).toMatchObject({ windowFrames: 158, windowOverlap: 34, estimatedWindows: 2 });
  });

  it.each([
    { windowFrames: undefined, overlap: 17, windows: undefined },
    { windowFrames: 0, overlap: 17, windows: 1 },
    { windowFrames: 362, overlap: 17, windows: 1 },
    { windowFrames: 124, overlap: undefined, windows: 3 },
    { windowFrames: 124, overlap: 200, windows: 239 },
  ])('estimates custom windows with $windowFrames frames and $overlap overlap', ({ windowFrames, overlap, windows }) => {
    expect(resolveWindowPreset('custom', 362, windowFrames, overlap)).toMatchObject({
      windowFrames, windowOverlap: overlap, estimatedWindows: windows,
    });
  });
});

describe('CLI preview', () => {
  const request: RenderRequest = { mode: 'T2VA', prompt: "It's a test", width: 1280, height: 704, frames: 124 };

  it('formats quantization, clearing LoRAs and preview defaults', () => {
    const preview = buildCliPreview({ ...request, quant: 'dit=nvfp4' });
    expect(preview).toContain("--prompt 'It''s a test'");
    expect(preview).toContain('--quant dit=nvfp4');
    expect(preview).toContain('--lora none');
    expect(preview).toContain('--vram-budget 16gb');
    expect(preview).toContain('--preview on');
    expect(buildCliPreview({ ...request, quant: 'auto' })).not.toContain('--quant');
  });

  it('formats absolute LoRA paths and image output', () => {
    const preview = buildCliPreview({
      ...request, mode: 'H3-Image', loras: [{ absPath: 'E:\\H3 Models\\style.safetensors', strength: 0.75, mode: 'ref' }],
    });
    expect(preview).toContain("--lora 'E:\\H3 Models\\style.safetensors:0.75:ref'");
    expect(preview).toContain('--frames 1');
    expect(preview).toContain('-o render.png');
  });

  it('previews inpainting, storyboard, and RefMod arguments', () => {
    const preview = buildCliPreview({ ...request, prompt: '', canvas: 'D:/uploads/canvas.png',
      mask: { absPath: 'D:/uploads/mask.png', invert: true, grow: 0, feather: 16 },
      denoise: 0.4, diffDiffusion: 'off', facefix: true,
      shots: [{ prompt: 'First scene', frames: 22 }],
      refmods: [{ absPath: 'D:/data/refmods/hero.safetensors', copies: 2 }],
    });
    expect(preview).toContain('--canvas D:/uploads/canvas.png');
    expect(preview).toContain('--mask D:/uploads/mask.png:invert:grow=0:feather=16');
    expect(preview).toContain('--denoise 0.4 --diff-diffusion off --facefix --shots');
    expect(preview).not.toContain('--prompt ');
    expect(preview).toContain('--refmod D:/data/refmods/hero.safetensors:1:2');
  });
});
