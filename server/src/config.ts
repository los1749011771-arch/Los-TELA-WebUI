import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config, VramBudget } from './types.js';

const sourceDir = dirname(fileURLToPath(import.meta.url));
export const repoDir = resolve(sourceDir, sourceDir.split(/[\\/]/).at(-2) === 'dist' ? '../../..' : '../..');
export const dataDir = join(repoDir, 'data');
export const standaloneModelsDir = join(repoDir, 'models');
const comfyModelsDir = 'E:\\ComfyUI-aki-v3\\ComfyUI\\models';
export const vramBudgets = ['auto', '6gb', '8gb', '12gb', '16gb', '24gb'] as const satisfies readonly VramBudget[];

export const defaultConfig: Config = {
  modelsDir: existsSync(comfyModelsDir) ? comfyModelsDir : standaloneModelsDir,
  outputsDir: join(repoDir, 'outputs'),
  uploadsDir: join(repoDir, 'uploads'),
  telaPath: join(repoDir, 'bin', 'tela', 'tela.exe'),
  engineMode: 'auto',
  servePort: 8765,
  residentEngine: true,
  defaultVramBudget: '16gb',
};

export class InputError extends Error {
  readonly statusCode = 400;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function hasCode(error: unknown, code: string): boolean {
  return isObject(error) && error.code === code;
}

export async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function mergeConfig(base: Config, value: unknown): Config {
  if (!isObject(value)) throw new InputError('Config must be an object');
  const config = { ...base };
  for (const key of ['modelsDir', 'outputsDir', 'uploadsDir', 'telaPath'] as const) {
    const path = value[key];
    if (path === undefined) continue;
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) {
      throw new InputError(`${key} must be an absolute path`);
    }
    config[key] = resolve(path);
  }
  const { engineMode, servePort, defaultVramBudget } = value;
  if (value.residentEngine !== undefined) {
    if (typeof value.residentEngine !== 'boolean') throw new InputError('residentEngine must be a boolean');
    config.residentEngine = value.residentEngine;
  }
  if (engineMode !== undefined) {
    if (engineMode !== 'auto' && engineMode !== 'real' && engineMode !== 'mock') throw new InputError('Invalid engineMode');
    config.engineMode = engineMode;
  }
  if (servePort !== undefined) {
    if (typeof servePort !== 'number' || !Number.isInteger(servePort) || servePort < 1 || servePort > 65535) {
      throw new InputError('servePort must be an integer between 1 and 65535');
    }
    config.servePort = servePort;
  }
  if (defaultVramBudget !== undefined) {
    const budget = vramBudgets.find(entry => entry === defaultVramBudget);
    if (!budget) throw new InputError('Invalid defaultVramBudget');
    config.defaultVramBudget = budget;
  }
  return config;
}

export class ConfigStore {
  private pending: Promise<unknown> = Promise.resolve();

  private constructor(private current: Config, private readonly file: string) {}

  static async open(directory = dataDir): Promise<ConfigStore> {
    const file = join(directory, 'config.json');
    const stored = await readJson(file);
    return new ConfigStore(mergeConfig(defaultConfig, stored === undefined ? {} : stored), file);
  }

  get(): Config {
    return { ...this.current };
  }

  update(value: unknown): Promise<Config> {
    const operation = this.pending.then(async () => {
      const config = mergeConfig(this.current, value);
      await writeJson(this.file, config);
      this.current = config;
      return this.get();
    });
    this.pending = operation.catch(() => undefined);
    return operation;
  }
}
