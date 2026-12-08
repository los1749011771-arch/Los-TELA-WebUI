import { useState, type FormEvent } from 'react';
import { api, errorMessage, type RefModAsset, type RefModMediaMeta, type UploadedMedia } from '../api/client';
import { Modal, Select } from './controls';
import { UploadSlot } from './UploadSlot';

function restoreMedia(meta: RefModMediaMeta): UploadedMedia {
  const filename = meta.filename || meta.absPath.split(/[\\/]/).pop() || 'reference';
  const kind = meta.kind ?? (/\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(meta.absPath) ? 'video'
    : /\.(wav|mp3|flac|m4a|aac|ogg|opus|aiff)$/i.test(meta.absPath) ? 'audio' : 'image');
  return { id: meta.absPath, absPath: meta.absPath, filename, originalName: meta.originalName,
    kind, url: meta.url?.startsWith('/api/uploads/') ? meta.url : '', sizeBytes: 0 };
}

function mediaMeta(item: UploadedMedia): RefModMediaMeta {
  return { absPath: item.absPath, filename: item.filename, originalName: item.originalName,
    kind: item.kind, url: item.url };
}

export function RefModModal({ onClose, onCreated, onSaved, onUploadBusy, editing }: {
  onClose: () => void; onCreated: () => void;
  onSaved: (updated: RefModAsset, previousAbsPath?: string) => void;
  onUploadBusy: (delta: number) => void; editing?: RefModAsset;
}) {
  const [name, setName] = useState(editing?.name ?? '');
  const [refs, setRefs] = useState<UploadedMedia[]>(() => editing?.meta?.refs.map(restoreMedia) ?? []);
  const [mask, setMask] = useState<UploadedMedia[]>(() => editing?.meta?.mask ? [restoreMedia(editing.meta.mask)] : []);
  const [concept, setConcept] = useState(editing?.meta?.concept ?? 'character');
  const [retention, setRetention] = useState(editing?.meta?.retention ?? (editing ? 'fully_preserved' : 'partially_preserved'));
  const [description, setDescription] = useState(editing?.meta?.description ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!refs.length && !(editing && name !== editing.name)) { setError('请至少添加一项参考素材。'); return; }
    if (!/^[\x20-\x7E]*$/.test(description)) { setError('描述仅支持英文 ASCII 字符，请改用英文或留空。'); return; }
    const payload = { name, refs: refs.map(item => ({ absPath: item.absPath,
      size: editing?.meta?.refs.find(ref => ref.absPath === item.absPath)?.size })),
      refMeta: refs.map(mediaMeta), concept, retention, description, mask: mask[0]?.absPath,
      maskMeta: mask[0] ? mediaMeta(mask[0]) : undefined };
    setBusy(true); setError('');
    try {
      if (editing) {
        const { refmod } = await api.updateRefMod(editing.name, payload);
        onSaved(refmod, editing.absPath);
      } else {
        await api.createRefMod(payload);
        onCreated();
      }
      onClose();
    } catch (failure) { setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }

  return <Modal title={editing ? '编辑 RefMod' : '制作 RefMod'} onClose={onClose} busy={busy} className="refmod-dialog">
    <form className="dialog-body stack" onSubmit={event => void submit(event)} autoComplete="off">
      <div className="field"><label className="label" htmlFor="refmod-name">名称</label><input id="refmod-name" name="refmodName" required pattern="[a-zA-Z0-9_-]{1,64}" maxLength={64} spellCheck={false} value={name} placeholder="角色或概念名称" aria-describedby="refmod-name-note" onChange={event => setName(event.target.value)} /><p id="refmod-name-note" className="field-note">仅支持英文字母、数字、下划线 _ 或短横线 -（最多 64 字符）。</p></div>
      <div><UploadSlot label="参考素材" hint="至少一项 · 图片、视频或音频" kinds={['image', 'video', 'audio']} items={refs} onChange={setRefs} onBusy={onUploadBusy} multiple />
        {editing && !editing.meta?.refs?.length && <p className="field-note">历史 RefMod 未记录原素材路径，修改参数需重新选择参考素材；仅改名可直接保存。</p>}</div>
      <UploadSlot label="可选遮罩" kinds={['image', 'video']} items={mask} onChange={setMask} onBusy={onUploadBusy} />
      <div className="fields two">
        <Select label="概念" value={concept} options={['character', 'object', 'style', 'voice', 'motion']} onChange={setConcept} />
        <Select label="保留程度" value={retention} options={[
          { value: 'fully_preserved', label: '完全保留' }, { value: 'partially_preserved', label: '部分保留' },
          { value: 'attribute_transfer', label: '属性迁移' }, { value: 'weak_reference', label: '弱参考' },
        ]} onChange={setRetention} />
      </div>
      <div className="field"><label className="label" htmlFor="refmod-description">描述（可选）</label><input id="refmod-description" name="refmodDescription" value={description} placeholder="补充需要保留的特征" aria-describedby="refmod-description-note" onChange={event => setDescription(event.target.value)} /><p id="refmod-description-note" className="field-note">Windows 版 tela 仅支持英文 ASCII 字符，可留空。</p></div>
      {error && <p className="banner error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button type="submit" className="primary" disabled={busy}>{busy ? (editing ? '正在保存…' : '正在制作…') : (editing ? '保存修改' : '制作 RefMod')}</button></div>
    </form>
  </Modal>;
}
