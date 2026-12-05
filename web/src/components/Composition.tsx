import { useState, type FormEvent } from 'react';
import { ChevronDown, Clapperboard, Copy, Dices, Minus, Play, Plus, Square, Terminal } from 'lucide-react';
import { errorMessage, type Config, type RenderMode, type RenderRequest, type UploadedMedia } from '../api/client';
import { alignFrames, aspects, buildCliPreview, framesToSeconds, megapixelsForMode, secondsToAlignedFrames, type Aspect, type Megapixels } from '../lib/math';
import { Segments, Select } from './controls';
import { UploadSlot } from './UploadSlot';

const modes = ['T2VA', 'FL2VA', 'Ref2VA', 'H3-Image'] as const;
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
      setCopied('Copied');
    } catch (error) {
      setCopied(errorMessage(error));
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
      <h2><Clapperboard aria-hidden="true" /> Composition</h2>
      <div className="section-head">
        <a className="monitor-jump" href="#monitor">View Monitor</a>
        <button type="button" className="small muted" disabled={uploading} onClick={() => {
          setTimingEdit(undefined);
          setCopied('');
          onReset();
        }}>Reset</button>
      </div>
    </div>
    <form id="render-form" className="render-form" autoComplete="off" onSubmit={submit}>
      <div className="composition-scroll">
        <section className="panel-section stack">
          <Segments label="Render mode" value={draft.mode} options={modes} onChange={mode => update({ mode })} />
          {draft.mode === 'FL2VA' && <div className="fields two">
            <UploadSlot {...slot('first')} label="First Frame" hint="Required image" kinds={['image']} />
            <UploadSlot {...slot('last')} label="Last Frame" hint="Optional image" kinds={['image']} />
          </div>}
          {draft.mode === 'Ref2VA' && <UploadSlot {...slot('refs')} label="Add References" hint="Image, video or audio" kinds={['image', 'video', 'audio']} multiple />}
          {image && <UploadSlot {...slot('image')} label="Reference Image" hint="Optional image" kinds={['image']} />}

          <label className="field">
            <span className="section-head"><span className="label">Positive prompt</span><span className="muted mono">{draft.prompt.length} chars</span></span>
            <textarea name="prompt" required rows={6} placeholder="Describe the scene, motion, and sound…" value={draft.prompt} onChange={event => update({ prompt: event.target.value })} />
          </label>
          <details className="disclosure negative">
            <summary>Negative Prompt</summary>
            <textarea name="negativePrompt" aria-label="Negative prompt" rows={3} placeholder="Describe elements to avoid…" value={draft.negativePrompt}
              onChange={event => update({ negativePrompt: event.target.value })} />
          </details>
        </section>

        <section className="panel-section stack" aria-labelledby="output-title">
          <div className="section-head"><h3 id="output-title">Output Geometry</h3><span className="label grid-note">32 px grid</span></div>
          <div className="fields geometry">
            <Select label="Aspect ratio" value={draft.aspect} options={aspects} onChange={aspect => update({ aspect })} />
            <Select label="Megapixels" value={draft.mp} options={megapixelsForMode(draft.mode).map(value => ({ value, label: `${value} MP` }))}
              onChange={mp => update({ mp })} />
            <div className="field">
              <span className="label">Resolution</span>
              <output className="readout mono" aria-label="Aligned resolution">{request.width} × {request.height}</output>
            </div>
          </div>
          <div className="fields two">
            <div className="field">
              <label className="label" htmlFor="frames">Frames</label>
              <div className="compound">
                <button type="button" className="icon-button" aria-label="Decrease frame count" disabled={image || request.frames <= 5}
                  onClick={() => update({ frames: alignFrames(request.frames - 17) })}><Minus aria-hidden="true" /></button>
                <input id="frames" name="frames" type="number" min={image ? 1 : 5} disabled={image} value={image ? 1 : timingEdit?.field === 'frames' ? timingEdit.value : request.frames}
                  onBlur={() => setTimingEdit(undefined)} onChange={event => changeTiming(event.target.value, 'frames')} />
                <button type="button" className="icon-button" aria-label="Increase frame count" disabled={image}
                  onClick={() => update({ frames: alignFrames(request.frames + 17) })}><Plus aria-hidden="true" /></button>
              </div>
            </div>
            <label className="field"><span className="label">Duration · {image ? 'Still image' : '24 fps'}</span>
              <span className="compound suffix"><input name="duration" type="number" min={0} step="any" disabled={image}
                value={image ? '' : timingEdit?.field === 'duration' ? timingEdit.value : seconds}
                onBlur={() => setTimingEdit(undefined)} onChange={event => changeTiming(event.target.value, 'duration')} />
                <span className="muted mono">{image ? '—' : 'sec'}</span></span>
            </label>
          </div>
          <p className="timing-note mono" role="status">{image ? 'Fixed at 1 frame' : `${request.frames} frames · ${seconds}s · 17k + 5 cadence`}</p>
        </section>

        <section className="panel-section stack" aria-labelledby="sample-title">
          <h3 id="sample-title">Sampling</h3>
          <div className="fields three">
            <Select label="Sampler" value={draft.sampler} options={['lcm', 'euler', 'piflow']} onChange={sampler => update({ sampler })} />
            <label className="field"><span className="label">Steps</span><input name="steps" type="number" required min={1} value={draft.steps} onChange={event => update({ steps: event.target.value })} /></label>
            <label className="field"><span className="label">CFG</span><input name="cfg" type="number" required min={0} step="any" value={draft.cfg} onChange={event => update({ cfg: event.target.value })} /></label>
          </div>
          <div className="fields two">
            <div className="field"><label className="label" htmlFor="seed">Seed</label>
              <div className="compound seed">
                <input id="seed" name="seed" type="number" required min={-1} max={Number.MAX_SAFE_INTEGER} value={draft.seed} onChange={event => update({ seed: event.target.value })} />
                <button type="button" className="icon-button" aria-label="Generate a new seed" title="Generate a new seed"
                  onClick={() => update({ seed: String(crypto.getRandomValues(new Uint32Array(1))[0]) })}><Dices aria-hidden="true" /></button>
              </div>
              <span className="muted field-note">−1 picks a seed at render time</span>
            </div>
            {!image && <Select label="Audio mode" value={draft.audioMode} options={['generate', 'forced', 'none', 'custom']} onChange={audioMode => update({ audioMode })} />}
          </div>
          {!image && draft.audioMode === 'custom' && <UploadSlot {...slot('audio')} label="External Audio" hint="Required audio file" kinds={['audio']} />}
        </section>
      </div>

      <div className="action-bar">
        {error && <p className="banner error" role="alert">{error}</p>}
        {active
          ? <button type="button" className="cta danger" disabled={busy} onClick={onCancel}><Square aria-hidden="true" />{busy ? 'Cancelling…' : 'Cancel'}</button>
          : <button className="cta primary" disabled={busy || uploading || !ready}><Play aria-hidden="true" />{busy ? 'Submitting…' : 'Render'}</button>}
        <div className="cli-bar">
          <button type="button" className="cli-toggle" aria-expanded={cliOpen} aria-controls="cli-command"
            onClick={() => { setCliOpen(!cliOpen); setCopied(''); }}><Terminal aria-hidden="true" /><span>CLI Preview</span>
            <code>{cli}</code><ChevronDown aria-hidden="true" /></button>
          <button type="button" className="icon-button" aria-label="Copy CLI command" onClick={() => void copyCli()}><Copy aria-hidden="true" /></button>
        </div>
        <pre id="cli-command" className="cli-expanded" hidden={!cliOpen}><code>{cli}</code></pre>
        <div className="copy-status" role="status">{copied}</div>
      </div>
    </form>
  </main>;
}
