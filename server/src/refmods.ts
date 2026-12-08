import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { ensureTelaModelsBridge } from './bridge.js';
import { dataDir, errorMessage, hasCode, InputError, isObject } from './config.js';
import { engineState } from './runner.js';
import { writableStoragePath } from './storage.js';
import { mediaKind, parseReference } from './tela-args.js';
import type { Config, CreateRefModPayload, RefModAsset, RefModMediaMeta, RefModMeta, UpdateRefModPayload } from './types.js';

const namePattern = /^[a-zA-Z0-9_-]{1,64}$/;
const retentionValues = new Set(['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference']);

export function validateRefModName(value: unknown): string {
  if (typeof value !== 'string' || !namePattern.test(value)) throw new InputError('Invalid RefMod name');
  return value;
}

function parseMediaMeta(value: unknown, absPath: string): RefModMediaMeta {
  if (!isObject(value) || value.absPath !== absPath) throw new InputError('Invalid RefMod media metadata');
  const result: RefModMediaMeta = { absPath };
  for (const key of ['filename', 'originalName', 'url', 'size'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string' || value[key].includes('\0')) throw new InputError('Invalid RefMod media metadata');
      result[key] = value[key];
    }
  }
  if (value.kind !== undefined) {
    if (value.kind !== mediaKind(absPath)) throw new InputError('Invalid RefMod media metadata');
    result.kind = mediaKind(absPath);
  }
  return result;
}

