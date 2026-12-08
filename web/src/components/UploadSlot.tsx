import { useRef, useState } from 'react';
import { AudioLines, Film, Upload, X } from 'lucide-react';
import { api, errorMessage, type MediaKind, type UploadedMedia } from '../api/client';

const extensions: Record<MediaKind, string> = {
  image: '.jpg,.jpeg,.png,.webp,.bmp',
  video: '.mp4,.mov,.webm,.mkv,.avi,.m4v',
  audio: '.wav,.mp3,.flac,.m4a,.aac,.ogg,.opus,.aiff',
};

export function UploadSlot({ label, kinds, items, onChange, onBusy, multiple = false, hint }: {
  label: string; kinds: readonly MediaKind[]; items: UploadedMedia[];
  onChange: (items: UploadedMedia[]) => void; onBusy: (delta: number) => void;
  multiple?: boolean; hint?: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const inflight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drag, setDrag] = useState(false);
  const accept = kinds.map(kind => extensions[kind]).join(',');

  async function upload(files: FileList | null) {
    if (inflight.current || !files?.length) return;
    inflight.current = true;
    setBusy(true);
    onBusy(1);
    setError('');
    try {
      const allowed = accept.split(',');
      const selected = Array.from(files).slice(0, multiple ? files.length : 1);
      const results = await Promise.allSettled(selected.map(async file => {
        const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
        if (!allowed.includes(extension)) throw new Error(`不支持的文件格式：${file.name}`);
        return api.upload(file);
      }));
      const uploads = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      const failures = results.flatMap(result => result.status === 'rejected' ? [errorMessage(result.reason, '上传失败，请重试。')] : []);
      if (uploads.length) onChange(multiple ? [...items, ...uploads] : uploads);
      if (failures.length) setError(failures.join(' · '));
    } finally {
      inflight.current = false;
      setBusy(false);
      onBusy(-1);
    }
  }

  return <div className="upload-slot">
    <input hidden ref={picker} type="file" accept={accept} multiple={multiple} aria-label={label}
      onChange={event => { void upload(event.target.files); event.target.value = ''; }} />
    <button type="button" className={`dropzone ${drag ? 'dragging' : ''}`} disabled={busy}
      onClick={() => picker.current?.click()}
      onDragOver={event => { event.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={event => { event.preventDefault(); setDrag(false); void upload(event.dataTransfer.files); }}>
      <Upload aria-hidden="true" /><span><strong>{busy ? '正在上传…' : label}</strong>{hint && <small>{hint}</small>}</span>
    </button>
    {items.length > 0 && <ul className="media-chips">
      {items.map(item => {
        const name = item.originalName ?? item.filename;
        return <li key={item.id}>
          {item.kind === 'image' && <img src={item.url} width={28} height={24} alt="" />}
          {item.kind === 'video' && <Film aria-hidden="true" />}
          {item.kind === 'audio' && <AudioLines aria-hidden="true" />}
          {item.url ? <a href={item.url} target="_blank" rel="noreferrer" title={name}>{name}</a> : <span title={name}>{name}</span>}
          <button className="icon-button" type="button" disabled={busy} aria-label={`移除 ${name}`}
            onClick={() => onChange(items.filter(media => media.id !== item.id))}><X aria-hidden="true" /></button>
        </li>;
      })}
    </ul>}
    {error && <p className="banner error" role="alert">{error}</p>}
  </div>;
}
