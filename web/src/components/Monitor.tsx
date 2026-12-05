import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Download, Film, Image as ImageIcon, Monitor as MonitorIcon, Terminal, Trash2 } from 'lucide-react';
import type { JobRecord } from '../api/client';
import type { useJobStream } from '../api/useJobStream';
import { formatRenderDuration, framesToSeconds } from '../lib/math';

type Stream = ReturnType<typeof useJobStream>;
export const isActive = (job: JobRecord) => job.status === 'queued' || job.status === 'running';

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const durationFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const errorLog = /\b(?:error|failed|fatal|illegal byte sequence|no tensor|not found|unknown option|exception|out of memory)\b|^tela:(?!\s*\[?perf)/i;

export function Monitor({ job, jobs, stream, width, height, loaded, onSelect, onDelete }: {
  job?: JobRecord; jobs: JobRecord[]; stream: Stream; width: number; height: number; loaded: boolean;
  onSelect: (id: string) => void; onDelete: (job: JobRecord) => void;
}) {
  const running = Boolean(job && isActive(job));
  const [clock, setClock] = useState(Date.now);
  const [mediaDuration, setMediaDuration] = useState<{ id: string; seconds: number }>();
  const [mediaError, setMediaError] = useState('');
  const [follow, setFollow] = useState(true);
  const [hover, setHover] = useState(false);
  const terminal = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const startedAt = job?.startedAt;
  useEffect(() => {
    if (running && details.current) details.current.open = true;
  }, [job?.id, running]);

  useEffect(() => {
    if (!running) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);

  useEffect(() => {
    if (follow && !hover && terminal.current) terminal.current.scrollTop = terminal.current.scrollHeight;
  }, [stream.logs, follow, hover]);

  const image = job?.request.mode === 'H3-Image';
  const output = job?.status === 'completed' ? job.outputUrl : undefined;
  const preview = running ? stream.preview : undefined;
  const progress = stream.progress?.progress ?? job?.progress ?? 0;
  const lastLog = stream.logs.at(-1)?.line;
  const stage = lastLog?.match(/^\[([^\]]+)\]/)?.[1];
  const elapsed = startedAt ? Math.max(0, Math.floor((clock - Date.parse(startedAt)) / 1000)) : 0;
  const renderDuration = formatRenderDuration(startedAt, job?.finishedAt);
  const dimension = job?.request ?? { width, height };
  const requestSeed = job?.request.seed ?? -1;

  return <section id="monitor" className="monitor" aria-labelledby="monitor-title" tabIndex={-1}>
    <div className="panel-head">
      <h2 id="monitor-title"><MonitorIcon aria-hidden="true" /> Monitor</h2>
      <span className={`monitor-state ${running ? 'live' : ''}`} role="status">{job?.status ?? 'Standby'}</span>
    </div>
    <div className="stage">
      <div className="stage-view">{output && job ? (
        image
          ? <img key={job.id} className="output-media" src={output} alt={`Generated image: ${job.request.prompt}`}
              width={dimension.width} height={dimension.height} onError={() => setMediaError(job.id)} />
          : <video key={job.id} className="output-media" src={output} controls loop playsInline preload="metadata"
              aria-label={`Generated video: ${job.request.prompt}`}
              onError={() => setMediaError(job.id)} onLoadedMetadata={event => setMediaDuration({ id: job.id, seconds: event.currentTarget.duration })} />
      ) : preview ? <>
        <img className="output-media live-preview" src={preview.dataUrl} width={preview.width} height={preview.height}
          alt="Denoising preview of the current render" />
        <span className="live-preview-label">Live preview</span>
      </> : <div className="stage-guide" style={{ '--guide-ratio': dimension.width / dimension.height } as CSSProperties}>
        <i className="corner tl" /><i className="corner tr" /><i className="corner bl" /><i className="corner br" />
        <div className="guide-caption">
          <span className="crosshair" aria-hidden="true" />
          <span>{running ? (job?.status === 'queued' ? 'Queued' : 'Rendering') : job?.status === 'failed' ? 'Render failed' : job?.status === 'cancelled' ? 'Render cancelled' : 'Ready to render'}</span>
        </div>
      </div>}</div>
      {running && <div className="render-progress">
        <div className="section-head" role="status">
          <span className="mono">{stream.progress?.stage ?? stage ??
            (job?.status === 'queued' ? 'Waiting for engine' : 'Starting engine')}</span>
          <span className="mono">{progress}%</span>
        </div>
        <progress value={progress} max={100} aria-label="Render progress" />
        <div className="section-head muted mono">
          <span>{stream.connected === false ? 'Reconnecting to render stream…' : <time>Elapsed {elapsed}s</time>}</span>
        </div>
      </div>}
    </div>
    {job?.error && <p className="banner error monitor-banner" role="alert">{job.error}</p>}
    {job && mediaError === job.id && <p className="banner error monitor-banner" role="alert">The output preview could not load. Use Download to open the file directly.</p>}
    <div className="monitor-meta">
      <div className="meta-values mono"><span>{dimension.width} × {dimension.height}</span>
        {job && <>
          <span>{image ? '1 frame' : `${durationFormat.format(mediaDuration && mediaDuration.id === job.id
            ? mediaDuration.seconds : framesToSeconds(job.request.frames))}s`}</span>
          <span>Seed {requestSeed < 0 ? 'random' : requestSeed}</span>
        </>}
        {renderDuration !== undefined && <span className="whitespace-nowrap">Time {renderDuration}</span>}
      </div>
      {output && job && <a className="button small" href={output} download={job.outputFilename}><Download aria-hidden="true" /> Download</a>}
    </div>
    <details className="log-drawer disclosure" ref={details} onToggle={() => {
      if (details.current?.open && follow && terminal.current) terminal.current.scrollTop = terminal.current.scrollHeight;
    }}>
      <summary><Terminal aria-hidden="true" /> Live Log</summary>
      <div className="terminal" ref={terminal} tabIndex={0} aria-label="Render log"
        onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}>
        {stream.logs.length ? stream.logs.map((entry, index) =>
          <div className={errorLog.test(entry.line) ? 'log-error' : undefined} key={index}>{entry.line}</div>)
          : <p className="muted">{running ? 'Waiting for log output…' : 'No log output for this render.'}</p>}
      </div>
      <label className="log-follow"><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} /> Follow log</label>
    </details>
    <div className="history">
      <div className="section-head"><h3 id="history-title">History</h3><span className="muted mono">{jobs.length}</span></div>
      <ul className="filmstrip" aria-labelledby="history-title">
        {!jobs.length && <li className="muted">{loaded ? 'Renders will appear here.' : 'Loading history…'}</li>}
        {jobs.map((item, index) => {
          const completed = item.status === 'completed';
          const itemDuration = completed ? formatRenderDuration(item.startedAt, item.finishedAt) : undefined;
          const historyTime = completed ? clockFormat.format(new Date(item.createdAt)) : item.status;
          return <li key={item.id} className={`history-item ${job?.id === item.id ? 'selected' : ''}`}>
            <button type="button" className="history-select" aria-pressed={job?.id === item.id} onClick={() => onSelect(item.id)}
              title={item.request.prompt} aria-label={`Inspect ${item.request.mode} render: ${item.request.prompt}`}
              aria-description={itemDuration === undefined ? undefined : `Render time ${itemDuration}`}>
              {item.outputUrl && item.request.mode === 'H3-Image'
                ? <img width={48} height={34} loading="lazy" src={item.outputUrl} alt="" />
                : item.outputUrl && index < 6
                  ? <video className="film-preview" preload="metadata" src={item.outputUrl + '#t=0.01'} width={48} height={34} aria-hidden="true" tabIndex={-1} />
                  : item.request.mode === 'H3-Image' ? <ImageIcon aria-hidden="true" /> : <Film aria-hidden="true" />}
              <span><strong>{item.request.mode}</strong><small className="tabular-nums">{historyTime}{itemDuration !== undefined && ` · ${itemDuration}`}</small></span>
            </button>
            <button type="button" className="icon-button history-delete" disabled={isActive(item)} aria-label={`Delete ${item.request.mode} render from history`}
              onClick={() => onDelete(item)}><Trash2 aria-hidden="true" /></button>
          </li>;
        })}
      </ul>
    </div>
  </section>;
}