function validatePayload(value: unknown, requireRefs: true): CreateRefModPayload;
function validatePayload(value: unknown, requireRefs: false): UpdateRefModPayload;
function validatePayload(value: unknown, requireRefs: boolean): UpdateRefModPayload {
  if (!isObject(value)) throw new InputError('RefMod request must be an object');
  const name = validateRefModName(value.name);
  if (requireRefs && (!Array.isArray(value.refs) || !value.refs.length)) throw new InputError('RefMod requires at least one reference');
  if (value.refs !== undefined && !Array.isArray(value.refs)) throw new InputError('Invalid RefMod references');
  const refs = Array.isArray(value.refs) ? value.refs.map(parseReference) : undefined;
  const result: UpdateRefModPayload = { name, refs };
  for (const key of ['concept', 'description'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string' || !/^[\x20-\x7E]*$/.test(value[key]))
        throw new InputError(key === 'description' ? 'RefMod description must use ASCII characters only' : `Invalid ${key}`);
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
  if (value.refMeta !== undefined) {
    if (!Array.isArray(value.refMeta) || value.refMeta.length !== refs?.length) throw new InputError('Invalid RefMod media metadata');
    result.refMeta = value.refMeta.map((entry, index) => parseMediaMeta(entry, refs![index]!.absPath));
  }
  if (value.maskMeta !== undefined) {
    if (!result.mask) throw new InputError('Invalid RefMod media metadata');
    result.maskMeta = parseMediaMeta(value.maskMeta, result.mask);
  }
  return result;
}

export function validateCreateRefMod(value: unknown): CreateRefModPayload { return validatePayload(value, true); }
export function validateUpdateRefMod(value: unknown): UpdateRefModPayload { return validatePayload(value, false); }

async function storage(config: Config): Promise<string> {
  const directory = await writableStoragePath(join(dataDir, 'refmods'), config);
  await mkdir(directory, { recursive: true });
  return directory;
}

async function asset(name: string, path: string): Promise<RefModAsset> {
  const info = await lstat(path);
  if (!info.isFile()) throw new InputError('RefMod must be a regular file');
  let meta: RefModMeta | undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(path.replace(/\.safetensors$/, '.meta.json'), 'utf8'));
    if (isObject(parsed) && Array.isArray(parsed.refs) && parsed.refs.every(ref => isObject(ref) && typeof ref.absPath === 'string') &&
      (parsed.mask === undefined || (isObject(parsed.mask) && typeof parsed.mask.absPath === 'string'))) {
      meta = parsed as unknown as RefModMeta;
    }
  } catch (error) { if (!hasCode(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error; }
  return { name, absPath: path, sizeBytes: info.size, modifiedAt: info.mtime.toISOString(), ...(meta ? { meta } : {}) };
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

function metadata(payload: UpdateRefModPayload): RefModMeta {
  return {
    refs: (payload.refs ?? []).map((ref, index) => ({ ...ref, ...payload.refMeta?.[index] })),
    ...(payload.mask ? { mask: { absPath: payload.mask, ...payload.maskMeta } } : {}),
    ...(payload.concept !== undefined ? { concept: payload.concept } : {}),
    ...(payload.retention !== undefined ? { retention: payload.retention } : {}),
    ...(payload.description !== undefined ? { description: payload.description } : {}),
  };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, error => { if (hasCode(error, 'ENOENT')) return false; throw error; });
}

async function build(config: Config, payload: CreateRefModPayload, outPath: string): Promise<void> {
  const { engineMode } = await engineState(config);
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
}

export async function createRefMod(config: Config, input: unknown): Promise<RefModAsset> {
  const payload = validateCreateRefMod(input);
  const directory = await storage(config);
  const outPath = await writableStoragePath(join(directory, `${payload.name}.safetensors`), config);
  if (await exists(outPath)) throw new InputError('RefMod name already exists');
  const metaPath = join(directory, `${payload.name}.meta.json`);
  try {
    await build(config, payload, outPath);
    await writeFile(metaPath, JSON.stringify(metadata(payload)), { flag: 'wx' });
    return await asset(payload.name, outPath);
  } catch (error) {
    await rm(outPath, { force: true });
    await rm(metaPath, { force: true });
    throw new Error(errorMessage(error));
  }
}

export async function updateRefMod(config: Config, rawOriginalName: unknown, input: unknown): Promise<RefModAsset> {
  const originalName = validateRefModName(rawOriginalName);
  const payload = validateUpdateRefMod(input);
  const directory = await storage(config);
  const originalPath = await writableStoragePath(join(directory, `${originalName}.safetensors`), config);
  const originalInfo = await lstat(originalPath).catch(error => { if (hasCode(error, 'ENOENT')) throw new InputError('RefMod not found'); throw error; });
  if (!originalInfo.isFile()) throw new InputError('RefMod must be a regular file');
  const targetPath = await writableStoragePath(join(directory, `${payload.name}.safetensors`), config);
  if (payload.name !== originalName && await exists(targetPath)) throw new InputError('RefMod name already exists');
  const originalMetaPath = join(directory, `${originalName}.meta.json`);
  const targetMetaPath = join(directory, `${payload.name}.meta.json`);
  if (!payload.refs?.length) {
    if (payload.name === originalName) throw new InputError('RefMod requires at least one reference');
    await rename(originalPath, targetPath);
    try {
      if (await exists(originalMetaPath)) await rename(originalMetaPath, targetMetaPath);
    } catch (error) { await rename(targetPath, originalPath); throw error; }
    return asset(payload.name, targetPath);
  }
  const tempPath = join(directory, `.tmp-${randomUUID()}.safetensors`);
  const tempMetaPath = join(directory, `.tmp-${randomUUID()}.meta.json`);
  const backupPath = join(directory, `.tmp-${randomUUID()}.safetensors`);
  const backupMetaPath = join(directory, `.tmp-${randomUUID()}.meta.json`);
  let originalBackedUp = false;
  let metaBackedUp = false;
  let targetInstalled = false;
  let targetMetaInstalled = false;
  try {
    await build(config, payload as CreateRefModPayload, tempPath);
    await writeFile(tempMetaPath, JSON.stringify(metadata(payload)), { flag: 'wx' });
    await rename(originalPath, backupPath);
    originalBackedUp = true;
    if (await exists(originalMetaPath)) { await rename(originalMetaPath, backupMetaPath); metaBackedUp = true; }
    await rename(tempPath, targetPath);
    targetInstalled = true;
    await rename(tempMetaPath, targetMetaPath);
    targetMetaInstalled = true;
    const result = await asset(payload.name, targetPath);
    await rm(backupPath, { force: true }).catch(() => {});
    await rm(backupMetaPath, { force: true }).catch(() => {});
    return result;
  } catch (error) {
    if (targetInstalled) {
      await rm(targetPath, { force: true });
      if (targetMetaInstalled) await rm(targetMetaPath, { force: true });
    }
    if (originalBackedUp) await rename(backupPath, originalPath);
    if (metaBackedUp) await rename(backupMetaPath, originalMetaPath);
    await rm(tempPath, { force: true });
    await rm(tempMetaPath, { force: true });
    throw error;
  }
}

export async function deleteRefMod(config: Config, rawName: unknown): Promise<void> {
  const name = validateRefModName(rawName);
  const path = await writableStoragePath(join(await storage(config), `${name}.safetensors`), config);
  const info = await lstat(path).catch(error => { if (hasCode(error, 'ENOENT')) return undefined; throw error; });
  if (info && !info.isFile()) throw new InputError('RefMod must be a regular file');
  await rm(path, { force: true });
  await rm(join(await storage(config), `${name}.meta.json`), { force: true });
}
