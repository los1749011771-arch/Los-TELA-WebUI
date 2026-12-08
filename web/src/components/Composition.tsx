import { useState, type FormEvent } from 'react';
import { ChevronDown, Clapperboard, Copy, Dices, Minus, Play, Plus, Square, Terminal } from 'lucide-react';
import { errorMessage, samplers, type Config, type RenderMode, type RenderRequest, type SamplerType, type UploadedMedia } from '../api/client';
import { alignFrames, aspects, buildCliPreview, framesToSeconds, MAX_SEED, megapixelsForMode, randomSeed, secondsToAlignedFrames, seedControls, type Aspect, type Megapixels, type SeedControl } from '../lib/math';
import { clearFieldError, localizeInvalidField, Segments, Select } from './controls';
import { UploadSlot } from './UploadSlot';

const modes = ['T2VA', 'FL2VA', 'Ref2VA', 'H3-Image'] as const;
const samplerLabels: Record<SamplerType, string> = {
  lcm: 'LCM', euler: 'Euler', piflow: 'PiFlow', res_multistep: 'Res 多步',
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

export type MediaSlot = 'first' | 'last' | 'refs' | 'image' | 'audio';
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
  cfg: string;
  seed: string;
  seedControl: SeedControl;
  audioMode: AudioMode;
}

export function Composition({ draft, update, request, config, media, setMedia, onUploadBusy, uploading,
  active, busy, ready, error, onReset, onRender, onCancel }: {
  draft: Draft; update: (patch: Partial<Draft>) => void; request: RenderRequest; config?: Config;
  media: Media; setMedia: (slot: MediaSlot, items: UploadedMedia[]) => void; onUploadBusy: (delta: number) => void;
  uploading: boolean; active: boolean; busy: boolean; ready: boolean; error: string;
  onReset: () => void; onRender: () => void; onCancel: () => void;
}) {
  const [cliOpen, setCliOpen] = useState(false);
  const [copied, setCopied] = useState('');
  const [timingEdit, setTimingEdit] = useState<{ value: string; field: 'frames' | 'duration' }>();
  const image = draft.mode === 'H3-Image';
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

          <label className="field">
            <span className="section-head"><span className="label">正向提示词</span><span className="muted mono">{draft.prompt.length} 字符</span></span>
            <textarea name="prompt" required rows={6} placeholder="描述画面、动作和声音…" value={draft.prompt} onChange={event => update({ prompt: event.target.value })} />
          </label>
          <details className="disclosure negative">
            <summary>负向提示词</summary>
            <textarea name="negativePrompt" aria-label="负向提示词" rows={3} placeholder="描述想避免的画面元素…" value={draft.negativePrompt}
              onChange={event => update({ negativePrompt: event.target.value })} />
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
          <div className="fields two">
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
          <p className="timing-note mono" role="status">{image ? '固定为 1 帧' : `${request.frames} 帧 · ${seconds} 秒 · 按 17k + 5 对齐`}</p>
        </section>

        <section className="panel-section stack" aria-labelledby="sample-title">
          <h3 id="sample-title">采样参数</h3>
          <div className="fields three">
            <Select label="采样器" value={draft.sampler} options={samplerOptions} onChange={sampler => update({ sampler })} />
            <label className="field"><span className="label">步数</span><input name="steps" type="number" required min={1} value={draft.steps} onChange={event => update({ steps: event.target.value })} /></label>
            <label className="field"><span className="label">CFG</span><input name="cfg" type="number" required min={0} step="any" value={draft.cfg} onChange={event => update({ cfg: event.target.value })} /></label>
          </div>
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
