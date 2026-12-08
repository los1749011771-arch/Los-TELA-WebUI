import { spawn } from 'node:child_process';
import { readdir, lstat, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { ensureTelaModelsBridge } from './bridge.js';
import { dataDir, errorMessage, hasCode, InputError, isObject } from './config.js';
import { engineState } from './runner.js';
import { writableStoragePath } from './storage.js';
import { mediaKind, parseReference } from './tela-args.js';
import type { Config, CreateRefModPayload, RefModAsset } from './types.js';

const namePattern = /^[a-zA-Z0-9_-]{1,64}$/;
const retentionValues = new Set(['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference']);

export function validateRefModName(value: unknown): string {
  if (typeof value !== 'string' || !namePattern.test(value)) throw new InputError('Invalid RefMod name');
  return value;
}

export function validateCreateRefMod(value: unknown): CreateRefModPayload {
  if (!isObject(value)) throw new InputError('RefMod request must be an object');
  const name = validateRefModName(value.name);
  if (!Array.isArray(value.refs) || !value.refs.length) throw new InputError('RefMod requires at least one reference');
  const refs = value.refs.map(parseReference);
  const result: CreateRefModPayload = { name, refs };
  for (const key of ['concept', 'description'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string' || value[key].includes('\0')) throw new InputError(`Invalid ${key}`);
      if (key === 'description' && !/^[\x20-\x7E]*$/.test(value[key])) throw new InputError('RefMod description must use ASCII characters only');
      result[key] = value[key];
    }
  }
  if (value.retention !== undefined) {
    if (typeof value.retention !== 'string' || !(retentionValues.has(value.retention) ||
      (/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value.retention) && Number(value.retention) <= 1))) throw new InputError('Invalid retention');
    result.retention = value.retention;
  }
  if (value.mask !== undefined) {
    if (typeof value.mask !== 'string' || !isAbsolute(value.mask) || !['image', 'video'].includes(mediaKind(value.mask) ?? '')) throw new InputError('Invalid RefMod mask');
    result.mask = value.mask;
  }
  if (value.size !== undefined) {
    if (typeof value.size !== 'string' || !/^(?:[1-9]\d*x[1-9]\d*|\d+(?:\.\d+)?mp)$/i.test(value.size) ||
      (value.size.toLowerCase().endsWith('mp') && Number.parseFloat(value.size) <= 0)) throw new InputError('Invalid RefMod size');
    result.size = value.size;
  }
  if (value.dtype !== undefined) {
    if (value.dtype !== 'f32' && value.dtype !== 'f16' && value.dtype !== 'bf16') throw new InputError('Invalid RefMod dtype');
    result.dtype = value.dtype;
  }
  return result;
}

async function storage(config: Config): Promise<string> {
  const directory = await writableStoragePath(join(dataDir, 'refmods'), config);
  await mkdir(directory, { recursive: true });
  return directory;
}

async function asset(name: string, path: string): Promise<RefModAsset> {
  const info = await lstat(path);
  if (!info.isFile()) throw new InputError('RefMod must be a regular file');
  return { name, absPath: path, sizeBytes: info.size, modifiedAt: info.mtime.toISOString() };
}

export async function listRefMods(config: Config): Promise<RefModAsset[]> {
  const directory = await storage(config);
  const entries = await readdir(directory, { withFileTypes: true });
  const found = await Promise.all(entries.filter(entry => entry.isFile() && entry.name.endsWith('.safetensors') &&
    namePattern.test(entry.name.slice(0, -12))).map(entry => asset(entry.name.slice(0, -12), join(directory, entry.name))));
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function runRefmod(executable: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => { child.kill(); finish(new Error('RefMod build timed out after 10 minutes')); }, 600_000);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve();
    };
    child.stdout.resume();
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-1000); });
    child.once('error', error => finish(error));
    child.once('close', code => {
      const detail = stderr.trim().split(/\r?\n/).reverse().find(line => /^tela:/i.test(line.trim()))?.trim()
        ?? stderr.trim().slice(-300);
      finish(code === 0 ? undefined : new Error(`Tela refmod exited with ${code}: ${detail}`));
    });
  });
}

export async function createRefMod(config: Config, input: unknown): Promise<RefModAsset> {
  const payload = validateCreateRefMod(input);
  const directory = await storage(config);
  const outPath = await writableStoragePath(join(directory, `${payload.name}.safetensors`), config);
  if (await stat(outPath).then(() => true, error => { if (hasCode(error, 'ENOENT')) return false; throw error; })) throw new InputError('RefMod name already exists');
  const { engineMode } = await engineState(config);
  try {
    if (engineMode === 'mock') {
      const header = Buffer.from('{}');
      const length = Buffer.alloc(8);
      length.writeBigUInt64LE(BigInt(header.length));
      await writeFile(outPath, Buffer.concat([length, header]), { flag: 'wx' });
    } else {
      const bridgeDir = await ensureTelaModelsBridge(config.modelsDir);
      const args = ['refmod', '--models', bridgeDir];
      for (const ref of payload.refs) args.push('--ref', ref.size ? `${ref.absPath}:${ref.size}` : ref.absPath);
      args.push('-o', outPath);
      for (const [flag, value] of Object.entries({ concept: payload.concept, description: payload.description, retention: payload.retention, mask: payload.mask, size: payload.size, dtype: payload.dtype })) {
        if (value !== undefined) args.push(`--${flag}`, value);
      }
      await runRefmod(config.telaPath, args);
    }
    return await asset(payload.name, outPath);
  } catch (error) {
    await rm(outPath, { force: true });
    throw new Error(errorMessage(error));
  }
}

export async function deleteRefMod(config: Config, rawName: unknown): Promise<void> {
  const name = validateRefModName(rawName);
  const path = await writableStoragePath(join(await storage(config), `${name}.safetensors`), config);
  const info = await lstat(path).catch(error => { if (hasCode(error, 'ENOENT')) return undefined; throw error; });
  if (info && !info.isFile()) throw new InputError('RefMod must be a regular file');
  await rm(path, { force: true });
}
