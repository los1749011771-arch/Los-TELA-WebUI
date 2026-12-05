import { lstat, realpath } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { defaultConfig, hasCode, InputError } from './config.js';
import type { Config } from './types.js';

export function buildUploadFilename(id: string, originalName: string): string {
  const extension = extname(originalName.replaceAll('\\', '/')).toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,8}$/.test(extension) ? extension : '.bin';
  return `${id}${safeExt}`;
}

async function resolveExisting(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if (!hasCode(error, 'ENOENT') || path === parent) throw error;
    // A dangling link cannot safely be treated as a new directory.
    if (await lstat(path).then(() => true, failure => {
      if (hasCode(failure, 'ENOENT')) return false;
      throw failure;
    })) throw new InputError('Storage paths must resolve to an existing location or a new directory');
    return resolve(await resolveExisting(parent), relative(parent, path));
  }
}

function inside(directory: string, path: string): boolean {
  const remainder = relative(directory, path);
  return remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder);
}

export async function writableStoragePath(path: string, config: Config): Promise<string> {
  const target = await resolveExisting(resolve(path));
  for (const modelsDir of new Set([config.modelsDir, defaultConfig.modelsDir])) {
    const models = await resolveExisting(resolve(modelsDir)).catch(error => {
      if (hasCode(error, 'ENOENT')) return resolve(modelsDir);
      throw error;
    });
    if (inside(models, target)) throw new InputError('Storage cannot write into a models directory');
  }
  return target;
}
