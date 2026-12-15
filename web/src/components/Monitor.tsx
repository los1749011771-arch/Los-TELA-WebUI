import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Download, Film, Image as ImageIcon, Monitor as MonitorIcon, Sparkles, Terminal, Trash2 } from 'lucide-react';
import { errorMessage, type JobRecord, type UpscalerModel } from '../api/client';
import type { useJobStream } from '../api/useJobStream';
import { formatRenderDuration, framesToSeconds } from '../lib/math';
import { localizeStage } from '../lib/locale';

type Stream = ReturnType<typeof useJobStream>;
export const isActive = (job: JobRecord) => job.status === 'queued' || job.status === 'running';

const clockFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const durationFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const errorLog = /\b(?:error|failed|fatal|illegal byte sequence|no tensor|not found|unknown option|exception|out of memory)\b|^tela:(?!\s*\[?perf)/i;

const statusLabels = {
  queued: '排队中', running: '生成中', completed: '已完成', failed: '已失败', cancelled: '已取消',
} satisfies Record<JobRecord['status'], string>;

export function Monitor({ onFaceFix, job, jobs, stream, width, height, loaded, upscaling, onSelect, onDelete, onReuseSeed, onUpscale }: {
  job?: JobRecord; jobs: JobRecord[]; stream: Stream; width: number; height: number; loaded: boolean;
  upscaling?: boolean;
  onSelect: (id: string) => void; onDelete: (job: JobRecord) => void;
  onReuseSeed: (seed: number) => void;
  onFaceFix: (job: JobRecord) => void;
  onUpscale?: (job: JobRecord, model: UpscalerModel) => void;
}) {
  const running = Boolean(job && isActive(job));
  const [clock, setClock] = useState(Date.now);
  const [mediaDuration, setMediaDuration] = useState<{ id: string; seconds: number }>();
  const [mediaError, setMediaError] = useState('');
  const [follow, setFollow] = useState(true);
  const [hover, setHover] = useState(false);
  const [upscaleModel, setUpscaleModel] = useState<UpscalerModel>('relayvsr');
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

  const image = job?.request.mode === 'H3-Image' || Boolean(job?.outputFilename.toLowerCase().endsWith('.png'));
  const output = job?.status === 'completed' ? job.outputUrl : undefined;
  const preview = running ? stream.preview : undefined;
  const progress = stream.progress?.progress ?? job?.progress ?? 0;
  const lastLog = stream.logs.at(-1)?.line;
  const progressDetail = stream.progress;
  const stage = progressDetail?.stage ?? lastLog?.match(/^\[([^\]]+)\]/)?.[1] ?? '';
  const stageLabel = localizeStage(
    stage || (job?.status === 'queued' ? '等待引擎' : '正在生成'),
    progressDetail?.shot,
    progressDetail?.totalShots,
  );
  const elapsed = startedAt ? Math.max(0, Math.floor((clock - Date.parse(startedAt)) / 1000)) : 0;
  const renderDuration = formatRenderDuration(startedAt, job?.finishedAt);
  const dimension = job?.request ?? { width, height };
  const requestSeed = job?.request.seed;

  return <section id="monitor" className="monitor" aria-labelledby="monitor-title" tabIndex={-1}>
    <div className="panel-head">
      <h2 id="monitor-title"><MonitorIcon aria-hidden="true" /> 监视器</h2>
      <span className={`monitor-state ${running ? 'live' : ''}`} role="status">{job ? statusLabels[job.status] : '待机'}</span>
    </div>
    <div className="stage">
      <div className="stage-view">{output && job ? (
        image
          ? <img key={job.id} className="output-media" src={output} alt={`生成的图像：${job.request.prompt}`}
              width={dimension.width} height={dimension.height} onError={() => setMediaError(job.id)} />
          : <video key={job.id} className="output-media" src={output} controls loop playsInline preload="metadata"
              aria-label={`生成的视频：${job.request.prompt}`}
              onError={() => setMediaError(job.id)} onLoadedMetadata={event => setMediaDuration({ id: job.id, seconds: event.currentTarget.duration })} />
      ) : preview ? <>
        <img className="output-media live-preview" src={preview.dataUrl} width={preview.width} height={preview.height}
          alt="当前任务的采样画面" />
        <span className="live-preview-label">实时采样预览</span>
      </> : <div className="stage-guide" style={{ '--guide-ratio': dimension.width / dimension.height } as CSSProperties}>
        <i className="corner tl" /><i className="corner tr" /><i className="corner bl" /><i className="corner br" />
        <div className="guide-caption">
          <span className="crosshair" aria-hidden="true" />
          <span>{job && job.status !== 'completed' ? statusLabels[job.status] : '准备就绪'}</span>
        </div>
      </div>}</div>
      {running && <div className="render-progress">
        <div className="section-head" role="status">
          <span className="mono">{stageLabel}</span>
          <span className="mono">{progress}%</span>
        </div>
        <progress value={progress} max={100} aria-label="生成进度" />
        <div className="section-head muted mono">
          <span>{stream.connected === false ? '正在重新连接实时日志…' : <time>已用时 {elapsed} 秒</time>}</span>
        </div>
      </div>}
    </div>
    {job?.error && <p className="banner error monitor-banner" role="alert">{errorMessage(job.error, '生成失败，请查看实时日志。')}</p>}
    {job && mediaError === job.id && <p className="banner error monitor-banner" role="alert">无法加载预览，可下载文件后查看。</p>}
    <div className="monitor-meta">
      <div className="meta-values mono"><span>{dimension.width} × {dimension.height}</span>
        {job && <>
          <span>{image ? '1 帧' : `${durationFormat.format(mediaDuration && mediaDuration.id === job.id
            ? mediaDuration.seconds : framesToSeconds(job.request.frames))} 秒`}</span>
          {requestSeed !== undefined && <span className="meta-seed">
            <span>Seed {requestSeed === -1 ? '随机' : requestSeed}</span>
            {requestSeed >= 0 && <button type="button" className="small muted reuse-seed"
              onClick={() => onReuseSeed(requestSeed)}>复用种子</button>}
          </span>}
        </>}
        {renderDuration !== undefined && <span className="whitespace-nowrap">耗时 {renderDuration}</span>}
      </div>
      {output && job && <div className="monitor-actions">
        {onUpscale && <div className="upscale-inline">
          <select aria-label="一键超分模型" value={upscaleModel} disabled={running || upscaling}
            onChange={event => setUpscaleModel(event.target.value as UpscalerModel)}>
            <option value="relayvsr">RelayVSR 2x</option>
            <option value="relayvsr-x4">RelayVSR 4x</option>
            <option value="seedvr2">SeedVR2 2x</option>
            <option value="seedvr2-7b">SeedVR2 7B</option>
          </select>
          <button type="button" className="small primary-outline" disabled={running || upscaling}
            onClick={() => onUpscale(job, upscaleModel)}>
            <Sparkles aria-hidden="true" /> {upscaling ? '正在提交…' : '一键超分'}
          </button>
        </div>}
        <button type="button" className="small" onClick={()=>onFaceFix(job)}>高清修脸</button>
        <a className="button small" href={output} download={job.outputFilename}><Download aria-hidden="true" /> 下载成片</a>
      </div>}
    </div>
    <details className="log-drawer disclosure" ref={details} onToggle={() => {
      if (details.current?.open && follow && terminal.current) terminal.current.scrollTop = terminal.current.scrollHeight;
    }}>
      <summary><Terminal aria-hidden="true" /> 实时日志</summary>
      <div className="terminal" ref={terminal} tabIndex={0} aria-label="生成日志"
        onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}>
        {stream.logs.length ? stream.logs.map((entry, index) =>
          <div className={errorLog.test(entry.line) ? 'log-error' : undefined} key={index}>{entry.line}</div>)
          : <p className="muted">{running ? '正在等待日志…' : '此任务暂无日志。'}</p>}
      </div>
      <label className="log-follow"><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} /> 自动滚动</label>
    </details>
    <div className="history">
      <div className="section-head"><h3 id="history-title">历史记录</h3><span className="muted mono">{jobs.length}</span></div>
      <ul className="filmstrip" aria-labelledby="history-title">
        {!jobs.length && <li className="muted">{loaded ? '生成记录将显示在这里。' : '正在加载历史记录…'}</li>}
        {jobs.map((item, index) => {
          const completed = item.status === 'completed';
          const itemDuration = completed ? formatRenderDuration(item.startedAt, item.finishedAt) : undefined;
          const historyTime = completed ? clockFormat.format(new Date(item.createdAt)) : statusLabels[item.status];
          return <li key={item.id} className={`history-item ${job?.id === item.id ? 'selected' : ''}`}>
            <button type="button" className="history-select" aria-pressed={job?.id === item.id} onClick={() => onSelect(item.id)}
              title={item.request.prompt} aria-label={`查看 ${item.request.mode} 生成记录：${item.request.prompt}`}
              aria-description={itemDuration === undefined ? undefined : `生成耗时 ${itemDuration}`}>
              {item.outputUrl && (item.request.mode === 'H3-Image' || item.outputFilename.toLowerCase().endsWith('.png'))
                ? <img width={48} height={34} loading="lazy" src={item.outputUrl} alt="" />
                : item.outputUrl && index < 6
                  ? <video className="film-preview" preload="metadata" src={item.outputUrl + '#t=0.01'} width={48} height={34} aria-hidden="true" tabIndex={-1} />
                  : (item.request.mode === 'H3-Image' || item.outputFilename.toLowerCase().endsWith('.png')) ? <ImageIcon aria-hidden="true" /> : <Film aria-hidden="true" />}
              <span><strong>{item.request.mode}</strong><small className="tabular-nums">{historyTime}{itemDuration !== undefined && ` · ${itemDuration}`}</small></span>
            </button>
            <button type="button" className="icon-button history-delete" disabled={isActive(item)} aria-label={`删除 ${item.request.mode} 历史记录`}
              onClick={() => onDelete(item)}><Trash2 aria-hidden="true" /></button>
          </li>;
        })}
      </ul>
    </div>
  </section>;
}
