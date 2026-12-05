import type {
  Config, DoctorResponse, JobRecord, MediaKind, RenderRequest, ScannedModels, SseEvent,
} from '../../../server/src/types';

export type {
  Config, DoctorResponse, JobRecord, LoraSelection, MediaKind, ModelAsset, ModelDefaults,
  RenderMode, RenderRequest, ScannedModels, SseEvent, VramBudget,
} from '../../../server/src/types';

export interface Health {
  ok: boolean;
  engineMode: 'real' | 'mock';
  telaAvailable: boolean;
  telaVersion: string | null;
  activeJobId: string | null;
  serveRunning: boolean;
}

export interface UploadedMedia {
  id: string;
  filename: string;
  originalName?: string;
  absPath: string;
  kind: MediaKind;
  sizeBytes: number;
  url: string;
}

type VramResult = { ok: boolean; freedAt: string | null; message: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const message = body && typeof body === 'object' && 'message' in body && typeof body.message === 'string'
      ? body.message : `Request failed (HTTP ${response.status})`;
    throw new Error(message);
  }
  return response.status === 204 ? undefined as T : response.json();
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const jobPath = (id: string) => `/jobs/${encodeURIComponent(id)}`;
const eventTypes = ['log', 'progress', 'preview', 'status', 'done', 'error'] as const satisfies readonly SseEvent['type'][];

export const api = {
  health: () => request<Health>('/health'),
  doctor: () => request<DoctorResponse>('/doctor'),
  config: () => request<Config>('/config'),
  saveConfig: (config: Partial<Config>) => request<Config>('/config', json('PUT', config)),
  models: () => request<ScannedModels>('/models'),
  upload(file: File) {
    const body = new FormData();
    body.append('file', file);
    return request<UploadedMedia>('/uploads', { method: 'POST', body });
  },
  jobs: () => request<{ jobs: JobRecord[] }>('/jobs'),
  render: (payload: RenderRequest) => request<{ job: JobRecord }>('/jobs', json('POST', payload)),
  cancel: (id: string) => request<{ job: JobRecord }>(`${jobPath(id)}/cancel`, { method: 'POST' }),
  deleteJob: (id: string, deleteOutput = false) =>
    request<void>(`${jobPath(id)}?deleteOutput=${deleteOutput}`, { method: 'DELETE' }),
  freeVram: () => request<VramResult>('/vram/free', { method: 'POST' }),
  stream(id: string, receive: (event: SseEvent) => void, onConnection: (connected: boolean) => void) {
    const source = new EventSource(`/api${jobPath(id)}/stream`);
    source.onopen = () => onConnection(true);
    for (const type of eventTypes) {
      source.addEventListener(type, event => {
        if (!(event instanceof MessageEvent)) {
          onConnection(false);
          return;
        }
        const data: unknown = JSON.parse(event.data);
        if (type === 'done' || type === 'error') source.close();
        receive({ type, data } as SseEvent);
      });
    }
    return () => source.close();
  },
};

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
