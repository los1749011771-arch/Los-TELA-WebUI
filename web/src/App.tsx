import { applyScene, currentScene, samplingSteps } from './lib/presets';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  api, errorMessage, type Config, type DoctorResponse, type Health, type JobRecord,
  type ModelDefaults, type RefModAsset, type RenderRequest, type ScannedModels, type UpscalerModel,
} from './api/client';
import { useJobStream } from './api/useJobStream';
import { FaceFixModal, type FaceSource } from './components/FaceFixModal';
import { Composition } from './components/Composition';
import { Modal } from './components/controls';
import { ModelSetupModal } from './components/ModelSetupModal';
import { RefModModal } from './components/RefModModal';
import { ModelRail, modelFields } from './components/ModelRail';
import { isActive, Monitor } from './components/Monitor';
import { SettingsDialog, UtilityBar } from './components/UtilityBar';
import { alignFrames, clampMegapixelsForMode, computeGridDimensions, nextSeedAfterRender, randomSeed, resolveRenderSeed, resolveWindowPreset } from './lib/math';
import { clearWorkbenchState, loadStandaloneDir, loadWorkbenchState, saveStandaloneDir, saveWorkbenchState, type WorkbenchState } from './lib/storage';

const createDefaultWorkbench = (): WorkbenchState => ({
  draft: {
    mode: 'T2VA', prompt: '', negativePrompt: '', aspect: '16:9', mp: '0.92', frames: 124,
    sampler: 'lcm', steps: '8', cfg: '1', seed: String(randomSeed()), seedControl: 'randomize', audioMode: 'generate',
  },
  media: {},
  modelPicks: { video: {}, image: {} },
  loraPicks: { video: [], image: [] },
  refmodPicks: [],
  acceleration: { quant: 'auto', spark: 'off', stepCache: 'off', windowPreset: 'auto' },
});

