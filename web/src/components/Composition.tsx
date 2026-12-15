import { samplingSteps, sceneLabels, sceneOptions, type Scene } from '../lib/presets';
import { useState, type FormEvent } from 'react';
import { ChevronDown, Clapperboard, Copy, Dices, Minus, Play, Plus, Square, Terminal } from 'lucide-react';
import { errorMessage, samplers, type Config, type RenderMode, type RenderRequest, type SamplerType, type UploadedMedia } from '../api/client';
import { alignFrames, aspects, buildCliPreview, framesToSeconds, MAX_SEED, megapixelsForMode, randomSeed, secondsToAlignedFrames, seedControls, type Aspect, type Megapixels, type SeedControl } from '../lib/math';
import { clearFieldError, localizeInvalidField, Segments, Select } from './controls';
import { UploadSlot } from './UploadSlot';

const modes = ['T2VA', 'FL2VA', 'Ref2VA', 'H3-Image'] as const;
const samplerLabels: Record<SamplerType, string> = {
  lcm: 'LCM', euler: 'Euler', piflow: 'PiFlow', res_2s: 'RES 2S (2阶RK)', res_multistep: 'Res 多步',
  er_sde: 'ER SDE', euler_ancestral: 'Euler 祖先', dpmpp_2m: 'DPM++ 2M',
  dpmpp_2m_sde: 'DPM++ 2M SDE', dpmpp_3m_sde: 'DPM++ 3M SDE',
};
const samplerOptions = samplers.map(value => ({ value, label: samplerLabels[value] }));
const seedControlLabels: Record<SeedControl, string> = {
  randomize: '随机', fixed: '固定', increment: '增加', decrement: '减少',
};
const seedControlNotes: Record<SeedControl, string> = {
  randomize: '下次生成使用新的随机种子。',
  fixed: '下次生成沿用本次种子。',
  increment: '下次种子加 1，达到上限后回到 0。',
  decrement: '下次种子减 1，达到 0 后回到上限。',
};

export type MediaSlot = 'first' | 'last' | 'refs' | 'image' | 'audio' | 'canvas' | 'mask';
export type Media = Partial<Record<MediaSlot, UploadedMedia[]>>;
export type AudioMode = 'generate' | 'forced' | 'none' | 'custom';
export interface Draft {
  mode: RenderMode;
  prompt: string;
  negativePrompt: string;
  aspect: Aspect;
  mp: Megapixels;
  frames: number;
  sampler: NonNullable<RenderRequest['sampler']>;
  steps: string;
  knots?: string;
  customScene?: boolean;
  cfg: string;
  seed: string;
  seedControl: SeedControl;
  audioMode: AudioMode;
  maskInvert?: boolean;
  maskGrow?: string;
  maskFeather?: string;
  denoise?: string;
  diffDiffusion?: 'auto' | 'on' | 'off';
  facefix?: boolean;
  shotsEnabled?: boolean;
  shots?: Array<{ prompt: string; frames: number; seed: string; chain: boolean }>;
}

