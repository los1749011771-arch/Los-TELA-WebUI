import { useId, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, Layers3, Pencil, Search, Trash2 } from 'lucide-react';
import type { LoraSelection, ModelDefaults, RefModAsset, RefModSelection, RenderRequest, ScannedModels, UpscalerModel, UpscalerQuant } from '../api/client';
import { localizeScanWarning } from '../lib/locale';
import { resolveWindowPreset, windowPresets, type WindowPreset } from '../lib/math';
import { clearFieldError, localizeInvalidField, Select, Segments } from './controls';
import { budgetOptions } from './UtilityBar';

export const modelFields = [
  ['checkpoint', 'checkpoints', 'DiT 底模'],
  ['textEncoder', 'textEncoders', '文本编码器'],
  ['videoVae', 'videoVaes', '视频 VAE'],
  ['audioVae', 'audioVaes', '音频 VAE'],
  ['imageVae', 'imageVaes', '图像 VAE'],
] as const;

export type Acceleration = Pick<RenderRequest, 'quant' | 'vramBudget' | 'spark' | 'stepCache' | 'windowFrames' | 'windowOverlap' | 'upscaler'> & {
  windowPreset?: WindowPreset;
};

const upscalerOptions: { value: '' | UpscalerModel; label: string }[] = [
  { value: '', label: '关闭' },
  { value: 'relayvsr', label: 'RelayVSR (2x 默认)' },
  { value: 'relayvsr-x2', label: 'RelayVSR x2' },
  { value: 'relayvsr-x4', label: 'RelayVSR x4' },
  { value: 'seedvr2', label: 'SeedVR2 (2x)' },
  { value: 'seedvr2-7b', label: 'SeedVR2 7B Sharp' },
];
const upscalerQuantOptions: { value: UpscalerQuant; label: string }[] = [
  { value: 'auto', label: '自动 (默认 INT8)' },
  { value: 'int8', label: 'int8' },
  { value: 'bf16', label: 'bf16' },
];

const windowPresetLabels: Record<WindowPreset, string> = {
  auto: '引擎自动',
  single: '单窗不重复（多镜头剧情推荐）',
  balanced: '均衡分窗（省显存 · 连续长镜头）',
  smooth: '丝滑长窗（少接缝 · 平顺过渡）',
  custom: '自定义数值',
};
const windowPresetOptions = windowPresets.map(value => ({ value, label: windowPresetLabels[value] }));

function shortModelLabel(displayName: string): string {
  const base = displayName.split('/').pop() ?? displayName;
  return base.replace(/\.safetensors$/i, '');
}

function LoraStrength({ name, strength, onChange }: {
  name: string; strength: number; onChange: (strength: number) => void;
}) {
  const sliderId = useId();
  const [draft, setDraft] = useState<string | null>(null);

  return <div className="field">
    <label className="label" htmlFor={sliderId}>权重强度<span className="sr-only"> · {name}</span></label>
    <div className="lora-strength">
      <input id={sliderId} type="range" min={0} max={5} step={0.01} value={strength}
        onChange={event => {
          setDraft(null);
          onChange(event.currentTarget.valueAsNumber);
        }} />
      <input className="mono" name="loraStrength" type="number" inputMode="decimal" autoComplete="off"
        aria-label={`输入 LoRA 权重强度 · ${name}`} min={0} max={5} step={0.05} value={draft ?? strength}
        onChange={event => {
          const { value, valueAsNumber } = event.currentTarget;
          if (!Number.isFinite(valueAsNumber)) {
            setDraft(value);
            return;
          }
          const clamped = Math.min(5, Math.max(0, valueAsNumber));
          setDraft(clamped === valueAsNumber ? value : null);
          onChange(clamped);
        }}
        onBlur={() => setDraft(null)} />
    </div>
  </div>;
}

