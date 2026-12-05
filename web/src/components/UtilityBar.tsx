import { useState, type FormEvent } from 'react';
import { Activity, CircuitBoard, Settings2, Zap } from 'lucide-react';
import { errorMessage, type Config, type DoctorResponse, type Health } from '../api/client';
import { Modal, Select } from './controls';

export const budgets = ['auto', '6gb', '8gb', '12gb', '16gb', '24gb'] as const;

function hardwareName(diagnostics: unknown) {
  if (!diagnostics || typeof diagnostics !== 'object' || !('gpu' in diagnostics)) return '';
  const gpu = diagnostics.gpu;
  if (!gpu || typeof gpu !== 'object' || !('name' in gpu) || typeof gpu.name !== 'string') return '';
  const architecture = 'architecture' in gpu && typeof gpu.architecture === 'string' ? gpu.architecture : '';
  return [gpu.name.replace(/^NVIDIA GeForce /, ''), architecture].filter(Boolean).join(' · ');
}

export function UtilityBar({ health, doctor, doctorError, locked, onSettings, onRelease }: {
  health?: Health; doctor?: DoctorResponse; doctorError: boolean; locked: boolean;
  onSettings: () => void; onRelease: () => Promise<string>;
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
    <a className="skip" href="#composition">Skip to composition</a>
    <h1 className="brand" translate="no"><CircuitBoard aria-hidden="true" /> TELA <span>//</span> H3</h1>
    {health && <span className={`tag ${health.engineMode}`}>{health.engineMode.toUpperCase()}</span>}
    <span className={`doctor ${warning ? 'warning' : ''}`} role="status"
      title={doctor?.error || doctor?.warnings.join('\n') || hardware}>
      <Activity aria-hidden="true" />
      <span>{warning ? 'Doctor warning' : hardware || (doctor?.ok ? 'Doctor ready' : 'Checking GPU…')}</span>
    </span>
    <div className="utility-actions">
      <button type="button" className="utility-settings" aria-label="Settings" onClick={onSettings}>
        <Settings2 aria-hidden="true" /><span>Settings</span>
      </button>
      <button type="button" className="release" disabled={locked || pending} onClick={() => void releaseVram()}>
        <Zap aria-hidden="true" />{pending ? 'Releasing…' : 'Release VRAM'}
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

  return <Modal title="Settings" onClose={onClose}>
    <form className="dialog-body stack" autoComplete="off" onSubmit={save}>
      <label className="field"><span className="label">Models directory</span>
        <input name="modelsDir" required value={draft.modelsDir} spellCheck={false} onChange={event => update({ modelsDir: event.target.value })} />
      </label>
      <label className="field"><span className="label">Tela executable</span>
        <input name="telaPath" required value={draft.telaPath} spellCheck={false} onChange={event => update({ telaPath: event.target.value })} />
      </label>
      <div className="fields two">
        <Select label="Engine mode" value={draft.engineMode} options={['auto', 'real', 'mock']} onChange={engineMode => update({ engineMode })} />
        <label className="field"><span className="label">Serve port</span>
          <input name="servePort" type="number" min={1} max={65535} required value={draft.servePort || ''} onChange={event => update({ servePort: Number(event.target.value) })} />
        </label>
      </div>
      <Select label="Default VRAM budget" value={draft.defaultVramBudget} options={budgets} onChange={defaultVramBudget => update({ defaultVramBudget })} />
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose}>Close</button><button className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save Settings'}</button></div>
    </form>
  </Modal>;
}
