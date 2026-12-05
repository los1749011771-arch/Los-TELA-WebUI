import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { type ConfigStore, hasCode, InputError } from '../config.js';
import { type JobQueue } from '../jobs.js';
import { engineState, freeVram, getTelaVersion, isServeRunning, runDoctor } from '../runner.js';
import { scanModels } from '../scanner.js';
import { writableStoragePath } from '../storage.js';
import { mediaKind } from '../tela-args.js';

const uploadLimit = 512 * 1024 * 1024;
const outputName = /^[^<>:"/\\|?*\x00-\x1f]+\.(?:mp4|png)$/i;
const uploadName = /^[\da-f-]{36}-[^<>:"/\\|?*\x00-\x1f]+$/i;

function safeUploadName(filename: string): string {
  const raw = basename(filename.replaceAll('\\', '/'));
  const extension = extname(raw).toLowerCase();
  const stem = raw.slice(0, -extension.length).replace(/[^\p{L}\p{N}._ -]/gu, '_')
    .replace(/\.{2,}/g, '_').replace(/^[ .]+|[ .]+$/g, '').slice(0, 100);
  return `${stem || 'upload'}${extension}`;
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
  app.addHook('preClose', async () => {
    for (const close of streams) close();
    await jobs.close();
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
  app.put<{ Body: unknown }>('/api/config', request => configStore.update(request.body));
  app.get('/api/models', () => scanModels(configStore.get().modelsDir));

  app.post('/api/uploads', async (request, reply) => {
    const upload = await request.file({ limits: { fileSize: uploadLimit, files: 1 } });
    if (!upload) throw new InputError('An upload file is required');
    const kind = mediaKind(upload.filename);
    if (!kind) {
      upload.file.resume();
      throw new InputError('Unsupported upload media type');
    }
    const config = configStore.get();
    const id = randomUUID();
    const filename = safeUploadName(upload.filename);
    const storedName = `${id}-${filename}`;
    const absPath = await writableStoragePath(join(config.uploadsDir, storedName), config);
    await mkdir(dirname(absPath), { recursive: true });
    try {
      await pipeline(upload.file, createWriteStream(absPath, { flags: 'wx' }));
      if (upload.file.truncated) {
        await rm(absPath, { force: true });
        return reply.code(413).send({ message: 'Upload exceeds the file size limit' });
      }
      const { size: sizeBytes } = await stat(absPath);
      if (!sizeBytes) throw new InputError('Upload file is empty');
      return reply.code(201).send({ id, filename, absPath, kind, sizeBytes, url: `/api/uploads/${encodeURIComponent(storedName)}` });
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) await rm(absPath, { force: true });
      throw error;
    }
  });

  app.get<{ Params: { filename: string } }>('/api/uploads/:filename', async (request, reply) => {
    const { filename } = request.params;
    if (!uploadName.test(filename) || filename.includes('..') || !mediaKind(filename)) return reply.callNotFound();
    const root = await regularMediaRoot(configStore.get().uploadsDir, filename);
    return root ? reply.header('X-Content-Type-Options', 'nosniff').sendFile(filename, root) : reply.callNotFound();
  });

  app.post<{ Body: unknown }>('/api/jobs', async (request, reply) => {
    const job = await jobs.enqueue(request.body, configStore.get());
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
}
