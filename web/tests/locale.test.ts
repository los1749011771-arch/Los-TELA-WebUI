import { describe, expect, it } from 'vitest';
import { localizeStage } from '../src/lib/locale';

describe('localizeStage', () => {
  it('keeps single-shot stage labels without shot context', () => {
    expect(localizeStage('Decoding output')).toBe('解码输出');
  });

  it('adds shot context to lifecycle and diffusion stages', () => {
    expect(localizeStage('Starting shot', 2, 2)).toBe('镜头 2/2 · 准备开始');
    expect(localizeStage('Step 1/8', 2, 2)).toBe('镜头 2/2 · 步骤 1/8');
    expect(localizeStage('Window 1/2 · Step 3/8', 2, 2)).toBe('镜头 2/2 · 第 1/2 窗 · 步骤 3/8');
  });

  it('shows concatenation without a shot prefix', () => {
    expect(localizeStage('Concatenating shots', 2, 2)).toBe('拼接最终视频');
  });
});
