import fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigStore, dataDir, repoDir } from './config.js';
import { JobQueue } from './jobs.js';
import { registerRoutes } from './routes/index.js';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function isApiRequest(url: string): boolean {
  const path = url.split('?', 1)[0];
  return path === '/api' || path?.startsWith('/api/') === true;
}

function localOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && loopback.has(url.hostname);
  } catch {
    return false;
  }
}

export async function createServer(directory = dataDir) {
  const app = fastify({ logger: true });
  const config = await ConfigStore.open(directory);
  const jobs = await JobQueue.open(directory, error => app.log.error(error));
  app.addHook('onRequest', async (request, reply) => {
    if (!localOrigin(`http://${request.host}`) || (request.headers.origin && !localOrigin(request.headers.origin))) {
      return reply.code(403).send({ message: 'Only local requests are allowed' });
    }
  });
  await app.register(cors, { origin: (origin, callback) => callback(null, Boolean(origin && localOrigin(origin))),
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  });
  await app.register(multipart);
  await app.register(fastifyStatic, { root: repoDir, serve: false, acceptRanges: true, cacheControl: false });
  const webDist = join(repoDir, 'web', 'dist');
  if (existsSync(join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDist,
      decorateReply: false,
      allowedPath: (_path, _root, request) => !isApiRequest(request.url),
    });
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !isApiRequest(request.url)) {
        return reply.code(200).sendFile('index.html', webDist);
      }
      return reply.code(404).send({
        message: `Route ${request.method}:${request.url} not found`,
        error: 'Not Found',
        statusCode: 404,
      });
    });
  }
  registerRoutes(app, config, jobs);
  return app;
}

if (import.meta.main) {
  const app = await createServer();
  try {
    await app.listen({ host: '127.0.0.1', port: Number(process.env.PORT ?? 3001) });
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
    await app.close();
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void app.close().catch(error => {
      app.log.error(error);
      process.exitCode = 1;
    }));
  }
}