export function Composition({ onFaceFix, scene, onScene, draft, update, request, config, media, setMedia, onUploadBusy, uploading,
  active, busy, ready, error, onReset, onRender, onCancel }: {
  onFaceFix: (source: UploadedMedia) => void;
  scene: Scene; onScene: (scene: Scene) => void;
  draft: Draft; update: (patch: Partial<Draft>) => void; request: RenderRequest; config?: Config;
  media: Media; setMedia: (slot: MediaSlot, items: UploadedMedia[]) => void; onUploadBusy: (delta: number) => void;
  uploading: boolean; active: boolean; busy: boolean; ready: boolean; error: string;
  onReset: () => void; onRender: () => void; onCancel: () => void;
}) {
  const [cliOpen, setCliOpen] = useState(false);
  const [copied, setCopied] = useState('');
  const [timingEdit, setTimingEdit] = useState<{ value: string; field: 'frames' | 'duration' }>();
  const [shotTimingEdit, setShotTimingEdit] = useState<Record<number, string>>({});
  const image = draft.mode === 'H3-Image';
  const multiShot = !image && Boolean(draft.shotsEnabled && draft.shots && draft.shots.length >= 2);
  const shots = multiShot ? draft.shots ?? [] : [];
  const totalShotFrames = shots.reduce((total, shot) => total + alignFrames(shot.frames), 0);
  const seconds = framesToSeconds(request.frames).toFixed(2);
  const cli = buildCliPreview(request, config);
  const slot = (key: MediaSlot) => ({ items: media[key] ?? [], onChange: (items: UploadedMedia[]) => setMedia(key, items), onBusy: onUploadBusy });

  const changeTiming = (value: string, field: 'frames' | 'duration') => {
    setTimingEdit({ value, field });
    const number = Number(value);
    if (value && Number.isFinite(number) && number >= 0) {
      update({ frames: field === 'frames' ? alignFrames(number) : secondsToAlignedFrames(number) });
    }
  };

  const changeShotDuration = (index: number, value: string) => {
    setShotTimingEdit(previous => ({ ...previous, [index]: value }));
    const seconds = Number(value);
    if (value && Number.isFinite(seconds) && seconds >= 0) {
      update({ shots: shots.map((shot, i) => i === index ? { ...shot, frames: secondsToAlignedFrames(seconds) } : shot) });
    }
  };

  const removeShot = (index: number) => {
    const remaining = shots.filter((_, i) => i !== index);
    setShotTimingEdit({});
    if (remaining.length <= 1) {
      update({ shotsEnabled: false, shots: [], prompt: remaining[0]?.prompt ?? draft.prompt,
        frames: remaining[0] ? alignFrames(remaining[0].frames) : draft.frames });
    } else {
      update({ shots: remaining.map((shot, i) => i === 0 ? { ...shot, chain: false } : shot) });
    }
  };

  async function copyCli() {
    try {
      await navigator.clipboard.writeText(cli);
      setCopied('已复制');
    } catch (error) {
      setCopied(errorMessage(error, '复制失败，可展开命令后手动复制。'));
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!active && !busy && !uploading && ready) {
      setCopied('');
      onRender();
    }
  }

  return <main id="composition" className="composition" tabIndex={-1}>
    <div className="panel-head">
      <h2><Clapperboard aria-hidden="true" /> 创作主控区</h2>
      <div className="section-head">
        <a className="monitor-jump" href="#monitor">查看监视器</a>
        <button type="button" className="small muted" disabled={uploading} onClick={() => {
          setTimingEdit(undefined);
          setShotTimingEdit({});
          setCopied('');
          onReset();
        }}>重置</button>
      </div>
    </div>
    <form id="render-form" className="render-form" autoComplete="off" onSubmit={submit} onInvalidCapture={localizeInvalidField} onInput={clearFieldError}>
      <div className="composition-scroll">
        <section className="panel-section stack">
          <Segments label="生成模式" value={draft.mode} options={modes} onChange={mode => update({ mode })} />
          {draft.mode === 'FL2VA' && <div className="fields two">
            <UploadSlot {...slot('first')} label="首帧" hint="必填 · 图片" kinds={['image']} />
            <UploadSlot {...slot('last')} label="尾帧" hint="可选 · 图片" kinds={['image']} />
          </div>}
          {draft.mode === 'Ref2VA' && <UploadSlot {...slot('refs')} label="添加参考素材" hint="支持图片、视频或音频" kinds={['image', 'video', 'audio']} multiple />}
          {image && <UploadSlot {...slot('image')} label="参考图" hint="可选 · 图片" kinds={['image']} />}

          {multiShot ? <div className="storyboard-editor stack">
            <div className="storyboard-heading"><h3>多镜头分镜 · 共 {shots.length} 镜</h3><span className="field-note">按镜头顺序渲染并自动拼接</span></div>
            {shots.map((shot, index) => {
              const aligned = alignFrames(shot.frames);
              return <div className="shot-card" key={index}>
                <div className="section-head"><strong>镜头 {index + 1}</strong><button type="button" className="small muted" aria-label={`删除镜头 ${index + 1}`} onClick={() => removeShot(index)}>删除</button></div>
                <label className="field"><span className="label">镜头提示词</span><textarea name={`shotPrompt${index}`} rows={3} required placeholder="描述这个镜头的画面、动作和声音…" value={shot.prompt} onChange={event => update({ shots: shots.map((item, i) => i === index ? { ...item, prompt: event.target.value } : item) })} /></label>
                <div className="fields two"><label className="field"><span className="label">时长（秒）</span><input name={`shotDuration${index}`} type="number" min={0} step="any" value={shotTimingEdit[index] ?? framesToSeconds(aligned).toFixed(2)} onBlur={() => setShotTimingEdit(previous => { const next = { ...previous }; delete next[index]; return next; })} onChange={event => changeShotDuration(index, event.target.value)} /></label>
                  <label className="field"><span className="label">种子</span><input name={`shotSeed${index}`} type="number" min={-1} step={1} required value={shot.seed} onChange={event => update({ shots: shots.map((item, i) => i === index ? { ...item, seed: event.target.value } : item) })} /></label></div>
                <p className="field-note mono">实际 {framesToSeconds(aligned).toFixed(2)} 秒 · {aligned} 帧（17k + 5）</p>
                {index > 0 && <label className="check-row"><input type="checkbox" checked={shot.chain} onChange={event => update({ shots: shots.map((item, i) => i === index ? { ...item, chain: event.target.checked } : item) })} />衔接上一镜</label>}
                {index > 0 && shot.chain && media.refs?.some(ref => ref.kind === 'image' || ref.kind === 'video') &&
                  <p className="field-note">衔接上一镜将以上一镜尾帧作首帧，该镜自动停用原始参考图；如需同时锁脸可挂载左侧 RefMod。</p>}
              </div>;
            })}
            <button type="button" className="small storyboard-add" disabled={shots.length >= 32} onClick={() => update({ shots: [...shots, { prompt: '', frames: alignFrames(draft.frames), seed: '-1', chain: true }] })}>+ 添加镜头</button>
          </div> : <div className="prompt-editor stack">
            <label className="field">
              <span className="section-head"><span className="label">正向提示词</span><span className="muted mono">{draft.prompt.length} 字符</span></span>
              <textarea name="prompt" required rows={6} placeholder="描述画面、动作和声音…" value={draft.prompt} onChange={event => update({ prompt: event.target.value })} />
            </label>
            {!image && <button type="button" className="small storyboard-add" onClick={() => { const frames = alignFrames(draft.frames); setShotTimingEdit({}); update({ shotsEnabled: true, shots: [
              { prompt: draft.prompt, frames, seed: '-1', chain: false },
              { prompt: '', frames, seed: '-1', chain: true },
            ] }); }}>+ 添加下一个镜头</button>}
          </div>}
          <details className="disclosure negative">
            <summary>负向提示词</summary>
            <textarea name="negativePrompt" aria-label="负向提示词" rows={3} placeholder="描述想避免的画面元素…" value={draft.negativePrompt}
              onChange={event => update({ negativePrompt: event.target.value })} />
          </details>
          <details className="disclosure creator-disclosure">
            <summary>局部重绘 / 修脸 {media.canvas?.length ? <span className="status-pill">已添加底图</span> : null}</summary>
            <div className="stack disclosure-content">
              <UploadSlot {...slot('canvas')} label="底图 / 原视频 (Canvas)" kinds={image ? ['image'] : ['image', 'video']} />
              <button type="button" disabled={!media.canvas?.[0] || uploading}
                onClick={()=>{ if(media.canvas?.[0]) onFaceFix(media.canvas[0]); }}>自动人脸遮罩与高清修脸</button>
              <UploadSlot {...slot('mask')} label="遮罩 (Mask)" kinds={image ? ['image'] : ['image', 'video']} hint="白色重绘 · 黑色保留 · 灰色羽化" />
              <div className="fields three">
                <label className="field"><span className="label">重绘幅度 (Denoise 0..1)</span><input name="denoise" type="number" min={0} max={1} step="any" value={draft.denoise ?? ''} onChange={event => update({ denoise: event.target.value })} /></label>
                <label className="field"><span className="label">羽化 (Feather px)</span><input name="maskFeather" type="number" min={0} max={512} step={1} value={draft.maskFeather ?? ''} onChange={event => update({ maskFeather: event.target.value })} /></label>
                <label className="field"><span className="label">扩展 (Grow px)</span><input name="maskGrow" type="number" min={0} max={512} step={1} value={draft.maskGrow ?? ''} onChange={event => update({ maskGrow: event.target.value })} /></label>
              </div>
              <Select label="差分扩散" value={draft.diffDiffusion ?? 'auto'} options={[{ value: 'auto', label: '自动' }, { value: 'on', label: '开启' }, { value: 'off', label: '关闭' }]} onChange={diffDiffusion => update({ diffDiffusion })} />
              <label className="check-row"><input type="checkbox" checked={draft.maskInvert ?? false} onChange={event => update({ maskInvert: event.target.checked })} />反转遮罩</label>
              <label className="check-row"><input type="checkbox" checked={draft.facefix ?? false} disabled={!media.canvas?.length || !media.mask?.length} onChange={event => update({ facefix: event.target.checked })} />高清修脸 (--facefix)</label>
              {(!media.canvas?.length || !media.mask?.length) && <p className="field-note">修脸需要先添加底图和遮罩。</p>}
            </div>
          </details>
        </section>

        <section className="panel-section stack" aria-labelledby="output-title">
          <div className="section-head"><h3 id="output-title">输出规格</h3><span className="label grid-note">32 px 对齐</span></div>
          <div className="fields geometry">
            <Select label="画幅比例" value={draft.aspect} options={aspects} onChange={aspect => update({ aspect })} />
            <Select label="像素量 (MP)" value={draft.mp} options={megapixelsForMode(draft.mode).map(value => ({ value, label: `${value} MP` }))}
              onChange={mp => update({ mp })} />
            <div className="field">
              <span className="label">输出分辨率</span>
              <output className="readout mono" aria-label="对齐后的输出分辨率">{request.width} × {request.height}</output>
            </div>
          </div>
          {multiShot ? <div className="storyboard-summary timing-note mono" role="status">
            <span>共 {shots.length} 镜</span><span>预计总时长 {framesToSeconds(totalShotFrames).toFixed(2)} 秒</span>
            <span>共 {totalShotFrames} 帧 · 时长由各镜头单独控制</span>
          </div> : <><div className="fields two">
            <div className="field">
              <label className="label" htmlFor="frames">帧数</label>
              <div className="compound">
                <button type="button" className="icon-button" aria-label="减少帧数" disabled={image || request.frames <= 5}
                  onClick={() => update({ frames: alignFrames(request.frames - 17) })}><Minus aria-hidden="true" /></button>
                <input id="frames" name="frames" type="number" min={image ? 1 : 5} disabled={image} value={image ? 1 : timingEdit?.field === 'frames' ? timingEdit.value : request.frames}
                  onBlur={() => setTimingEdit(undefined)} onChange={event => changeTiming(event.target.value, 'frames')} />
                <button type="button" className="icon-button" aria-label="增加帧数" disabled={image}
                  onClick={() => update({ frames: alignFrames(request.frames + 17) })}><Plus aria-hidden="true" /></button>
              </div>
            </div>
            <label className="field"><span className="label">时长 · {image ? '静态图像' : '24 FPS'}</span>
              <span className="compound suffix"><input name="duration" type="number" min={0} step="any" disabled={image}
                value={image ? '' : timingEdit?.field === 'duration' ? timingEdit.value : seconds}
                onBlur={() => setTimingEdit(undefined)} onChange={event => changeTiming(event.target.value, 'duration')} />
                <span className="muted mono">{image ? '—' : '秒'}</span></span>
            </label>
          </div>
          <p className="timing-note mono" role="status">{image ? '固定为 1 帧' : `${request.frames} 帧 · ${seconds} 秒 · 按 17k + 5 对齐`}</p></>}
        </section>

        <section className="panel-section stack" aria-labelledby="sample-title">
          <h3 id="sample-title">采样参数</h3>
          {!image && <div className="field">
            <span className="label">场景预设</span>
            <Segments label="场景预设" options={sceneOptions} labels={sceneLabels} value={scene} onChange={onScene} />
            <small aria-live="polite">{scene === 'action' ? 'ER SDE · 15 步 · 单窗不重复 · 步间缓存已关闭'
              : scene === 'balanced' ? 'LCM · 8 步 · 自动分窗 · 步间缓存已关闭'
              : '保留当前参数，可继续调整采样、分窗和步间缓存。'}</small>
          </div>}
          <div className="fields three">
            <Select label="采样器" value={draft.sampler} options={samplerOptions} onChange={sampler => update({ sampler })} />
            <label className="field"><span className="label">步数</span><input name="steps" type="number" required={!draft.knots?.trim()} disabled={Boolean(draft.knots?.trim())} min={1} value={samplingSteps(draft)} onChange={event => update({ steps: event.target.value })} /></label>
            <label className="field"><span className="label">CFG</span><input name="cfg" type="number" required min={0} step="any" value={draft.cfg} onChange={event => update({ cfg: event.target.value })} /></label>
          </div>
          <label className="field">
            <span className="label">自定义 Sigma (knots){draft.knots?.trim() ? ` · ${samplingSteps(draft)} 步` : ''}</span>
            <input name="knots" type="text" className="mono" autoComplete="off"
              placeholder="留空按步数自动生成，例如：1, 0.99, 0.95, ..., 0"
              value={draft.knots ?? ''} onChange={event => update({ knots: event.target.value })} />
            {draft.knots?.trim() && <small>步数由 Sigma 决定，清空后可手动设置。</small>}
          </label>
          <div className="fields two seed-fields">
            <div className="field"><label className="label" htmlFor="seed">Seed 随机种子</label>
              <div className="compound seed">
                <input id="seed" name="seed" className="tabular-nums" type="number" required min={0} max={MAX_SEED} value={draft.seed} onChange={event => update({ seed: event.target.value })} />
                <button type="button" className="icon-button" aria-label="生成新种子" title="生成新种子"
                  onClick={() => update({ seed: String(randomSeed()) })}><Dices aria-hidden="true" /></button>
              </div>
            </div>
            <label className="field">
              <span className="label">生成后种子</span>
              <select name="seedControl" value={draft.seedControl} aria-describedby="seed-control-note"
                onChange={event => {
                  const control = seedControls.find(option => option === event.target.value);
                  if (control) update({ seedControl: control });
                }}>
                {seedControls.map(control => <option key={control} value={control}>{seedControlLabels[control]}</option>)}
              </select>
            </label>
            <p id="seed-control-note" className="field-note">{seedControlNotes[draft.seedControl]}</p>
          </div>
          {!image && <div className="fields two">
            <Select label="音频模式" value={draft.audioMode} options={[
              { value: 'generate', label: '自动生成' }, { value: 'forced', label: '强制生成' },
              { value: 'none', label: '静音' }, { value: 'custom', label: '使用外部音频' },
            ]} onChange={audioMode => update({ audioMode })} />
          </div>}
          {!image && draft.audioMode === 'custom' && <UploadSlot {...slot('audio')} label="外部音频" hint="必填 · 音频" kinds={['audio']} />}
        </section>
      </div>

      <div className="action-bar">
        {error && <p className="banner error" role="alert">{error}</p>}
        {active
          ? <button type="button" className="cta danger" disabled={busy} onClick={onCancel}><Square aria-hidden="true" />{busy ? '正在取消…' : '取消生成'}</button>
          : <button className="cta primary" disabled={busy || uploading || !ready}><Play aria-hidden="true" />{busy ? '正在提交…' : '开始生成'}</button>}
        <div className="cli-bar">
          <button type="button" className="cli-toggle" aria-expanded={cliOpen} aria-controls="cli-command"
            onClick={() => { setCliOpen(!cliOpen); setCopied(''); }}><Terminal aria-hidden="true" /><span>CLI 命令预览</span>
            <code>{cli}</code><ChevronDown aria-hidden="true" /></button>
          <button type="button" className="icon-button" aria-label="复制 CLI 命令" onClick={() => void copyCli()}><Copy aria-hidden="true" /></button>
        </div>
        <pre id="cli-command" className="cli-expanded" hidden={!cliOpen}><code>{cli}</code></pre>
        <div className="copy-status" role="status">{copied}</div>
      </div>
    </form>
  </main>;
}
