import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  api, errorMessage, type Config, type DoctorResponse, type Health, type JobRecord,
  type ModelDefaults, type RenderRequest, type ScannedModels,
} from './api/client';
import { useJobStream } from './api/useJobStream';
import { Composition } from './components/Composition';
import { Modal } from './components/controls';
import { ModelRail, modelFields } from './components/ModelRail';
import { isActive, Monitor } from './components/Monitor';
import { SettingsDialog, UtilityBar } from './components/UtilityBar';
import { alignFrames, clampMegapixelsForMode, computeGridDimensions } from './lib/math';
import { clearWorkbenchState, loadWorkbenchState, saveWorkbenchState, type WorkbenchState } from './lib/storage';

const defaultWorkbench: WorkbenchState = {
  draft: {
    mode: 'T2VA', prompt: '', negativePrompt: '', aspect: '16:9', mp: '0.92', frames: 124,
    sampler: 'lcm', steps: '8', cfg: '1', seed: '-1', audioMode: 'generate',
  },
  media: {},
  modelPicks: { video: {}, image: {} },
  loraPicks: { video: [], image: [] },
  acceleration: { quant: 'auto', spark: 'off', stepCache: 'off' },
};

export default function App() {
  const [workbench, setWorkbench] = useState(() => loadWorkbenchState(defaultWorkbench));
  const { draft, media, modelPicks, loraPicks, acceleration } = workbench;
  const lastSaved = useRef(workbench);
  const [uploadCount, setUploadCount] = useState(0);
  const [health, setHealth] = useState<Health>();
  const [doctor, setDoctor] = useState<DoctorResponse>();
  const [doctorError, setDoctorError] = useState(false);
  const [config, setConfig] = useState<Config>();
  const [models, setModels] = useState<ScannedModels>();
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [settings, setSettings] = useState<Config>();
  const [deleting, setDeleting] = useState<JobRecord>();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  useLayoutEffect(() => {
    if (workbench === lastSaved.current) return;
    const save = () => {
      if (workbench === lastSaved.current) return;
      saveWorkbenchState(workbench);
      lastSaved.current = workbench;
    };
    const timer = window.setTimeout(save, 200);
    window.addEventListener('pagehide', save);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', save);
    };
  }, [workbench]);

  function resetWorkbench() {
    lastSaved.current = defaultWorkbench;
    setWorkbench(defaultWorkbench);
    clearWorkbenchState();
    setError('');
  }

  const refresh = useCallback(async () => {
    setConnectionError('');
    const results = await Promise.allSettled([
      api.health().then(setHealth), api.config().then(setConfig), api.models().then(setModels),
      api.jobs().then(({ jobs }) => { setJobs(jobs); setHistoryLoaded(true); }),
      api.doctor().then(result => { setDoctor(result); setDoctorError(false); }, () => setDoctorError(true)),
    ]);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) setConnectionError(errorMessage(failed.reason));
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const updateJob = useCallback((job: JobRecord) => {
    setJobs(previous => previous.some(item => item.id === job.id)
      ? previous.map(item => item.id === job.id ? job : item)
      : [job, ...previous]);
  }, []);

  const active = jobs.find(job => job.status === 'running') ?? [...jobs].reverse().find(isActive);
  const displayed = jobs.find(job => job.id === selected) ?? active ?? jobs[0];
  const activeStream = useJobStream(active?.id, updateJob);
  const historyStream = useJobStream(displayed?.id === active?.id ? undefined : displayed?.id, updateJob);
  const displayStream = displayed?.id === active?.id ? activeStream : historyStream;
  const image = draft.mode === 'H3-Image';
  const group = image ? 'image' : 'video';
  const selection: ModelDefaults = {};
  for (const [key, category] of modelFields) {
    const picked = modelPicks[group][key];
    const available = picked === '' || (key === 'imageVae' && (picked === 'auto' || picked === 'off')) ||
      models?.[category].some(asset => asset.absPath === picked);
    selection[key] = available ? picked : models?.defaults[group][key];
  }
  const loras = loraPicks[group].filter(lora => models?.loras.some(asset => asset.absPath === lora.absPath));
  const dimensions = computeGridDimensions(draft.aspect, Number(draft.mp));
  const refs = (image ? media.image : draft.mode === 'Ref2VA' ? media.refs : undefined)
    ?.map(({ absPath, kind }) => ({ absPath, kind }));
  const request: RenderRequest = {
    ...dimensions,
    mode: draft.mode,
    prompt: draft.prompt,
    negativePrompt: draft.negativePrompt || undefined,
    frames: alignFrames(draft.frames, draft.mode),
    checkpoint: selection.checkpoint || undefined,
    textEncoder: selection.textEncoder || undefined,
    videoVae: selection.videoVae || undefined,
    audioVae: selection.audioVae || undefined,
    imageVae: selection.imageVae || undefined,
    loras,
    refs,
    firstFrame: draft.mode === 'FL2VA' ? media.first?.[0]?.absPath : undefined,
    lastFrame: draft.mode === 'FL2VA' ? media.last?.[0]?.absPath : undefined,
    audio: image ? undefined : draft.audioMode === 'custom' ? media.audio?.[0]?.absPath : draft.audioMode,
    sampler: draft.sampler,
    steps: Number(draft.steps),
    cfg: Number(draft.cfg),
    seed: Number(draft.seed),
    ...acceleration,
    vramBudget: acceleration.vramBudget ?? config?.defaultVramBudget ?? '16gb',
  };

  async function render() {
    const validation = !request.prompt.trim() ? 'Enter a positive prompt.'
      : draft.mode === 'FL2VA' && !request.firstFrame ? 'Add a first frame to render in FL2VA.'
      : draft.mode === 'Ref2VA' && !refs?.some(ref => ref.kind !== 'audio') ? 'Add at least one image or video reference.'
      : !image && draft.audioMode === 'custom' && !request.audio ? 'Add an external audio file.'
      : '';
    if (validation) { setError(validation); return; }
    setError('');
    setBusy(true);
    try {
      const { job } = await api.render(request);
      updateJob(job);
      setSelected(job.id);
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function cancel() {
    if (!active) return;
    setError('');
    setBusy(true);
    try { updateJob((await api.cancel(active.id)).job); }
    catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function deleteJob() {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await api.deleteJob(deleting.id);
      setJobs(previous => previous.filter(job => job.id !== deleting.id));
      setSelected(previous => previous === deleting.id ? undefined : previous);
      setDeleting(undefined);
    } catch (error) { setDeleteError(errorMessage(error)); }
    finally { setDeleteBusy(false); }
  }

  return <div className="app-shell">
    <UtilityBar health={health} doctor={doctor} doctorError={doctorError} locked={Boolean(active) || busy}
      onSettings={() => { if (config) setSettings(config); else void api.config().then(setSettings).catch(error => setConnectionError(errorMessage(error))); }}
      onRelease={async () => (await api.freeVram()).message} />
    {connectionError && <div className="connection banner error" role="alert">
      <span>Could not load the workbench. {connectionError}</span><button type="button" className="small" onClick={() => void refresh()}>Retry</button>
    </div>}
    <div className="workbench">
      <ModelRail models={models} image={image} selection={selection}
        setModel={(key, value) => setWorkbench(previous => ({
          ...previous, modelPicks: { ...previous.modelPicks, [group]: { ...previous.modelPicks[group], [key]: value } },
        }))}
        loras={loras} setLoras={values => setWorkbench(previous => ({
          ...previous, loraPicks: { ...previous.loraPicks, [group]: values },
        }))}
        acceleration={{ ...acceleration, vramBudget: request.vramBudget }}
        setAcceleration={patch => setWorkbench(previous => ({ ...previous, acceleration: { ...previous.acceleration, ...patch } }))} />
      <Composition draft={draft} update={patch => {
        setWorkbench(previous => {
          const nextDraft = { ...previous.draft, ...patch };
          return { ...previous, draft: { ...nextDraft, mp: clampMegapixelsForMode(nextDraft.mp, nextDraft.mode) } };
        });
        setError('');
      }}
        request={request} config={config} media={media}
        setMedia={(slot, items) => {
          setWorkbench(previous => ({ ...previous, media: { ...previous.media, [slot]: items } }));
          setError('');
        }}
        onUploadBusy={delta => setUploadCount(previous => previous + delta)} uploading={uploadCount > 0}
        ready={Boolean(config && health) && historyLoaded} active={Boolean(active)} busy={busy}
        error={error} onReset={resetWorkbench} onRender={() => void render()} onCancel={() => void cancel()} />
      <Monitor {...dimensions} job={displayed} jobs={jobs} stream={displayStream} loaded={historyLoaded}
        onSelect={setSelected} onDelete={job => { setDeleteError(''); setDeleting(job); }} />
    </div>
    {settings && <SettingsDialog initial={settings} onClose={() => setSettings(undefined)}
      onSave={async next => {
        const saved = await api.saveConfig(next);
        setConfig(saved);
        setWorkbench(previous => previous.acceleration.vramBudget === undefined ? previous : ({
          ...previous, acceleration: { ...previous.acceleration, vramBudget: undefined },
        }));
        void refresh();
      }} />}
    {deleting && <Modal title="Delete History Entry" onClose={() => { if (!deleteBusy) setDeleting(undefined); }}>
      <div className="dialog-body stack">
        <p>Remove this {deleting.request.mode} render from history?</p>
        {deleteError && <p className="banner error" role="alert">{deleteError}</p>}
        <div className="dialog-actions"><button type="button" disabled={deleteBusy} onClick={() => setDeleting(undefined)}>Keep Entry</button>
          <button type="button" className="danger" disabled={deleteBusy} onClick={() => void deleteJob()}>{deleteBusy ? 'Deleting…' : 'Delete Entry'}</button></div>
      </div>
    </Modal>}
  </div>;
}
