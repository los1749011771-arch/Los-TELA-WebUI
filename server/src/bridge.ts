import { lstat, mkdir, readlink, rm, stat, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Bridge directory resolved lazily inside ensureTelaModelsBridge.

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function syncJunction(linkPath: string, targetPath: string): Promise<void> {
  const desired = resolve(targetPath);
  try {
    const info = await lstat(linkPath);
    if (info.isSymbolicLink()) {
      const current = resolve(await readlink(linkPath));
      if (current.toLowerCase() === desired.toLowerCase()) return;
    }
    await rm(linkPath, { recursive: true, force: true });
  } catch {
    // Link does not exist yet
  }
  await symlink(desired, linkPath, 'junction');
}

export async function ensureTelaModelsBridge(
  modelsDir: string,
  bridgeDir: string = resolve(import.meta.dirname, '..', '..', 'data', 'tela-models'),
): Promise<string> {
  const base = resolve(modelsDir);
  if (!(await isDir(base))) return base;

  const vaeNested = join(base, 'vae', 'minimax');
  const vaeFlat = join(base, 'vae');
  const mappings: Array<[string, string[]]> = [
    ['vae', [vaeNested, vaeFlat]],
    ['text_encoders', [join(base, 'text_encoders')]],
    ['diffusion_models', [join(base, 'diffusion_models', 'minimax_h3'), join(base, 'diffusion_models')]],
    ['loras', [join(base, 'loras', 'MiniMaxH3'), join(base, 'loras')]],
  ];

  try {
    await mkdir(bridgeDir, { recursive: true });
    for (const [name, candidates] of mappings) {
      let target: string | undefined;
      for (const candidate of candidates) {
        if (await isDir(candidate)) {
          target = candidate;
          break;
        }
      }
      if (target) await syncJunction(join(bridgeDir, name), target);
    }
    return bridgeDir;
  } catch {
    return base;
  }
}
