import fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { ConfigStore, dataDir, repoDir } from './config.js';
import { JobQueue } from './jobs.js';
import { registerRoutes } from './routes/index.js';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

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
