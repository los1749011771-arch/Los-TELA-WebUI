import { describe, expect, it } from 'vitest';
import { parseProgress } from '../src/runner.js';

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
