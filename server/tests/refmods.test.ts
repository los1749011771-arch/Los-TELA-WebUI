import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
  const created = await app.inject({ method: 'POST', url: '/api/refmods', payload: { name, refs: [{ absPath: resolve('portrait.png') }], concept: 'character', retention: 'fully_preserved' } });
  expect(created.statusCode).toBe(201);
  const asset = created.json<{ refmod: { absPath: string; sizeBytes: number } }>().refmod;
  expect(asset.absPath).toMatch(/data[\\/]refmods[\\/]/);
  expect(asset.sizeBytes).toBe(10);
  const content = await readFile(asset.absPath);
  expect(content.readBigUInt64LE()).toBe(2n);
  expect(content.subarray(8).toString()).toBe('{}');
  expect((await app.inject('/api/refmods')).json<{ refmods: { name: string }[] }>().refmods.some(item => item.name === name)).toBe(true);
  expect((await app.inject({ method: 'DELETE', url: `/api/refmods/${name}` })).statusCode).toBe(200);
  expect((await app.inject('/api/refmods')).json<{ refmods: { name: string }[] }>().refmods.some(item => item.name === name)).toBe(false);
});
