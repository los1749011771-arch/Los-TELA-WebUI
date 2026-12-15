import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { scanFaces, encodeMask } from '../faces.js';
import type { FaceScan } from '../types.js';
import { modelCatalog } from '../catalog.js';
import { type ConfigStore, hasCode, InputError, isObject, standaloneModelsDir } from '../config.js';
import { type JobQueue } from '../jobs.js';
import { serveManager } from '../serve.js';
import { engineState, freeVram, getTelaVersion, isServeRunning, runDoctor } from '../runner.js';
import { h3ModelSubdirs, modelCategories, scanModels } from '../scanner.js';
import { buildUploadFilename, writableStoragePath } from '../storage.js';
import { mediaKind, parseUpscaler } from '../tela-args.js';
import { createRefMod, deleteRefMod, listRefMods, updateRefMod } from '../refmods.js';

const uploadLimit = 512 * 1024 * 1024;
const outputName = /^[^<>:"/\\|?*\x00-\x1f]+\.(?:mp4|png)$/i;
const uploadName = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.[a-z0-9]{1,8}$/;
const legacyUploadName = /^[\da-f-]{36}-[^<>:"/\\|?*\x00-\x1f]+$/i;

async function ensureModelSubdir(root: string, subdir: string): Promise<string> {
  let directory = root;
  for (const segment of subdir.split('/')) {
    directory = join(directory, segment);
    try {
      await mkdir(directory);
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
    }
    // lstat rejects links and junctions before creating any children.
    if (!(await lstat(directory)).isDirectory()) {
      throw new InputError('Model subdirectories must be directories inside the models root');
    }
  }
  return directory;
}

const folderPickerScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
try {
  $dialog.Description = 'Select the Tela WebUI models folder'
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::WriteLine($dialog.SelectedPath)
  }
} finally {
  $dialog.Dispose()
}
`;

function pickFolder(): Promise<string> {
  return new Promise((resolvePath, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', folderPickerScript], {
      shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolvePath(stdout.replace(/\r?\n$/, ''));
      else reject(new Error(`Folder picker failed (${code}): ${stderr.trim()}`));
    });
  });
}

function openFolder(directory: string): Promise<void> {
  return new Promise((opened, reject) => {
    const child = spawn('explorer.exe', [directory], {
      shell: false, detached: true, windowsHide: true, stdio: 'ignore',
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      opened();
    });
  });
}

async function regularMediaRoot(directory: string, filename: string): Promise<string | undefined> {
  try {
    const root = await realpath(directory);
    const file = await lstat(join(root, filename));
    return file.isFile() ? root : undefined;
  } catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return undefined;
    throw error;
  }
}

export function registerRoutes(app: FastifyInstance, configStore: ConfigStore, jobs: JobQueue): void {
  const streams = new Set<() => void>();
  const scans = new Map<string,FaceScan>();
  let processing: AbortController | undefined;
  app.post<{ Body: unknown }>('/api/face-mask', async (request, reply) => {
    const body = request.body;
    if (!isObject(body)) throw new InputError('请指定待处理素材。');
    if (processing) throw new InputError('正在处理另一份遮罩，请稍后再试。');
    const task = processing = new AbortController();
    const stop = () => task.abort();
    reply.raw.once('close', stop);
    const config = configStore.get();
    try {
      if (typeof body.scanId === 'string') {
        const scan = scans.get(body.scanId);
        if (!scan) throw new InputError('检测记录已失效，请重新检测。');
        const { ids, expand, feather } = body;
        if (!Array.isArray(ids) || !ids.every(Number.isSafeInteger) ||
          typeof expand !== 'number' || !Number.isInteger(expand) || expand<0 || expand>100 ||
          typeof feather !== 'number' || !Number.isInteger(feather) || feather<0 || feather>64)
          throw new InputError('遮罩参数无效。');
        const chosen = new Set<number>(ids);
        if (!scan.boxes.some(row=>row.some(face=>chosen.has(face.id)))) throw new InputError('请至少选择一条有效的人脸轨迹。');
        return await encodeMask(scan, chosen, expand, feather, config, task.signal);
      }
      const job = typeof body.jobId === 'string' ? jobs.get(body.jobId) : undefined;
      const fromJob = job?.status === 'completed' && outputName.test(job.outputFilename);
      const filename = fromJob ? job.outputFilename : typeof body.filename === 'string' && uploadName.test(body.filename) ? body.filename : '';
      const kind = mediaKind(filename);
      const root = filename && await regularMediaRoot(fromJob ? dirname(job.outputPath) : config.uploadsDir, filename);
      if (!root || (kind !== 'image' && kind !== 'video')) throw new InputError('请使用已上传的图片、视频或已完成的成片。');
      const scan = await scanFaces(join(root,filename), kind==='image', task.signal);
      if (scans.size>=4) scans.delete(scans.keys().next().value!);
      scans.set(scan.id,scan);
      return scan;
    } catch (error) {
      if (error instanceof InputError) throw error;
      request.log.warn({err:error}, 'Face mask failed');
      throw new InputError('人脸处理失败，请检查素材、FFmpeg、FFprobe 和本地检测模型。');
    } finally {
      reply.raw.off('close',stop);
      processing = undefined;
    }
  });
  app.addHook('preClose', async () => {
    processing?.abort();
    for (const close of streams) close();
    await jobs.close();
    await serveManager.stop();
  });

  app.get('/api/health', async () => {
    const config = configStore.get();
    const state = await engineState(config);
    const [telaVersion, serveRunning] = await Promise.all([
      state.telaAvailable ? getTelaVersion(config) : null,
      isServeRunning(config),
    ]);
    return { ok: true, ...state, telaVersion, activeJobId: jobs.activeJobId, serveRunning };
  });
  app.get('/api/doctor', () => runDoctor(configStore.get()));
  app.get('/api/config', () => configStore.get());
  app.put<{ Body: unknown }>('/api/config', async request => {
    const previous = configStore.get();
    const nextConfig = await configStore.update(request.body);
    if (!jobs.activeJobId && (!nextConfig.residentEngine || nextConfig.servePort !== previous.servePort ||
        nextConfig.telaPath !== previous.telaPath || nextConfig.modelsDir !== previous.modelsDir)) {
      await serveManager.stop();
    }
    return nextConfig;
  });
  app.get('/api/models', () => scanModels(configStore.get().modelsDir));
  app.get('/api/refmods', async () => ({ refmods: await listRefMods(configStore.get()) }));
  app.post<{ Body: unknown }>('/api/refmods', async (request, reply) =>
    reply.code(201).send({ refmod: await createRefMod(configStore.get(), request.body) }));
  app.put<{ Params: { name: string }; Body: unknown }>('/api/refmods/:name', async request =>
    ({ refmod: await updateRefMod(configStore.get(), request.params.name, request.body) }));
  app.delete<{ Params: { name: string } }>('/api/refmods/:name', async request => {
    await deleteRefMod(configStore.get(), request.params.name);
    return { ok: true };
  });
  app.get('/api/models/catalog', async () => {
    const { modelsDir } = configStore.get();
    const models = await scanModels(modelsDir);
    const filenames = new Set(modelCategories.flatMap(category =>
      models[category].map(asset => basename(asset.absPath).toLowerCase()),
    ));
    const items = modelCatalog.map(entry => ({ ...entry, installed: filenames.has(entry.filename.toLowerCase()) }));
    return { modelsDir, items };
  });

  app.post<{ Body: unknown }>('/api/models/init-dir', async request => {
    const body = request.body;
    if (body !== undefined && !isObject(body)) throw new InputError('Expected a directory setup object');
    const dir = body?.dir === undefined ? standaloneModelsDir : body.dir;
    if (typeof dir !== 'string' || !isAbsolute(dir) || dir.includes('\0')) {
      throw new InputError('dir must be an absolute path');
    }
    const modelsDir = resolve(dir);
    await mkdir(modelsDir, { recursive: true });
    if (!(await lstat(modelsDir)).isDirectory()) throw new InputError('Models path must be a directory');
    for (const subdir of h3ModelSubdirs) await ensureModelSubdir(modelsDir, subdir);
    const models = await scanModels(modelsDir);
    const config = await configStore.update({ modelsDir });
    return { config, models };
  });

  app.post('/api/system/pick-folder', async (_request, reply) => {
    if (process.platform !== 'win32') return reply.code(501).send({ message: 'Folder picker requires Windows' });
    const path = await pickFolder();
    return path ? { cancelled: false, path } : { cancelled: true };
  });

  app.post<{ Body: unknown }>('/api/system/open-folder', async (request, reply) => {
    const body = request.body;
    if (!isObject(body) || (body.kind !== 'models' && body.kind !== 'outputs')) {
      throw new InputError('kind must be models or outputs');
    }
    const { kind, subdir } = body;
    if (subdir !== undefined &&
        (kind !== 'models' || typeof subdir !== 'string' || !h3ModelSubdirs.includes(subdir))) {
      throw new InputError('Invalid folder subdirectory');
    }
    if (process.platform !== 'win32') return reply.code(501).send({ message: 'Opening folders requires Windows' });
    const config = configStore.get();
    let directory = kind === 'models' ? config.modelsDir : config.outputsDir;
    if (kind === 'outputs') directory = await writableStoragePath(directory, config);
    await mkdir(directory, { recursive: true });
    const root = await realpath(directory);
    const target = subdir === undefined ? root : await ensureModelSubdir(root, subdir);
    await openFolder(target);
    return { ok: true };
  });

  app.post('/api/uploads', async (request, reply) => {
    const upload = await request.file({ limits: { fileSize: uploadLimit, files: 1 } });
    if (!upload) throw new InputError('An upload file is required');
    const originalName = upload.filename;
    const kind = mediaKind(originalName);
    if (!kind) {
      upload.file.resume();
      throw new InputError('Unsupported upload media type');
    }
    const config = configStore.get();
    const id = randomUUID();
    const filename = buildUploadFilename(id, originalName);
    const absPath = await writableStoragePath(join(config.uploadsDir, filename), config);
    await mkdir(dirname(absPath), { recursive: true });
    try {
      await pipeline(upload.file, createWriteStream(absPath, { flags: 'wx' }));
      if (upload.file.truncated) {
        await rm(absPath, { force: true });
        return reply.code(413).send({ message: 'Upload exceeds the file size limit' });
      }
      const { size: sizeBytes } = await stat(absPath);
      if (!sizeBytes) throw new InputError('Upload file is empty');
      return reply.code(201).send({ id, filename, originalName, absPath, kind, sizeBytes, url: `/api/uploads/${filename}` });
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) await rm(absPath, { force: true });
      throw error;
    }
  });

  app.get<{ Params: { filename: string } }>('/api/uploads/:filename', async (request, reply) => {
    const { filename } = request.params;
    if (!(uploadName.test(filename) || legacyUploadName.test(filename)) || filename.includes('..') || !mediaKind(filename)) {
      return reply.callNotFound();
    }
    const root = await regularMediaRoot(configStore.get().uploadsDir, filename);
    return root ? reply.header('X-Content-Type-Options', 'nosniff').sendFile(filename, root) : reply.callNotFound();
  });

  app.post<{ Body: unknown }>('/api/jobs', async (request, reply) => {
    const job = await jobs.enqueue(request.body, configStore.get());
    return reply.code(201).send({ job });
  });
  app.post<{ Params: { id: string }; Body: unknown }>('/api/jobs/:id/upscale', async (request, reply) => {
    const source = jobs.get(request.params.id);
    if (!source) return reply.callNotFound();
    if (source.status !== 'completed') throw new InputError('Only completed jobs can be upscaled');
    const config = configStore.get();
    if (!(await regularMediaRoot(config.outputsDir, source.outputFilename))) {
      throw new InputError('Source output file is missing');
    }
    const body = isObject(request.body) ? request.body : {};
    const upscaler = parseUpscaler(body.upscaler ?? (body.model !== undefined ? body : { model: 'relayvsr' }));
    const scale = upscaler.scale ?? (upscaler.model === 'relayvsr-x4' ? 4 : 2);
    const job = await jobs.enqueue({
      mode: 'Upscale',
      prompt: source.request.prompt,
      width: source.request.width * scale,
      height: source.request.height * scale,
      frames: source.request.frames,
      upscaleInput: source.outputPath,
      upscaler,
      ...(body.vramBudget !== undefined ? { vramBudget: body.vramBudget } : source.request.vramBudget ? { vramBudget: source.request.vramBudget } : {}),
      ...(body.crf !== undefined ? { crf: body.crf } : source.request.crf !== undefined ? { crf: source.request.crf } : {}),
      ...(body.pixFmt !== undefined ? { pixFmt: body.pixFmt } : source.request.pixFmt ? { pixFmt: source.request.pixFmt } : {}),
    }, config);
    return reply.code(201).send({ job });
  });
  app.get('/api/jobs', () => ({ jobs: jobs.list() }));

  app.get<{ Params: { id: string } }>('/api/jobs/:id/stream', (request, reply) => {
    const { id } = request.params;
    if (!jobs.get(id)) return reply.callNotFound();
    reply.hijack();
    const socket = reply.raw;
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) socket.setHeader(name, value);
    }
    socket.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    socket.flushHeaders();

    let unsubscribe = () => {};
    const close = () => {
      streams.delete(close);
      clearInterval(heartbeat);
      unsubscribe();
      if (!socket.writableEnded && !socket.destroyed) socket.end();
    };
    const heartbeat = setInterval(() => socket.write(': heartbeat\n\n'), 15_000).unref();
    streams.add(close);
    socket.once('close', close);
    unsubscribe = jobs.subscribe(id, event => {
      if (socket.destroyed || socket.writableEnded) return;
      socket.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
      if (event.type === 'done' || event.type === 'error') close();
    });
    return reply;
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (request, reply) => {
    const job = await jobs.cancel(request.params.id);
    return job ? { job } : reply.callNotFound();
  });
  app.delete<{ Params: { id: string }; Querystring: { deleteOutput?: string } }>('/api/jobs/:id', async (request, reply) => {
    const result = await jobs.delete(request.params.id, request.query.deleteOutput === 'true', configStore.get());
    if (result === 'busy') return reply.code(409).send({ message: 'Cancel the job before deleting it' });
    return result === 'deleted' ? reply.code(204).send() : reply.callNotFound();
  });

  app.get<{ Params: { filename: string } }>('/api/outputs/:filename', async (request, reply) => {
    const { filename } = request.params;
    if (!outputName.test(filename) || filename.includes('..')) return reply.callNotFound();
    const historical = jobs.list().find(job => job.outputFilename === filename);
    const directory = historical ? dirname(historical.outputPath) : configStore.get().outputsDir;
    const root = await regularMediaRoot(directory, filename);
    return root ? reply.header('X-Content-Type-Options', 'nosniff').sendFile(filename, root) : reply.callNotFound();
  });

  app.post('/api/vram/free', async (_request, reply) => {
    if (jobs.activeJobId) return reply.code(409).send({ ok: false, freedAt: null, message: 'A render is active' });
    const result = await freeVram(configStore.get());
    return reply.code(result.ok ? 200 : 502).send(result);
  });

  app.post('/api/system/shutdown', async (_request, reply) => {
    if (!process.env.VITEST) {
      setTimeout(() => {
        void app.close().finally(() => process.exit(0));
      }, 150).unref();
    }
    return reply.send({ ok: true, message: 'Shutting down Tela WebUI' });
  });
}
