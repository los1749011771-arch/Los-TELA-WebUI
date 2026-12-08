import { useState, type FormEvent } from 'react';
import { api, errorMessage, type CreateRefModPayload, type UploadedMedia } from '../api/client';
import { Modal, Select } from './controls';
import { UploadSlot } from './UploadSlot';

export function RefModModal({ onClose, onCreated, onUploadBusy }: {
  onClose: () => void; onCreated: () => void; onUploadBusy: (delta: number) => void;
}) {
  const [name, setName] = useState('');
  const [refs, setRefs] = useState<UploadedMedia[]>([]);
  const [mask, setMask] = useState<UploadedMedia[]>([]);
  const [concept, setConcept] = useState('character');
  const [retention, setRetention] = useState('partially_preserved');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!refs.length) { setError('请至少添加一项参考素材。'); return; }
    const payload: CreateRefModPayload = { name, refs: refs.map(item => ({ absPath: item.absPath })), concept, retention,
      description: description || undefined, mask: mask[0]?.absPath };
    setBusy(true); setError('');
    try { await api.createRefMod(payload); onCreated(); onClose(); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  return <Modal title="制作 RefMod" onClose={onClose} busy={busy} className="refmod-dialog">
    <form className="dialog-body stack" onSubmit={event => void submit(event)} autoComplete="off">
      <label className="field"><span className="label">名称</span><input name="refmodName" required pattern="[a-zA-Z0-9_-]{1,64}" maxLength={64} spellCheck={false} value={name} placeholder="角色或概念名称…" onChange={event => setName(event.target.value)} /></label>
      <UploadSlot label="参考素材" hint="至少一项 · 图片、视频或音频" kinds={['image', 'video', 'audio']} items={refs} onChange={setRefs} onBusy={onUploadBusy} multiple />
      <UploadSlot label="可选遮罩" kinds={['image', 'video']} items={mask} onChange={setMask} onBusy={onUploadBusy} />
      <div className="fields two">
        <Select label="概念" value={concept} options={['character', 'object', 'style', 'voice', 'motion']} onChange={setConcept} />
        <Select label="保留程度" value={retention} options={[
          { value: 'fully_preserved', label: '完全保留' }, { value: 'partially_preserved', label: '部分保留' },
          { value: 'attribute_transfer', label: '属性迁移' }, { value: 'weak_reference', label: '弱参考' },
        ]} onChange={setRetention} />
      </div>
      <label className="field"><span className="label">描述（可选）</span><input name="refmodDescription" value={description} placeholder="补充需要保留的特征…" onChange={event => setDescription(event.target.value)} /></label>
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary" disabled={busy}>{busy ? '正在制作…' : '制作 RefMod'}</button></div>
    </form>
  </Modal>;
}
