import { describe, expect, it } from 'vitest';
import {
  alignFrames, aspects, buildCliPreview, clampMegapixelsForMode, computeGridDimensions, formatRenderDuration,
  framesToSeconds, megapixels, megapixelsForMode, secondsToAlignedFrames,
} from '../src/lib/math';
import type { RenderRequest } from '../src/api/client';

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
        // Rounding to the nearest 32px can shift each dimension by up to 16px.
        const targetArea = Number(mp) * 1_000_000;
        expect(targetArea).toBeGreaterThanOrEqual((width - 16) * (height - 16));
        expect(targetArea).toBeLessThanOrEqual((width + 16) * (height + 16));
      }
    }
    expect(computeGridDimensions('16:9', 0.92)).toEqual({ width: 1280, height: 704 });
    expect(computeGridDimensions('16:9', 2.0)).toEqual({ width: 1888, height: 1056 });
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
});
