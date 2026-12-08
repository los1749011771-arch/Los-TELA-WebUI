import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { validateCreateRefMod } from '../src/refmods.js';

let app: Awaited<ReturnType<typeof createServer>>;
let directory: string;
const name = `test_${randomUUID().replaceAll('-', '')}`;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'tela-refmod-test-'));
  app = await createServer(directory);
  await app.inject({ method: 'PUT', url: '/api/config', payload: { engineMode: 'mock' } });
});
afterEach(async () => {
  await app.inject({ method: 'DELETE', url: `/api/refmods/${name}` });
  await app.close();
  await rm(directory, { recursive: true, force: true });
});

it('validates build input and refuses traversal names', () => {
  const ref = { absPath: resolve('portrait.png') };
  expect(() => validateCreateRefMod({ name, refs: [ref], retention: '0.5' })).not.toThrow();
  expect(() => validateCreateRefMod({ name: '../outside', refs: [ref] })).toThrow(/name/);
  expect(() => validateCreateRefMod({ name, refs: [] })).toThrow(/reference/);
  expect(() => validateCreateRefMod({ name, refs: [{ absPath: resolve('bad.txt') }] })).toThrow(/media/);
});

it('rejects non-ASCII RefMod descriptions with a clear HTTP 400', async () => {
  const response = await app.inject({ method: 'POST', url: '/api/refmods', payload: {
    name, refs: [{ absPath: resolve('portrait.png') }], description: '角色 portrait',
  } });
  expect(response.statusCode).toBe(400);
  expect(response.json<{ message: string }>().message).toBe('RefMod description must use ASCII characters only');
});

it('creates, lists, and deletes a mock RefMod in Tela storage', async () => {
  const refPath = resolve('portrait.png');
  const created = await app.inject({ method: 'POST', url: '/api/refmods', payload: { name, refs: [{ absPath: refPath }],
    refMeta: [{ absPath: refPath, filename: 'portrait.png', kind: 'image', url: '/api/uploads/portrait.png' }],
    concept: 'character', retention: 'fully_preserved' } });
  expect(created.statusCode).toBe(201);
  const asset = created.json<{ refmod: { absPath: string; sizeBytes: number; meta?: { refs: { filename?: string }[] } } }>().refmod;
  expect(asset.absPath).toMatch(/data[\\/]refmods[\\/]/);
  expect(asset.sizeBytes).toBe(10);
  const content = await readFile(asset.absPath);
  expect(content.readBigUInt64LE()).toBe(2n);
  expect(content.subarray(8).toString()).toBe('{}');
  const sidecar = asset.absPath.replace(/\.safetensors$/, '.meta.json');
  expect(JSON.parse(await readFile(sidecar, 'utf8'))).toMatchObject({ refs: [{ filename: 'portrait.png' }], concept: 'character' });
  expect((await app.inject('/api/refmods')).json<{ refmods: { name: string; meta?: { refs: { filename?: string }[] } }[] }>().refmods.find(item => item.name === name)?.meta?.refs[0]?.filename).toBe('portrait.png');
  expect((await app.inject({ method: 'DELETE', url: `/api/refmods/${name}` })).statusCode).toBe(200);
  expect((await app.inject('/api/refmods')).json<{ refmods: { name: string }[] }>().refmods.some(item => item.name === name)).toBe(false);
  await expect(stat(asset.absPath)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(sidecar)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('updates references and metadata while renaming a RefMod', async () => {
  const first = resolve('portrait.png');
  const second = resolve('scene.png');
  const created = await app.inject({ method: 'POST', url: '/api/refmods', payload: { name, refs: [{ absPath: first }] } });
  const oldPath = created.json<{ refmod: { absPath: string } }>().refmod.absPath;
  const updatedName = `${name}_edited`;
  const response = await app.inject({ method: 'PUT', url: `/api/refmods/${name}`, payload: {
    name: updatedName, refs: [{ absPath: second }], description: 'Updated scene', retention: 'weak_reference',
    refMeta: [{ absPath: second, filename: 'scene.png', kind: 'image' }],
  } });
  expect(response.statusCode).toBe(200);
  const updated = response.json<{ refmod: { absPath: string; meta: { description: string; retention: string; refs: { filename: string }[] } } }>().refmod;
  expect(updated.meta).toMatchObject({ description: 'Updated scene', retention: 'weak_reference', refs: [{ filename: 'scene.png' }] });
  await expect(stat(oldPath)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(oldPath.replace(/\.safetensors$/, '.meta.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await stat(updated.absPath)).isFile()).toBe(true);
  expect((await stat(updated.absPath.replace(/\.safetensors$/, '.meta.json'))).isFile()).toBe(true);
  await app.inject({ method: 'DELETE', url: `/api/refmods/${updatedName}` });
});

it('rejects a non-ASCII edit without changing the existing asset', async () => {
  const created = await app.inject({ method: 'POST', url: '/api/refmods', payload: { name, refs: [{ absPath: resolve('portrait.png') }] } });
  const path = created.json<{ refmod: { absPath: string } }>().refmod.absPath;
  const original = await readFile(path);
  const response = await app.inject({ method: 'PUT', url: `/api/refmods/${name}`, payload: {
    name: `${name}_bad`, refs: [{ absPath: resolve('scene.png') }], description: '中文',
  } });
  expect(response.statusCode).toBe(400);
  expect(await readFile(path)).toEqual(original);
  await expect(stat(path.replace(`${name}.safetensors`, `${name}_bad.safetensors`))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('renames a legacy RefMod without recorded references', async () => {
  const created = await app.inject({ method: 'POST', url: '/api/refmods', payload: { name, refs: [{ absPath: resolve('portrait.png') }] } });
  const oldPath = created.json<{ refmod: { absPath: string } }>().refmod.absPath;
  await rm(oldPath.replace(/\.safetensors$/, '.meta.json'));
  const renamed = `${name}_legacy`;
  const response = await app.inject({ method: 'PUT', url: `/api/refmods/${name}`, payload: { name: renamed } });
  expect(response.statusCode).toBe(200);
  const asset = response.json<{ refmod: { absPath: string; meta?: unknown } }>().refmod;
  expect(asset.meta).toBeUndefined();
  await expect(stat(oldPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await stat(asset.absPath)).isFile()).toBe(true);
  await app.inject({ method: 'DELETE', url: `/api/refmods/${renamed}` });
});
