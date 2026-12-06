import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ConfigStore } from '../src/config.js';
import { createServer } from '../src/index.js';

let directory: string;
let app: Awaited<ReturnType<typeof createServer>>;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tela-model-setup-'));
  app = await createServer(directory);
});
afterEach(async () => {
  await app.close();
  await rm(directory, { recursive: true, force: true });
});

it('reports the full catalog and matches installed filenames only from scanned assets', async () => {
  const modelsDir = join(directory, 'models');
  const checkpoint = 'minimax_h3_ref2va_pruned_int8_convrot.safetensors';
  const ignoredLora = 'pika_h3_flex_ref2va_v1_bf16.safetensors';
  await mkdir(join(modelsDir, 'diffusion_models'), { recursive: true });
  await mkdir(join(modelsDir, 'loras', 'Krea2'), { recursive: true });
  await writeFile(join(modelsDir, 'diffusion_models', checkpoint), 'weights');
  await writeFile(join(modelsDir, 'loras', 'Krea2', ignoredLora), 'weights');
  await app.inject({ method: 'PUT', url: '/api/config', payload: { modelsDir } });

  const response = await app.inject('/api/models/catalog');
  expect(response.statusCode).toBe(200);
  const catalog = response.json<{
    modelsDir: string;
    items: { filename: string; officialUrl: string; mirrorUrl: string; installed: boolean; required: boolean }[];
  }>();
  expect(catalog.modelsDir).toBe(modelsDir);
  expect(catalog.items).toHaveLength(8);
  expect(catalog.items.filter(item => item.required)).toHaveLength(4);
  expect(catalog.items.filter(item => item.installed).map(item => item.filename)).toEqual([checkpoint]);
  for (const item of catalog.items) {
    expect(item.officialUrl).toMatch(/^https:\/\/huggingface\.co\//);
    expect(item.mirrorUrl).toBe(item.officialUrl.replace('huggingface.co', 'hf-mirror.com'));
  }
});

it('creates the H3 subdirectories, returns scanned assets, and persists modelsDir', async () => {
  const modelsDir = join(directory, 'student models');
  const subdirs = [
    'diffusion_models/minimax_h3', 'diffusion_models/H3-IMAGE', 'text_encoders',
    'vae/minimax', 'vae/H3-IMAGE', 'loras/MiniMaxH3', 'loras/Pika_H3', 'loras/H3-IMAGE',
  ];
  const initialize = () => app.inject({ method: 'POST', url: '/api/models/init-dir', payload: { dir: modelsDir } });
  const response = await initialize();
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ config: { modelsDir }, models: { checkpoints: [], warnings: [] } });
  for (const subdir of subdirs) expect((await stat(join(modelsDir, subdir))).isDirectory()).toBe(true);
  expect((await ConfigStore.open(directory)).get().modelsDir).toBe(modelsDir);

  const absPath = join(modelsDir, 'diffusion_models', 'minimax_h3', 'model.safetensors');
  await writeFile(absPath, 'weights');
  expect((await initialize()).json()).toMatchObject({ models: { checkpoints: [{ absPath }] } });
});

it('rejects a relative setup path and traversal in the folder opener', async () => {
  const init = await app.inject({ method: 'POST', url: '/api/models/init-dir', payload: { dir: '../models' } });
  expect(init.statusCode).toBe(400);
  const open = await app.inject({
    method: 'POST', url: '/api/system/open-folder', payload: { kind: 'models', subdir: 'vae/../..' },
  });
  expect(open.statusCode).toBe(400);
});

it('rejects a linked model subdirectory before creating folders through it', async () => {
  const modelsDir = join(directory, 'models');
  const outside = join(directory, 'outside');
  await mkdir(modelsDir);
  await mkdir(outside);
  await symlink(outside, join(modelsDir, 'diffusion_models'), 'junction');
  const currentConfig = (await ConfigStore.open(directory)).get();
  const response = await app.inject({ method: 'POST', url: '/api/models/init-dir', payload: { dir: modelsDir } });
  expect(response.statusCode).toBe(400);
  await expect(stat(join(outside, 'minimax_h3'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await ConfigStore.open(directory)).get()).toEqual(currentConfig);
});
