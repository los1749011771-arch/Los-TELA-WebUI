import { useState, type FormEvent } from 'react';
import { Activity, CircuitBoard, FolderCog, Power, Settings2, Zap } from 'lucide-react';
import { errorMessage, type Config, type DoctorResponse, type Health } from '../api/client';
import { localizeScanWarning } from '../lib/locale';
import { clearFieldError, localizeInvalidField, Modal, Select } from './controls';

export const budgetOptions = (['auto', '6gb', '8gb', '12gb', '16gb', '24gb'] as const)
  .map(value => ({ value, label: value === 'auto' ? '自动' : value.replace('gb', ' GB') }));

function hardwareName(diagnostics: unknown) {
  if (!diagnostics || typeof diagnostics !== 'object' || !('gpu' in diagnostics)) return '';
  const gpu = diagnostics.gpu;
  if (!gpu || typeof gpu !== 'object' || !('name' in gpu) || typeof gpu.name !== 'string') return '';
  const architecture = 'architecture' in gpu && typeof gpu.architecture === 'string' ? gpu.architecture : '';
  return [gpu.name.replace(/^NVIDIA GeForce /, ''), architecture].filter(Boolean).join(' · ');
}

export function UtilityBar({ health, doctor, doctorError, locked, onSettings, onModelSetup, onRelease, onShutdown }: {
  health?: Health; doctor?: DoctorResponse; doctorError: boolean; locked: boolean;
  onSettings: () => void; onModelSetup: () => void; onRelease: () => Promise<string>; onShutdown: () => void;
}) {
  const [release, setRelease] = useState<{ text: string; error?: boolean }>({ text: '' });
  const [pending, setPending] = useState(false);
  const warning = doctorError || Boolean(doctor && (!doctor.ok || doctor.warnings.length));
  const hardware = hardwareName(doctor?.diagnostics);
  async function releaseVram() {
    setPending(true);
    setRelease({ text: '' });
    try { setRelease({ text: await onRelease() }); }
    catch (error) { setRelease({ text: errorMessage(error), error: true }); }
    finally { setPending(false); }
  }

  return <header className="utility">
    <a className="skip" href="#composition">跳过至创作主控区</a>
    <a className="skip" href="#monitor">跳过至监视器</a>
    <h1 className="brand" translate="no"><CircuitBoard aria-hidden="true" /> TELA <span>//</span> H3</h1>
    {health && <span className={`tag ${health.engineMode}`}>{health.engineMode === 'real' ? '真机' : '演示'}</span>}
    <span className={`doctor ${warning ? 'warning' : ''}`} role="status"
      title={doctor?.error ? errorMessage(doctor.error, '无法读取 Tela 环境诊断。') :
        doctor?.warnings.map(localizeScanWarning).join('\n') || hardware}>
      <Activity aria-hidden="true" />
      <span>{warning ? '环境警告' : doctor?.ok ? [hardware, '已就绪'].filter(Boolean).join(' · ') : '正在检查 GPU…'}</span>
    </span>
    <div className="utility-actions">
      <button type="button" className="utility-models" aria-label="模型路径" onClick={onModelSetup}>
        <FolderCog aria-hidden="true" /><span>模型路径</span>
      </button>
      <button type="button" className="utility-settings" aria-label="设置" onClick={onSettings}>
        <Settings2 aria-hidden="true" /><span>设置</span>
      </button>
      <button type="button" className="release" disabled={locked || pending} onClick={() => void releaseVram()}>
        <Zap aria-hidden="true" />{pending ? '正在释放…' : '释放显存'}
      </button>
      <button type="button" className="shutdown" aria-label="结束进程" onClick={onShutdown}>
        <Power aria-hidden="true" /><span>结束进程</span>
      </button>
      <div className="utility-feedback" role="status">
        {release.text && <span className={release.error ? 'banner error' : 'banner success'}>{release.text}</span>}
      </div>
    </div>
  </header>;
}

export function SettingsDialog({ initial, onClose, onSave }: {
  initial: Config; onClose: () => void; onSave: (config: Config) => Promise<void>;
}) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const update = (patch: Partial<Config>) => setDraft(previous => ({ ...previous, ...patch }));

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try { await onSave(draft); onClose(); }
    catch (error) { setError(errorMessage(error)); }
    finally { setSaving(false); }
  }

  return <Modal title="设置" onClose={onClose}>
    <form className="dialog-body stack" autoComplete="off" onSubmit={save} onInvalidCapture={localizeInvalidField} onInput={clearFieldError}>
      <label className="field"><span className="label">模型路径</span>
        <input name="modelsDir" required value={draft.modelsDir} spellCheck={false} onChange={event => update({ modelsDir: event.target.value })} />
      </label>
      <label className="field"><span className="label">Tela 程序路径</span>
        <input name="telaPath" required value={draft.telaPath} spellCheck={false} onChange={event => update({ telaPath: event.target.value })} />
      </label>
      <div className="fields two">
        <Select label="引擎模式" value={draft.engineMode} options={[{ value: 'auto', label: '自动' }, { value: 'real', label: '真机' }, { value: 'mock', label: '演示' }]} onChange={engineMode => update({ engineMode })} />
        <label className="field"><span className="label">服务端口</span>
          <input name="servePort" type="number" min={1} max={65535} required value={draft.servePort || ''} onChange={event => update({ servePort: Number(event.target.value) })} />
        </label>
      </div>
      <Select label="默认显存预算" value={draft.defaultVramBudget} options={budgetOptions} onChange={defaultVramBudget => update({ defaultVramBudget })} />
      <label className="check-row"><input type="checkbox" name="residentEngine" aria-describedby="resident-engine-note" checked={draft.residentEngine} onChange={event => update({ residentEngine: event.target.checked })} />常驻推理引擎 (tela serve)</label>
      <p id="resident-engine-note" className="field-note">复用常驻进程跳过冷启动；分镜、RefMod、局部重绘与图片模式自动回退 CLI；空闲 60 秒自动释放显存。</p>
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose}>关闭</button><button className="primary" disabled={saving}>{saving ? '正在保存…' : '保存设置'}</button></div>
    </form>
  </Modal>;
}