export function ModelRail({ models, image, frames, selection, setModel, loras, setLoras, refmods, refmodPicks, setRefmodPicks, onCreateRefMod, onEditRefMod, onDeleteRefMod, acceleration, setAcceleration }: {
  models?: ScannedModels; image: boolean; frames: number; selection: ModelDefaults;
  setModel: (key: keyof ModelDefaults, value: string) => void; loras: LoraSelection[];
  setLoras: (loras: LoraSelection[]) => void; acceleration: Acceleration; setAcceleration: (patch: Acceleration) => void;
  refmods: RefModAsset[]; refmodPicks: RefModSelection[]; setRefmodPicks: (items: RefModSelection[]) => void;
  onCreateRefMod: () => void; onEditRefMod: (asset: RefModAsset) => void; onDeleteRefMod: (name: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [draggedRefmod, setDraggedRefmod] = useState<string | null>(null);
  const [dragOverRefmod, setDragOverRefmod] = useState<string | null>(null);
  const contentsId = useId();
  const group = image ? 'image' : 'video';
  const groupLoras = models?.loras.filter(asset => asset.group === group || asset.group === 'shared') ?? [];
  const visibleLoras = groupLoras.filter(asset => asset.displayName.toLowerCase().includes(query.trim().toLowerCase()));
  const mountedRefmods = refmodPicks.flatMap(pick => {
    const asset = refmods.find(item => item.absPath === pick.absPath);
    return asset ? [asset] : [];
  });
  const orderedRefmods = [...mountedRefmods, ...refmods.filter(asset => !refmodPicks.some(pick => pick.absPath === asset.absPath))];

  function moveRefmod(from: number, to: number) {
    if (from < 0 || to < 0 || from >= refmodPicks.length || to >= refmodPicks.length || from === to) return;
    const next = [...refmodPicks];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setRefmodPicks(next);
  }
  const windowPreset = acceleration.windowPreset ?? 'auto';
  const { windowFrames, windowOverlap, estimatedWindows, hint } = resolveWindowPreset(
    windowPreset, frames, acceleration.windowFrames, acceleration.windowOverlap,
  );
  const windowSummary = estimatedWindows === 1 ? `单窗直出 · ${frames} 帧`
    : estimatedWindows === undefined ? ''
    : `预计 ${estimatedWindows} 窗 · 单窗 ${windowFrames} 帧` + (windowOverlap === undefined ? '' : ` · 重叠 ${windowOverlap} 帧`);

  function changeWindow(key: 'windowFrames' | 'windowOverlap', value: string) {
    setAcceleration({ windowPreset: 'custom', windowFrames, windowOverlap, [key]: value === '' ? undefined : Number(value) });
  }

  function changeLora(path: string, patch: Partial<LoraSelection>) {
    setLoras(loras.map(lora => lora.absPath === path ? { ...lora, ...patch } : lora));
  }

  return <aside className="model-rail" aria-label="模型与权重">
    <div className="panel-head rail-desktop"><h2><Layers3 aria-hidden="true" /> 模型与权重</h2></div>
    <button type="button" className="rail-toggle" aria-controls={contentsId} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Layers3 aria-hidden="true" /> 模型与权重 <ChevronDown aria-hidden="true" />
    </button>
    <div id={contentsId} className={`rail-content ${open ? 'rail-open' : ''}`}>
      <section className="panel-section stack" aria-label="模型选择">
        {modelFields.map(([key, category, label]) => {
          const assets = models?.[category].filter(asset => category === 'checkpoints'
            ? asset.group === group || asset.group === 'shared' : true) ?? [];
          return <Select key={key} label={label} value={selection[key] ?? ''} onChange={value => setModel(key, value)}
            options={[
              { value: '', label: '引擎默认' },
              ...(key === 'imageVae' ? [{ value: 'auto', label: '自动' }, { value: 'off', label: '关闭' }] : []),
              ...assets.map(asset => ({ value: asset.absPath, label: shortModelLabel(asset.displayName) })),
            ]} />;
        })}
        {models?.warnings.length ? <details className="disclosure scan-warnings">
          <summary>模型扫描警告（{models.warnings.length}）</summary>
          <ul>{models.warnings.map((warning, index) => <li key={index}>{localizeScanWarning(warning)}</li>)}</ul>
        </details> : null}
      </section>
      <section className="panel-section stack" aria-labelledby="lora-title">
        <div className="section-head"><h3 id="lora-title">LoRA 挂载列表</h3><span className="muted mono">已挂载 {loras.length} 项</span></div>
        <label className="search">
          <Search aria-hidden="true" /><input name="loraSearch" type="search" aria-label="搜索 LoRA" placeholder="搜索 LoRA…" value={query} onChange={event => setQuery(event.target.value)} />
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
                <LoraStrength key={group} name={asset.displayName} strength={lora.strength ?? 1}
                  onChange={strength => changeLora(lora.absPath, { strength })} />
                <Segments label={`作用方式 · ${asset.displayName}`} value={lora.mode ?? 'fold'} options={['fold', 'branch', 'ref']}
                  labels={{ fold: 'fold 融合', branch: 'branch 旁路', ref: 'ref 对照' }}
                  onChange={mode => changeLora(lora.absPath, { mode })} />
                <p className="field-note">{{ fold: '将 LoRA 融入底模权重。', branch: '在推理时单独应用 LoRA。', ref: '将 LoRA 用作参考分支。' }[lora.mode ?? 'fold']}</p>
              </div>}
            </div>;
          })}
          {!visibleLoras.length && <p className="muted empty-list">{!models ? '正在扫描模型…' : groupLoras.length ? '未找到匹配的 LoRA。' : '未找到兼容的 LoRA。'}</p>}
        </div>
      </section>
      <section className="panel-section stack" aria-labelledby="refmod-title">
        <div className="section-head"><h3 id="refmod-title">角色 / 概念模块 (RefMod)</h3><span className="muted mono">已挂载 {refmodPicks.length} 项</span></div>
        <button type="button" className="small" onClick={onCreateRefMod}>+ 制作 RefMod</button>
        <div className="refmod-list">
          {orderedRefmods.map(asset => {
            const pick = refmodPicks.find(item => item.absPath === asset.absPath);
            const pickIndex = refmodPicks.findIndex(item => item.absPath === asset.absPath);
            return <div className={`refmod-row${draggedRefmod === asset.absPath ? ' dragging' : ''}${dragOverRefmod === asset.absPath ? ' drag-over' : ''}`} key={asset.absPath}
              draggable={Boolean(pick)}
              onDragStart={event => {
                if (!pick) return;
                setDraggedRefmod(asset.absPath);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', asset.absPath);
              }}
              onDragOver={event => {
                if (!pick || !draggedRefmod || draggedRefmod === asset.absPath) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                setDragOverRefmod(asset.absPath);
              }}
              onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOverRefmod(null); }}
              onDrop={event => {
                event.preventDefault();
                if (pick && draggedRefmod) moveRefmod(refmodPicks.findIndex(item => item.absPath === draggedRefmod), pickIndex);
                setDraggedRefmod(null);
                setDragOverRefmod(null);
              }}
              onDragEnd={() => { setDraggedRefmod(null); setDragOverRefmod(null); }}>
              <div className="section-head"><div className="refmod-identity">{pick && <GripVertical className="refmod-handle" aria-hidden="true" />}<label className="lora-check"><input type="checkbox" checked={Boolean(pick)} onChange={event => setRefmodPicks(event.target.checked ? [...refmodPicks, { absPath: asset.absPath, strength: 1, copies: 1 }] : refmodPicks.filter(item => item.absPath !== asset.absPath))} /><span title={asset.name}>{asset.name}</span></label></div>
                <div><button type="button" className="icon-button" aria-label={`编辑 RefMod ${asset.name}`} onClick={() => onEditRefMod(asset)}><Pencil aria-hidden="true" /></button><button type="button" className="icon-button" aria-label={`删除 RefMod ${asset.name}`} onClick={() => onDeleteRefMod(asset.name)}><Trash2 aria-hidden="true" /></button></div></div>
              {pick && <div className="section-head refmod-meta-row"><span className="refmod-picture-badge" translate="no">{`<Picture ${pickIndex + 1}>`}</span>
                <div className="refmod-order-actions"><button type="button" className="icon-button" aria-label={`上移 RefMod ${asset.name}`} disabled={pickIndex === 0} onClick={() => moveRefmod(pickIndex, pickIndex - 1)}><ArrowUp aria-hidden="true" /></button><button type="button" className="icon-button" aria-label={`下移 RefMod ${asset.name}`} disabled={pickIndex === refmodPicks.length - 1} onClick={() => moveRefmod(pickIndex, pickIndex + 1)}><ArrowDown aria-hidden="true" /></button></div></div>}
              {pick && <div className="fields two">
                <label className="field"><span className="label">强度</span><input name={`refmodStrength-${asset.name}`} type="number" min={0} max={1} step={0.01} value={pick.strength ?? 1} onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= 0 && value <= 1) setRefmodPicks(refmodPicks.map(item => item.absPath === asset.absPath ? { ...item, strength: value } : item)); }} /></label>
                <label className="field"><span className="label">份数</span><input name={`refmodCopies-${asset.name}`} type="number" min={1} max={10} step={1} value={pick.copies ?? 1} onChange={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value >= 1 && value <= 10) setRefmodPicks(refmodPicks.map(item => item.absPath === asset.absPath ? { ...item, copies: value } : item)); }} /></label>
              </div>}
            </div>;
          })}
          {!refmods.length && <p className="field-note">尚未制作 RefMod。</p>}
        </div>
      </section>
      <details className="panel-section disclosure">
        <summary>高级加速与显存控制</summary>
        <div className="stack disclosure-content">
          <Select label="DiT 量化精度" value={acceleration.quant ?? 'auto'} options={[{ value: 'auto', label: '自动' }, 'nvfp4', 'nvfp4a8', 'w4a8', 'int8', 'bf16']} onChange={quant => setAcceleration({ quant })} />
          <Select label="显存预算" value={acceleration.vramBudget ?? '16gb'} options={budgetOptions} onChange={vramBudget => setAcceleration({ vramBudget })} />
          <button type="button" className="small" aria-pressed={acceleration.vramBudget === '12gb'} onClick={() => setAcceleration({ vramBudget: '12gb' })}>12 GB 保底切换</button>
          <div className="fields two">
            <Select label="Spark 稀疏加速" value={acceleration.spark ?? 'off'} options={[{ value: 'off', label: '关闭' }, { value: 'on', label: '开启' }]} onChange={spark => setAcceleration({ spark })} />
            <Select label="步间缓存" value={acceleration.stepCache ?? 'off'} options={[{ value: 'off', label: '关闭' }, { value: 'reuse', label: 'reuse 复用' }, 'tea', 'taylor']} onChange={stepCache => setAcceleration({ stepCache })} />
          </div>
          <div className="fields two">
            <Select label="链式原生超分" value={(acceleration.upscaler?.model as '' | UpscalerModel) ?? ''} options={upscalerOptions}
              onChange={model => setAcceleration({ upscaler: model ? { model, quant: acceleration.upscaler?.quant ?? 'auto' } : undefined })} />
            {acceleration.upscaler && <Select label="超分量化" value={acceleration.upscaler.quant ?? 'auto'} options={upscalerQuantOptions}
              onChange={quant => setAcceleration({ upscaler: { ...acceleration.upscaler!, quant } })} />}
          </div>
          <fieldset onInvalidCapture={localizeInvalidField} onInput={event => {
            clearFieldError(event);
            if (event.target instanceof HTMLSelectElement) {
              for (const input of event.currentTarget.querySelectorAll('input')) input.setCustomValidity('');
            }
          }}>
            <legend className="label">MultiDiffusion 分窗</legend>
            {image ? <p className="field-note">图像模式仅生成 1 帧，无需分窗。</p> : <div className="stack window-controls">
              <Select label="分窗预设" value={windowPreset} options={windowPresetOptions}
                onChange={windowPreset => setAcceleration({ windowPreset })} />
              <div className="fields two">
                <label className="field"><span className="label">单窗帧数</span><input name="windowFrames" type="number" min={0} step={1} form="render-form"
                  inputMode="numeric" autoComplete="off" value={windowFrames ?? ''} placeholder="自动" onChange={event => changeWindow('windowFrames', event.target.value)} /></label>
                <label className="field"><span className="label">重叠帧数</span><input name="windowOverlap" type="number" min={0} step={1} form="render-form"
                  inputMode="numeric" autoComplete="off" value={windowOverlap ?? ''} placeholder="自动" onChange={event => changeWindow('windowOverlap', event.target.value)} /></label>
              </div>
              <p className="window-telemetry" role="status">
                {windowSummary && <><strong>{windowSummary}</strong> — </>}{hint}
              </p>
            </div>}
          </fieldset>
        </div>
      </details>
    </div>
  </aside>;
}
