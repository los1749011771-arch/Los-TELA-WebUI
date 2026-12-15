import { randomUUID } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir, errorMessage, hasCode, isObject, readJson, writeJson } from './config.js';
import { runRender } from './runner.js';
import { writableStoragePath } from './storage.js';
import { mediaKind, validateRenderRequest } from './tela-args.js';
import type { Config, JobRecord, SseEvent } from './types.js';

export function isTerminal(job: JobRecord): boolean {
  return job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled';
}

type Subscriber = (event: SseEvent) => void;
type ActiveJob = {
  id: string;
  controller: AbortController;
  latestPreview?: Extract<SseEvent, { type: 'preview' }>;
  latestProgress?: Extract<SseEvent, { type: 'progress' }>;
};
const logLimit = 300;

function storedJob(value: unknown): value is JobRecord {
  return isObject(value) && typeof value.id === 'string' && isObject(value.request) &&
    typeof value.createdAt === 'string' && typeof value.outputFilename === 'string' &&
    typeof value.outputPath === 'string' && typeof value.progress === 'number' &&
    (value.status === 'queued' || value.status === 'running' || value.status === 'completed' ||
      value.status === 'failed' || value.status === 'cancelled');
}

async function checkedOutputPath(job: JobRecord, config: Config): Promise<string> {
  const path = await writableStoragePath(job.outputPath, config);
  if (path !== job.outputPath) throw new Error('The job output path changed');
  return path;
}

export class JobQueue {
  private readonly records = new Map<string, JobRecord>();
  private readonly queued = new Map<string, Config>();
  private readonly listeners = new Map<string, Set<Subscriber>>();
  private readonly logs = new Map<string, SseEvent[]>();
  private active?: ActiveJob;
  private worker?: Promise<void>;
  private pending: Promise<unknown> = Promise.resolve();
  private closing = false;

  private constructor(private readonly file: string, private readonly onError: (error: unknown) => void) {}

  static async open(directory = dataDir, onError: (error: unknown) => void = console.error): Promise<JobQueue> {
    const queue = new JobQueue(join(directory, 'jobs.json'), onError);
    const history = await readJson(queue.file);
    if (history === undefined) return queue;
    if (!Array.isArray(history) || !history.every(storedJob)) throw new Error('Invalid job history');
    let changed = false;
    for (const job of history) {
      if (!isTerminal(job)) {
        job.status = 'failed';
        job.error = 'The server stopped before the job finished';
        job.finishedAt = new Date().toISOString();
        changed = true;
      }
      queue.records.set(job.id, job);
    }
    if (changed) await queue.persist();
    return queue;
  }

  get activeJobId(): string | null {
    return this.active?.id ?? null;
  }

  get(id: string): JobRecord | undefined {
    const job = this.records.get(id);
    return job && { ...job };
  }

  list(): JobRecord[] {
    return [...this.records.values()].reverse().map(job => ({ ...job }));
  }

