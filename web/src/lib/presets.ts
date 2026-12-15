import type { WorkbenchState } from './storage';

export const sceneOptions = ['balanced', 'action', 'custom'] as const;
export type Scene = typeof sceneOptions[number];
export const sceneLabels = { balanced: '默认均衡', action: '武戏', custom: '自定义' };

const presets = {
  balanced: {
    draft: { sampler: 'lcm', steps: '8', cfg: '1', knots: '' },
    acceleration: { windowPreset: 'auto', stepCache: 'off' },
  },
  action: {
    draft: {
      sampler: 'er_sde', steps: '15', cfg: '1',
      knots: '1, 0.99, 0.975, 0.95, 0.915, 0.87, 0.81, 0.735, 0.645, 0.545, 0.435, 0.325, 0.22, 0.13, 0.055, 0',
    },
    acceleration: { windowPreset: 'single', stepCache: 'off' },
  },
} as const;

export function samplingSteps({ knots, steps }: WorkbenchState['draft']) {
  return knots?.trim() ? String(Math.max(0, knots.split(/[,\s]+/).filter(Boolean).length - 1)) : steps;
}

export function currentScene({ draft, acceleration }: WorkbenchState): Scene {
  if (draft.customScene) return 'custom';
  for (const key of ['balanced', 'action'] as const) {
    const preset = presets[key];
    if (draft.sampler === preset.draft.sampler && samplingSteps(draft) === preset.draft.steps &&
        draft.cfg === preset.draft.cfg && (draft.knots ?? '') === preset.draft.knots &&
        acceleration.windowPreset === preset.acceleration.windowPreset &&
        acceleration.stepCache === preset.acceleration.stepCache) return key;
  }
  return 'custom';
}

export function applyScene(state: WorkbenchState, scene: Scene): WorkbenchState {
  if (scene === 'custom') return { ...state, draft: { ...state.draft, customScene: true } };
  const preset = presets[scene];
  return {
    ...state,
    draft: { ...state.draft, ...preset.draft, customScene: false },
    acceleration: { ...state.acceleration, ...preset.acceleration },
  };
}
