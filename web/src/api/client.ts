import type {
  Config, DoctorResponse, JobRecord, MediaKind, RenderRequest, ScannedModels, SseEvent, UpscalerOptions, VramBudget,
} from '../../../server/src/types';

import { localizeError } from '../lib/locale';

export { localizeError as errorMessage };
export { samplers, upscalerModels } from '../../../server/src/types';

export type {
  Config, DoctorResponse, JobRecord, LoraSelection, MediaKind, ModelAsset, ModelDefaults,
  RenderMode, RenderRequest, SamplerType, ScannedModels, SseEvent, UpscalerColorFix,
  UpscalerModel, UpscalerOptions, UpscalerQuant, VramBudget,
  MaskOptions, StoryboardShot, RefModSelection, RefModAsset, RefModMediaMeta, RefModMeta, CreateRefModPayload, UpdateRefModPayload,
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

export interface ModelCatalogItem {
  id: string;
  name: string;
  categoryLabel: string;
  sizeLabel: string;
  targetSubdir: string;
  filename: string;
  required: boolean;
  description: string;
  officialUrl: string;
  mirrorUrl: string;
  installed: boolean;
}

export interface ModelCatalog {
  modelsDir: string;
  items: ModelCatalogItem[];
}

type FolderSelection = { cancelled: true } | { cancelled: false; path: string };

type VramResult = { ok: boolean; freedAt: string | null; message: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init).catch(() => { throw new Error('无法连接本地服务，请确认服务已启动。'); });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const message = body && typeof body === 'object' && 'message' in body && typeof body.message === 'string'
      ? body.message : `请求失败（HTTP ${response.status}）`;
    throw new Error(localizeError(message, `请求失败（HTTP ${response.status}），请检查设置后重试。`));
  }
  return response.status === 204 ? undefined as T : response.json();
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const jobPath = (id: string) => `/jobs/${encodeURIComponent(id)}`;
const eventTypes = ['log', 'progress', 'preview', 'status', 'done', 'error'] as const satisfies readonly SseEvent['type'][];

export const api = {
  scanFaces: (source: {jobId?: string; filename?: string}, signal: AbortSignal) =>
    request<import('../../../server/src/types').FaceScan>('/face-mask', { ...json('POST', source), signal }),
  faceMask: (options: {scanId:string; ids:number[]; expand:number; feather:number}, signal:AbortSignal) =>
    request<{absPath:string; url:string}>('/face-mask', { ...json('POST', options), signal }),
  health: () => request<Health>('/health'),
  doctor: () => request<DoctorResponse>('/doctor'),
  config: () => request<Config>('/config'),
  saveConfig: (config: Partial<Config>) => request<Config>('/config', json('PUT', config)),
  models: () => request<ScannedModels>('/models'),
  refmods: () => request<{ refmods: import('../../../server/src/types').RefModAsset[] }>('/refmods'),
  createRefMod: (payload: import('../../../server/src/types').CreateRefModPayload) =>
    request<{ refmod: import('../../../server/src/types').RefModAsset }>('/refmods', json('POST', payload)),
  updateRefMod: (originalName: string, payload: import('../../../server/src/types').UpdateRefModPayload) =>
    request<{ refmod: import('../../../server/src/types').RefModAsset }>(`/refmods/${encodeURIComponent(originalName)}`, json('PUT', payload)),
  deleteRefMod: (name: string) => request<{ ok: boolean }>(`/refmods/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  modelCatalog: () => request<ModelCatalog>('/models/catalog'),
  initModelsDir: (dir?: string) =>
    request<{ config: Config; models: ScannedModels }>('/models/init-dir', json('POST', { dir })),
  pickFolder: () => request<FolderSelection>('/system/pick-folder', { method: 'POST' }),
  openFolder: (kind: 'models' | 'outputs', subdir?: string) =>
    request<{ ok: boolean }>('/system/open-folder', json('POST', { kind, subdir })),
  upload(file: File) {
    const body = new FormData();
    body.append('file', file);
    return request<UploadedMedia>('/uploads', { method: 'POST', body });
  },
  jobs: () => request<{ jobs: JobRecord[] }>('/jobs'),
  render: (payload: RenderRequest) => request<{ job: JobRecord }>('/jobs', json('POST', payload)),
  upscaleJob: (id: string, payload: { upscaler: UpscalerOptions; vramBudget?: VramBudget }) =>
    request<{ job: JobRecord }>(`${jobPath(id)}/upscale`, json('POST', payload)),
  cancel: (id: string) => request<{ job: JobRecord }>(`${jobPath(id)}/cancel`, { method: 'POST' }),
  deleteJob: (id: string, deleteOutput = false) =>
    request<void>(`${jobPath(id)}?deleteOutput=${deleteOutput}`, { method: 'DELETE' }),
  freeVram: () => request<VramResult>('/vram/free', { method: 'POST' }),
  shutdown: () => request<{ ok: boolean; message: string }>('/system/shutdown', { method: 'POST' }),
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
;