export default function App() {
  const [workbench, setWorkbench] = useState(() => loadWorkbenchState(createDefaultWorkbench()));
  const { draft, media, modelPicks, loraPicks, refmodPicks, acceleration } = workbench;
  const lastSaved = useRef(workbench);
  const [uploadCount, setUploadCount] = useState(0);
  const [health, setHealth] = useState<Health>();
  const [doctor, setDoctor] = useState<DoctorResponse>();
  const [doctorError, setDoctorError] = useState(false);
  const [config, setConfig] = useState<Config>();
  const [models, setModels] = useState<ScannedModels>();
  const [refmods, setRefmods] = useState<RefModAsset[]>([]);
  const [refmodModalOpen, setRefmodModalOpen] = useState(false);
  const [editingRefMod, setEditingRefMod] = useState<RefModAsset>();
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [settings, setSettings] = useState<Config>();
  const [setupOpen, setSetupOpen] = useState(false);
  const [standaloneDir, setStandaloneDir] = useState(loadStandaloneDir);
  const [faceSource,setFaceSource] = useState<FaceSource>();
  const [deleting, setDeleting] = useState<JobRecord>();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [shutdownOpen, setShutdownOpen] = useState(false);
  const [shutdownBusy, setShutdownBusy] = useState(false);
  const [shutdownDone, setShutdownDone] = useState(false);
  const [shutdownError, setShutdownError] = useState('');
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
    const defaultWorkbench = createDefaultWorkbench();
    lastSaved.current = defaultWorkbench;
    setWorkbench(defaultWorkbench);
    clearWorkbenchState();
    setError('');
  }

  const refresh = useCallback(async () => {
    setConnectionError('');
    const results = await Promise.allSettled([
      api.health().then(setHealth), api.config().then(setConfig), api.models().then(setModels),
      api.refmods().then(({ refmods }) => setRefmods(refmods)),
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
  const frames = alignFrames(draft.frames, draft.mode);
  const multiShot = !image && Boolean(draft.shotsEnabled && draft.shots && draft.shots.length >= 2);
  const shotFrames = multiShot ? (draft.shots ?? []).map(shot => alignFrames(shot.frames)) : [];
  const maxShotFrames = multiShot ? Math.max(...shotFrames) : frames;
  const { windowFrames, windowOverlap } = image ? {} : resolveWindowPreset(
    acceleration.windowPreset ?? 'auto', maxShotFrames, acceleration.windowFrames, acceleration.windowOverlap,
  );
  const refs = (image ? media.image : draft.mode === 'Ref2VA' ? media.refs : undefined)
    ?.map(({ absPath, kind }) => ({ absPath, kind }));
  const activeRefmods = refmodPicks.filter(pick => refmods.some(asset => asset.absPath === pick.absPath));
  const shots = multiShot ? (draft.shots ?? []).map((shot, index) => ({
    prompt: shot.prompt, frames: shotFrames[index], seed: Number(shot.seed), chain: index > 0 && shot.chain,
  })) : undefined;
  const request: RenderRequest = {
    ...dimensions,
    mode: draft.mode,
    prompt: multiShot ? '' : draft.prompt,
    negativePrompt: draft.negativePrompt || undefined,
    frames: multiShot ? shotFrames[0] : frames,
    checkpoint: selection.checkpoint || undefined,
    textEncoder: selection.textEncoder || undefined,
    videoVae: selection.videoVae || undefined,
    audioVae: selection.audioVae || undefined,
    imageVae: selection.imageVae || undefined,
    loras,
    refs,
    refmods: activeRefmods,
    canvas: media.canvas?.[0]?.absPath,
    mask: media.mask?.[0] ? { absPath: media.mask[0].absPath, invert: draft.maskInvert,
      grow: draft.maskGrow === undefined || draft.maskGrow === '' ? undefined : Number(draft.maskGrow),
      feather: draft.maskFeather === undefined || draft.maskFeather === '' ? undefined : Number(draft.maskFeather) } : undefined,
    denoise: draft.denoise === undefined || draft.denoise === '' ? undefined : Number(draft.denoise),
    diffDiffusion: draft.diffDiffusion,
    facefix: draft.facefix,
    shots,
    firstFrame: draft.mode === 'FL2VA' ? media.first?.[0]?.absPath : undefined,
    lastFrame: draft.mode === 'FL2VA' ? media.last?.[0]?.absPath : undefined,
    audio: image ? undefined : draft.audioMode === 'custom' ? media.audio?.[0]?.absPath : draft.audioMode,
    sampler: draft.sampler,
    steps: Number(samplingSteps(draft)),
    knots: draft.knots?.trim() ? draft.knots.trim() : undefined,
    cfg: Number(draft.cfg),
    seed: resolveRenderSeed(draft.seed, () => -1),
    quant: acceleration.quant,
    spark: acceleration.spark,
    stepCache: acceleration.stepCache,
    windowFrames,
    windowOverlap,
    upscaler: acceleration.upscaler,
    vramBudget: acceleration.vramBudget ?? config?.defaultVramBudget ?? '16gb',
  };

  async function render() {
    const validation = multiShot && shots?.some(shot => !shot.prompt.trim() || !Number.isInteger(shot.seed) || shot.seed < -1) ? '请为每个镜头填写提示词和有效种子。'
      : !request.prompt.trim() && !shots?.length ? '请输入正向提示词。'
      : request.mask && !request.canvas ? '遮罩需要先添加底图或原视频。'
      : request.facefix && (!request.canvas || !request.mask) ? '高清修脸需要底图和遮罩。'
      : draft.mode === 'FL2VA' && !request.firstFrame ? '请为 FL2VA 添加首帧。'
      : draft.mode === 'Ref2VA' && !refs?.some(ref => ref.kind !== 'audio') && !activeRefmods.length && !request.canvas ? '请添加参考图片、视频、RefMod 或底图。'
      : !image && draft.audioMode === 'custom' && !request.audio ? '请添加外部音频文件。'
      : '';
    if (validation) { setError(validation); return; }
    setError('');
    setBusy(true);
    try {
      const usedSeed = resolveRenderSeed(draft.seed);
      const { job } = await api.render({ ...request, seed: usedSeed });
      const seed = String(nextSeedAfterRender(usedSeed, draft.seedControl));
      setWorkbench(previous => ({ ...previous, draft: { ...previous.draft, seed } }));
      updateJob(job);
      setSelected(job.id);
    } catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function upscale(source: JobRecord, model: UpscalerModel) {
    setError('');
    setBusy(true);
    try {
      const { job } = await api.upscaleJob(source.id, {
        upscaler: { model, quant: acceleration.upscaler?.quant ?? 'auto' },
        vramBudget: request.vramBudget,
      });
      updateJob(job);
      setSelected(job.id);
    } catch (failure) { setError(errorMessage(failure)); }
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

  async function shutdownServer() {
    setShutdownBusy(true);
    setShutdownError('');
    try {
      await api.shutdown();
      setShutdownDone(true);
      setShutdownOpen(false);
    } catch (failure) {
      setShutdownError(errorMessage(failure));
    } finally {
      setShutdownBusy(false);
    }
  }

  const needsModels = models && (!models.checkpoints.length || !models.videoVaes.length || !models.textEncoders.length);

  function openModelSetup() {
    if (config) setSetupOpen(true);
    else void api.config().then(value => {
      setConfig(value);
      setSetupOpen(true);
    }).catch(error => setConnectionError(errorMessage(error)));
  }

  return <div className="app-shell">
    <UtilityBar health={health} doctor={doctor} doctorError={doctorError} locked={Boolean(active) || busy}
      onSettings={() => { if (config) setSettings(config); else void api.config().then(setSettings).catch(error => setConnectionError(errorMessage(error))); }}
      onModelSetup={openModelSetup}
      onRelease={async () => {
        const result = await api.freeVram();
        return result.message === 'Tela is idle' ? 'Tela 当前空闲。'
          : health?.engineMode === 'mock' ? '演示显存已释放。' : '显存已释放。';
      }}
      onShutdown={() => { setShutdownError(''); setShutdownOpen(true); }} />
    {shutdownDone && <div className="connection banner warning" role="status">
      <span>Tela WebUI 后台进程已结束并释放显存。如需再次使用，请重新双击「启动 Tela WebUI.bat」。</span>
    </div>}
    {connectionError && <div className="connection banner error" role="alert">
      <span>工作台加载失败。{connectionError}</span><button type="button" className="small" onClick={() => void refresh()}>重试</button>
    </div>}
    {needsModels && <div className="connection model-setup-banner">
      <span>当前模型目录缺少核心模型。可共享已有模型，或按清单下载。</span>
      <button type="button" className="small" onClick={openModelSetup}>打开模型向导</button>
    </div>}
    <div className="workbench">
      <ModelRail models={models} image={image} frames={maxShotFrames} selection={selection}
        setModel={(key, value) => setWorkbench(previous => ({
          ...previous, modelPicks: { ...previous.modelPicks, [group]: { ...previous.modelPicks[group], [key]: value } },
        }))}
        loras={loras} setLoras={values => setWorkbench(previous => ({
          ...previous, loraPicks: { ...previous.loraPicks, [group]: values },
        }))}
        refmods={refmods} refmodPicks={activeRefmods}
        setRefmodPicks={values => setWorkbench(previous => ({ ...previous, refmodPicks: values }))}
        onCreateRefMod={() => { setEditingRefMod(undefined); setRefmodModalOpen(true); }}
        onEditRefMod={asset => { setEditingRefMod(asset); setRefmodModalOpen(true); }}
        onDeleteRefMod={name => { void api.deleteRefMod(name).then(() => {
          const removed = refmods.find(item => item.name === name);
          setRefmods(previous => previous.filter(item => item.name !== name));
          if (removed) setWorkbench(previous => ({ ...previous, refmodPicks: previous.refmodPicks.filter(item => item.absPath !== removed.absPath) }));
        }).catch(failure => setError(errorMessage(failure))); }}
        acceleration={{ ...acceleration, vramBudget: request.vramBudget }}
        setAcceleration={patch => setWorkbench(previous => ({ ...previous, acceleration: { ...previous.acceleration, ...patch } }))} />
      <Composition onFaceFix={setFaceSource} scene={currentScene(workbench)} onScene={scene => setWorkbench(previous => applyScene(previous, scene))}
        draft={draft} update={patch => {
        setWorkbench(previous => {
          const nextDraft = { ...previous.draft, ...patch };
          return { ...previous, draft: { ...nextDraft, mp: clampMegapixelsForMode(nextDraft.mp, nextDraft.mode) } };
        });
        setError('');
      }}
        request={request} config={config} media={media}
        setMedia={(slot, items) => {
          setWorkbench(previous => ({ ...previous, media: { ...previous.media, [slot]: items },
            draft: (slot === 'canvas' || slot === 'mask') && !items.length
              ? { ...previous.draft, facefix: false } : previous.draft }));
          setError('');
        }}
        onUploadBusy={delta => setUploadCount(previous => previous + delta)} uploading={uploadCount > 0}
        ready={Boolean(config && health) && historyLoaded} active={Boolean(active)} busy={busy}
        error={error} onReset={resetWorkbench} onRender={() => void render()} onCancel={() => void cancel()} />
      <Monitor onFaceFix={setFaceSource} {...dimensions} job={displayed} jobs={jobs} stream={displayStream} loaded={historyLoaded}
        upscaling={busy}
        onSelect={setSelected}
        onReuseSeed={seed => setWorkbench(previous => ({
          ...previous, draft: { ...previous.draft, seed: String(seed), seedControl: 'fixed' },
        }))}
        onUpscale={(source, model) => void upscale(source, model)}
        onDelete={job => { setDeleteError(''); setDeleting(job); }} />
    </div>
    {faceSource && <FaceFixModal source={faceSource} request={request} onClose={()=>setFaceSource(undefined)}
      onQueued={job=>{ updateJob(job); setSelected(job.id); setFaceSource(undefined); }} />}
    {setupOpen && config && <ModelSetupModal config={config} models={models} standaloneDir={standaloneDir}
      onClose={() => setSetupOpen(false)}
      onPathChanged={(next, scanned) => {
        setConfig(next);
        setModels(scanned);
        void api.doctor().then(result => { setDoctor(result); setDoctorError(false); }, () => setDoctorError(true));
      }}
      onModelsScanned={setModels}
      onStandaloneInitialized={dir => { setStandaloneDir(dir); saveStandaloneDir(dir); }} />}
    {refmodModalOpen && <RefModModal editing={editingRefMod} onClose={() => setRefmodModalOpen(false)} onUploadBusy={delta => setUploadCount(previous => previous + delta)} onCreated={() => { void api.refmods().then(({ refmods }) => setRefmods(refmods)).catch(failure => setError(errorMessage(failure))); }} onSaved={(updated, previousAbsPath) => {
      if (previousAbsPath) setWorkbench(previous => ({ ...previous, refmodPicks: previous.refmodPicks.map(item => item.absPath === previousAbsPath ? { ...item, absPath: updated.absPath } : item) }));
      void api.refmods().then(({ refmods }) => setRefmods(refmods)).catch(failure => setError(errorMessage(failure)));
    }} />}
    {settings && <SettingsDialog initial={settings} onClose={() => setSettings(undefined)}
      onSave={async next => {
        const saved = await api.saveConfig(next);
        setConfig(saved);
        setWorkbench(previous => previous.acceleration.vramBudget === undefined ? previous : ({
          ...previous, acceleration: { ...previous.acceleration, vramBudget: undefined },
        }));
        void refresh();
      }} />}
    {deleting && <Modal title="删除历史记录" onClose={() => { if (!deleteBusy) setDeleting(undefined); }}>
      <div className="dialog-body stack">
        <p>要从历史记录中移除这条 {deleting.request.mode} 生成记录吗？</p>
        {deleteError && <p className="banner error" role="alert">{deleteError}</p>}
        <div className="dialog-actions"><button type="button" disabled={deleteBusy} onClick={() => setDeleting(undefined)}>保留记录</button>
          <button type="button" className="danger" disabled={deleteBusy} onClick={() => void deleteJob()}>{deleteBusy ? '正在删除…' : '删除记录'}</button></div>
      </div>
    </Modal>}
    {shutdownOpen && <Modal title="结束 Tela WebUI 进程" onClose={() => { if (!shutdownBusy) setShutdownOpen(false); }}>
      <div className="dialog-body stack">
        <p>确认彻底关闭后台 Node 服务与常驻推理引擎并释放所有显存吗？{active ? '当前有正在进行的任务，关闭将会中止它。' : ''}</p>
        {shutdownError && <p className="banner error" role="alert">{shutdownError}</p>}
        <div className="dialog-actions">
          <button type="button" disabled={shutdownBusy} onClick={() => setShutdownOpen(false)}>取消</button>
          <button type="button" className="danger" disabled={shutdownBusy} onClick={() => void shutdownServer()}>
            {shutdownBusy ? '正在关闭…' : '确认结束进程'}
          </button>
        </div>
      </div>
    </Modal>}
  </div>;
}