  private transaction<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => undefined);
    return result;
  }

  private persist(): Promise<void> {
    return writeJson(this.file, [...this.records.values()]);
  }

  private async update(job: JobRecord): Promise<void> {
    const previous = this.records.get(job.id);
    this.records.set(job.id, job);
    try {
      await this.persist();
    } catch (error) {
      if (previous) this.records.set(previous.id, previous);
      else this.records.delete(job.id);
      throw error;
    }
  }

  private publish(id: string, event: SseEvent): void {
    if (event.type === 'log' && (this.listeners.has(id) || this.active?.id === id)) {
      const entries = this.logs.get(id) ?? [];
      entries.push(event);
      if (entries.length > logLimit) entries.shift();
      this.logs.set(id, entries);
    }
    for (const listener of this.listeners.get(id) ?? []) listener(event);
  }

  private finalEvent(job: JobRecord): SseEvent {
    return job.status === 'failed'
      ? { type: 'error', data: { message: job.error ?? 'Render failed', job } }
      : { type: 'done', data: { job } };
  }

  subscribe(id: string, listener: Subscriber): () => void {
    const job = this.get(id);
    if (!job) return () => {};
    listener({ type: 'status', data: { job } });
    for (const log of this.logs.get(id) ?? []) listener(log);
    const active = this.active?.id === id ? this.active : undefined;
    if (active?.latestProgress) listener(active.latestProgress);
    else listener({ type: 'progress', data: { progress: job.progress } });
    if (isTerminal(job)) {
      listener(this.finalEvent(job));
      return () => {};
    }
    if (active?.latestPreview) listener(active.latestPreview);
    const subscribers = this.listeners.get(id) ?? new Set<Subscriber>();
    this.listeners.set(id, subscribers);
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
      if (!subscribers.size) this.listeners.delete(id);
    };
  }

  async enqueue(value: unknown, config: Config): Promise<JobRecord> {
    const request = validateRenderRequest(value);
    const id = randomUUID();
    const isImage = request.mode === 'H3-Image' ||
      (request.mode === 'Upscale' && Boolean(request.upscaleInput) && mediaKind(request.upscaleInput!) === 'image');
    const outputFilename = `${id}.${isImage ? 'png' : 'mp4'}`;
    const outputPath = await writableStoragePath(join(config.outputsDir, outputFilename), config);
    const job: JobRecord = {
      id, request, status: 'queued', progress: 0, createdAt: new Date().toISOString(),
      outputFilename, outputPath,
    };
    await this.transaction(async () => {
      if (this.closing) throw new Error('The job queue is closing');
      await this.update(job);
      this.queued.set(id, config);
    });
    this.start();
    return { ...job };
  }

  private start(): void {
    if (this.closing || this.worker || !this.queued.size) return;
    this.worker = this.drain().catch(this.onError).finally(() => {
      this.worker = undefined;
      if (!this.active) this.start();
    });
  }

  private async drain(): Promise<void> {
    while (!this.closing) {
      const next = await this.transaction(async () => {
        const entry = this.queued.entries().next().value;
        if (!entry || this.closing) return undefined;
        const [id, config] = entry;
        const active: ActiveJob = { id, controller: new AbortController() };
        this.queued.delete(id);
        this.active = active;
        const current = this.records.get(id);
        if (!current) throw new Error('Queued job record is missing');
        const job: JobRecord = { ...current, status: 'running', startedAt: new Date().toISOString() };
        try {
          await this.update(job);
        } catch (error) {
          const failed: JobRecord = {
            ...job, status: 'failed', error: `Could not persist job history: ${errorMessage(error)}`,
            finishedAt: new Date().toISOString(),
          };
          this.records.set(id, failed);
          this.active = undefined;
          this.onError(error);
          this.publish(id, { type: 'status', data: { job: failed } });
          this.publish(id, this.finalEvent(failed));
          return { failed: true } as const;
        }
        this.publish(id, { type: 'status', data: { job: { ...job } } });
        return { job, config, active };
      });
      if (!next) return;
      if ('failed' in next) continue;
      const { job, config, active } = next;
      const { signal } = active.controller;
      let failure: string | undefined;
      try {
        await runRender(config, job, signal, event => {
          if (event.type === 'progress') {
            job.progress = event.data.progress;
            active.latestProgress = event;
          } else if (event.type === 'preview') {
            active.latestPreview = event;
          }
          this.publish(job.id, event);
        });
      } catch (error) {
        failure = errorMessage(error);
      }
      await this.transaction(async () => {
        const finalJob: JobRecord = {
          ...job, finishedAt: new Date().toISOString(),
          status: signal.aborted ? 'cancelled' : failure === undefined ? 'completed' : 'failed',
        };
        if (finalJob.status === 'completed') {
          finalJob.progress = 100;
          finalJob.outputUrl = `/api/outputs/${job.outputFilename}`;
        } else {
          await checkedOutputPath(job, config).then(path => rm(path, { force: true })).catch(this.onError);
          if (finalJob.status === 'failed') finalJob.error = failure;
        }
        try {
          await this.update(finalJob);
        } catch (error) {
          finalJob.status = 'failed';
          finalJob.error = `Could not persist job history: ${errorMessage(error)}`;
          this.records.set(job.id, finalJob);
          this.onError(error);
        }
        this.active = undefined;
        if (finalJob.status === 'completed') this.publish(job.id, { type: 'progress', data: { progress: 100 } });
        this.publish(job.id, { type: 'status', data: { job: finalJob } });
        this.publish(job.id, this.finalEvent(finalJob));
        // Keep recent logs for clients that connect after a fast render.
        if (this.logs.size > 20) {
          const oldest = this.logs.keys().next().value;
          if (oldest) this.logs.delete(oldest);
        }
      });
    }
  }

  async cancel(id: string): Promise<JobRecord | undefined> {
    const result = await this.transaction(async () => {
      const job = this.get(id);
      if (!job || isTerminal(job)) return { job };
      if (this.active?.id === id) {
        this.active.controller.abort(new Error('Render cancelled'));
        return { job, waitForCancellation: true };
      }
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      await this.update(job);
      this.queued.delete(id);
      this.publish(id, { type: 'status', data: { job } });
      this.publish(id, this.finalEvent(job));
      return { job };
    });
    if (result.waitForCancellation) {
      // The worker can continue processing queued jobs after this cancellation.
      const job = this.get(id);
      if (job && !isTerminal(job)) {
        await new Promise<void>(resolve => {
          let unsubscribe = () => {};
          unsubscribe = this.subscribe(id, event => {
            if (event.type === 'done' || event.type === 'error') {
              unsubscribe();
              resolve();
            }
          });
        });
      }
    }
    return this.get(id) ?? result.job;
  }

  delete(id: string, deleteOutput: boolean, config: Config): Promise<'missing' | 'busy' | 'deleted'> {
    return this.transaction(async () => {
      const job = this.records.get(id);
      if (!job) return 'missing';
      if (!isTerminal(job)) return 'busy';
      let stagedOutput: string | undefined;
      if (deleteOutput) {
        const path = await checkedOutputPath(job, config);
        const stagingPath = `${path}.${randomUUID()}.deleted`;
        try {
          await rename(path, stagingPath);
          stagedOutput = stagingPath;
        } catch (error) {
          if (!hasCode(error, 'ENOENT')) throw error;
        }
      }
      const previous = [...this.records];
      this.records.delete(id);
      try {
        await this.persist();
      } catch (error) {
        this.records.clear();
        for (const [previousId, record] of previous) this.records.set(previousId, record);
        if (stagedOutput) await rename(stagedOutput, job.outputPath).catch(this.onError);
        throw error;
      }
      if (stagedOutput) await rm(stagedOutput, { force: true }).catch(this.onError);
      this.logs.delete(id);
      return 'deleted';
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const id of [...this.queued.keys()]) await this.cancel(id);
    this.active?.controller.abort(new Error('Server shutting down'));
    await this.worker;
    await this.pending;
  }
}
