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
    if (!/^[\x20-\x7E]*$/.test(description)) { setError('描述仅支持英文 ASCII 字符，请改用英文或留空。'); return; }
    const payload: CreateRefModPayload = { name, refs: refs.map(item => ({ absPath: item.absPath })), concept, retention,
      description: description || undefined, mask: mask[0]?.absPath };
    setBusy(true); setError('');
    try { await api.createRefMod(payload); onCreated(); onClose(); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  return <Modal title="制作 RefMod" onClose={onClose} busy={busy} className="refmod-dialog">
    <form className="dialog-body stack" onSubmit={event => void submit(event)} autoComplete="off">
      <div className="field"><label className="label" htmlFor="refmod-name">名称</label><input id="refmod-name" name="refmodName" required pattern="[a-zA-Z0-9_-]{1,64}" maxLength={64} spellCheck={false} value={name} placeholder="角色或概念名称…" aria-describedby="refmod-name-note" onChange={event => setName(event.target.value)} /><p id="refmod-name-note" className="field-note">仅支持英文字母、数字、下划线 _ 或短横线 -（最多 64 字符）。</p></div>
      <UploadSlot label="参考素材" hint="至少一项 · 图片、视频或音频" kinds={['image', 'video', 'audio']} items={refs} onChange={setRefs} onBusy={onUploadBusy} multiple />
      <UploadSlot label="可选遮罩" kinds={['image', 'video']} items={mask} onChange={setMask} onBusy={onUploadBusy} />
      <div className="fields two">
        <Select label="概念" value={concept} options={['character', 'object', 'style', 'voice', 'motion']} onChange={setConcept} />
        <Select label="保留程度" value={retention} options={[
          { value: 'fully_preserved', label: '完全保留' }, { value: 'partially_preserved', label: '部分保留' },
          { value: 'attribute_transfer', label: '属性迁移' }, { value: 'weak_reference', label: '弱参考' },
        ]} onChange={setRetention} />
      </div>
      <div className="field"><label className="label" htmlFor="refmod-description">描述（可选）</label><input id="refmod-description" name="refmodDescription" value={description} placeholder="补充需要保留的特征…" aria-describedby="refmod-description-note" onChange={event => setDescription(event.target.value)} /><p id="refmod-description-note" className="field-note">Windows 版 tela 仅支持英文 ASCII 字符，可留空。</p></div>
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary" disabled={busy}>{busy ? '正在制作…' : '制作 RefMod'}</button></div>
    </form>
  </Modal>;
}
