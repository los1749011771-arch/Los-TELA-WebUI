import { useId, useState } from 'react';
import { ChevronDown, Layers3, Search } from 'lucide-react';
import type { LoraSelection, ModelDefaults, RenderRequest, ScannedModels } from '../api/client';
import { Select, Segments } from './controls';
import { budgets } from './UtilityBar';

export const modelFields = [
  ['checkpoint', 'checkpoints', 'DiT checkpoint'],
  ['textEncoder', 'textEncoders', 'Text encoder'],
  ['videoVae', 'videoVaes', 'Video VAE'],
  ['audioVae', 'audioVaes', 'Audio VAE'],
  ['imageVae', 'imageVaes', 'Image VAE'],
] as const;

export type Acceleration = Pick<RenderRequest, 'quant' | 'vramBudget' | 'spark' | 'stepCache' | 'windowFrames' | 'windowOverlap'>;

function shortModelLabel(displayName: string): string {
  const base = displayName.split('/').pop() ?? displayName;
  return base.replace(/\.safetensors$/i, '');
}

export function ModelRail({ models, image, selection, setModel, loras, setLoras, acceleration, setAcceleration }: {
  models?: ScannedModels; image: boolean; selection: ModelDefaults;
  setModel: (key: keyof ModelDefaults, value: string) => void; loras: LoraSelection[];
  setLoras: (loras: LoraSelection[]) => void; acceleration: Acceleration; setAcceleration: (patch: Acceleration) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const contentsId = useId();
  const group = image ? 'image' : 'video';
  const groupLoras = models?.loras.filter(asset => asset.group === group || asset.group === 'shared') ?? [];
  const visibleLoras = groupLoras.filter(asset => asset.displayName.toLowerCase().includes(query.trim().toLowerCase()));
  function changeLora(path: string, patch: Partial<LoraSelection>) {
    setLoras(loras.map(lora => lora.absPath === path ? { ...lora, ...patch } : lora));
  }

  return <aside className="model-rail" aria-label="Models and weights">
    <div className="panel-head rail-desktop"><h2><Layers3 aria-hidden="true" /> Models &amp; Weights</h2></div>
    <button type="button" className="rail-toggle" aria-controls={contentsId} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Layers3 aria-hidden="true" /> Models &amp; Weights <ChevronDown aria-hidden="true" />
    </button>
    <div id={contentsId} className={`rail-content ${open ? 'rail-open' : ''}`}>
      <section className="panel-section stack" aria-label="Model selectors">
        {modelFields.map(([key, category, label]) => {
          const assets = models?.[category].filter(asset => category === 'checkpoints'
            ? asset.group === group || asset.group === 'shared' : true) ?? [];
          return <Select key={key} label={label} value={selection[key] ?? ''} onChange={value => setModel(key, value)}
            options={[
              { value: '', label: 'Engine default' },
              ...(key === 'imageVae' ? [{ value: 'auto', label: 'auto' }, { value: 'off', label: 'off' }] : []),
              ...assets.map(asset => ({ value: asset.absPath, label: shortModelLabel(asset.displayName) })),
            ]} />;
        })}
        {models?.warnings.length ? <details className="disclosure scan-warnings">
          <summary>Model scan warnings ({models.warnings.length})</summary>
          <ul>{models.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
        </details> : null}
      </section>
      <section className="panel-section stack" aria-labelledby="lora-title">
        <div className="section-head"><h3 id="lora-title">LoRA Stack</h3><span className="muted mono">{loras.length} active</span></div>
        <label className="search">
          <Search aria-hidden="true" /><input name="loraSearch" type="search" aria-label="Search LoRAs" placeholder="Search LoRAs…" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="lora-list">
          {visibleLoras.map(asset => {
            const lora = loras.find(item => item.absPath === asset.absPath);
            return <div className="lora-row" key={asset.absPath}>
              <label className="lora-check">
                <input type="checkbox" checked={Boolean(lora)} onChange={event => setLoras(event.target.checked
                  ? [...loras, { absPath: asset.absPath, strength: 1, mode: 'fold' }]
                  : loras.filter(item => item.absPath !== asset.absPath))} />
                <span title={asset.displayName}>{shortModelLabel(asset.displayName)}</span>
              </label>
              {lora && <div className="lora-options stack">
                <label className="field">
                  <span className="section-head"><span className="label">Strength<span className="sr-only"> for {asset.displayName}</span></span>
                    <span className="mono">{(lora.strength ?? 1).toFixed(2)}</span></span>
                  <input type="range" min={0} max={2} step={0.01} value={lora.strength ?? 1}
                    onChange={event => changeLora(lora.absPath, { strength: Number(event.target.value) })} />
                </label>
                <Segments label={`Mode for ${asset.displayName}`} value={lora.mode ?? 'fold'} options={['fold', 'branch', 'ref']}
                  onChange={mode => changeLora(lora.absPath, { mode })} />
              </div>}
            </div>;
          })}
          {!visibleLoras.length && <p className="muted empty-list">{!models ? 'Waiting for model scan…' : groupLoras.length ? 'No matching LoRAs.' : 'No compatible LoRAs found.'}</p>}
        </div>
      </section>
      <details className="panel-section disclosure">
        <summary>Advanced Acceleration &amp; VRAM</summary>
        <div className="stack disclosure-content">
          <Select label="DiT quantization" value={acceleration.quant ?? 'auto'} options={['auto', 'nvfp4', 'nvfp4a8', 'w4a8', 'int8', 'bf16']} onChange={quant => setAcceleration({ quant })} />
          <Select label="VRAM budget" value={acceleration.vramBudget ?? '16gb'} options={budgets} onChange={vramBudget => setAcceleration({ vramBudget })} />
          <button type="button" className="small" aria-pressed={acceleration.vramBudget === '12gb'} onClick={() => setAcceleration({ vramBudget: '12gb' })}>Use 12 GB Fallback</button>
          <div className="fields two">
            <Select label="Spark" value={acceleration.spark ?? 'off'} options={['off', 'on']} onChange={spark => setAcceleration({ spark })} />
            <Select label="Step cache" value={acceleration.stepCache ?? 'off'} options={['off', 'reuse', 'tea', 'taylor']} onChange={stepCache => setAcceleration({ stepCache })} />
          </div>
          <fieldset>
            <legend className="label">MultiDiffusion window</legend>
            <div className="fields two">
              <label className="field"><span className="label">Frames</span><input name="windowFrames" type="number" min={0} step={1} form="render-form"
                value={acceleration.windowFrames ?? ''} placeholder="Auto" onChange={event => setAcceleration({ windowFrames: event.target.value === '' ? undefined : Number(event.target.value) })} /></label>
              <label className="field"><span className="label">Overlap</span><input name="windowOverlap" type="number" min={0} step={1} form="render-form"
                value={acceleration.windowOverlap ?? ''} placeholder="Auto" onChange={event => setAcceleration({ windowOverlap: event.target.value === '' ? undefined : Number(event.target.value) })} /></label>
            </div>
          </fieldset>
        </div>
      </details>
    </div>
  </aside>;
}
