import { useEffect, useMemo, useRef, useState } from 'react';
import type { FaceScan } from '../../../server/src/types';
import { api, errorMessage, type JobRecord, type RenderRequest, type UploadedMedia } from '../api/client';
import { Modal } from './controls';

export type FaceSource = JobRecord | UploadedMedia;

export function FaceFixModal({
  source,
  request,
  onClose,
  onQueued,
}: {
  source: FaceSource;
  request: RenderRequest;
  onClose: () => void;
  onQueued: (job: JobRecord) => void;
}) {
  const job = 'outputPath' in source ? source : undefined;
  const file = 'absPath' in source ? source : undefined;
  const path = job?.outputPath ?? file!.absPath;
  const url = job?.outputUrl ?? file?.url;
  const image = file ? file.kind === 'image' : /\.png$/i.test(path);
  const [scan, setScan] = useState<FaceScan>();
  const [frame, setFrame] = useState(0);
  const [ids, setIds] = useState<number[]>([]);
  const [expand, setExpand] = useState(15);
  const [feather, setFeather] = useState(16);
  const [strength, setStrength] = useState(0.45);
  const [mask, setMask] = useState<{ url: string; absPath: string }>();
  const [prompt, setPrompt] = useState(
    job?.request.prompt || request.prompt || '保持人物原有五官、表情、肤色和光照，面部清晰自然。',
  );
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const all = useMemo(() => [...new Set(scan?.boxes.flat().map((f) => f.id))], [scan]);
  const covered = scan?.boxes.filter((row) => row.some((f) => ids.includes(f.id))).length ?? 0;
  function seek(index: number) {
    setFrame(index);
    if (video.current) video.current.currentTime = index / 24;
  }
  function select(next: number[]) {
    setIds(next);
    setMask(undefined);
  }
  async function run(action: 'scan' | 'mask' | 'render') {
    if (busy) return;
    setError('');
    const ctrl = (controller.current = new AbortController());
    setBusy(action);
    try {
      if (action === 'scan') {
        const data = await api.scanFaces(job ? { jobId: job.id } : { filename: file!.filename }, ctrl.signal);
        setScan(data);
        select([...new Set(data.boxes.flat().map((f) => f.id))]);
        seek(
          Math.max(
            0,
            data.boxes.findIndex((row) => row.length > 0),
          ),
        );
      } else if (action === 'mask' && scan) {
        setMask(await api.faceMask({ scanId: scan.id, ids, expand, feather }, ctrl.signal));
      } else if (action === 'render' && scan && mask) {
        const matching = image === (request.mode === 'H3-Image');
        const models = matching ? request : undefined;
        const { job: result } = await api.render({
          mode: image ? 'H3-Image' : 'Ref2VA',
          prompt: prompt.trim(),
          width: scan.width,
          height: scan.height,
          frames: scan.boxes.length,
          checkpoint: models?.checkpoint,
          textEncoder: models?.textEncoder,
          videoVae: models?.videoVae,
          audioVae: models?.audioVae,
          imageVae: models?.imageVae,
          loras: models?.loras,
          sampler: request.sampler,
          steps: request.steps,
          cfg: request.cfg,
          knots: request.knots,
          seed: request.seed,
          quant: request.quant,
          vramBudget: request.vramBudget,
          spark: request.spark,
          stepCache: 'off',
          canvas: path,
          mask: { absPath: mask.absPath },
          facefix: true,
          denoise: strength,
          windowFrames:
            !image &&
            ['er_sde', 'res_multistep', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde'].includes(request.sampler ?? '')
              ? scan.boxes.length
              : undefined,
          audio: image ? undefined : scan.hasAudio ? path : 'none',
        });
        onQueued(result);
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setError(errorMessage(e, '处理失败，请检查素材和本地服务。'));
    } finally {
      setBusy('');
    }
  }
  const close = () => {
    if (busy !== 'render') {
      controller.current?.abort();
      onClose();
    }
  };
  return (
    <Modal title="自动人脸遮罩 · 高清修脸" onClose={close} busy={busy === 'render'} className="face-dialog">
      <div className="dialog-body stack">
        <div className="face-preview">
          <div className="face-source">
            {image ? (
              <img src={url} alt="原图" />
            ) : (
              <video
                ref={video}
                muted
                playsInline
                preload="auto"
                src={url}
                onError={() => setError('浏览器无法预览此视频，请转成 H.264 MP4 后再试。')}
              />
            )}
            {scan?.boxes[frame]?.map((f) => (
              <button
                type="button"
                key={f.id}
                disabled={!!busy}
                className="face-box"
                aria-label={'轨迹 ' + f.id}
                aria-pressed={ids.includes(f.id)}
                onClick={() => select(ids.includes(f.id) ? ids.filter((id) => id !== f.id) : [...ids, f.id])}
                style={{
                  left: (f.x - (f.w * expand) / 200) * 100 + '%',
                  top: (f.y - (f.h * expand) / 200) * 100 + '%',
                  width: f.w * (100 + expand) + '%',
                  height: f.h * (100 + expand) + '%',
                }}
              >
                {f.id}
              </button>
            ))}
          </div>
          {mask &&
            (image ? (
              <img src={mask.url} alt="黑白遮罩" />
            ) : (
              <video
                src={mask.url}
                controls
                playsInline
                loop
                muted
                aria-label="黑白遮罩"
                onTimeUpdate={(e) => {
                  if (scan && !e.currentTarget.paused)
                    seek(Math.min(scan.boxes.length - 1, Math.floor(e.currentTarget.currentTime * 24)));
                }}
              />
            ))}
        </div>
        {!scan && (
          <p className="field-note">在本机用 CPU 检测人脸。视频按 24 帧/秒分析，最长 60 秒。原文件保持不变。</p>
        )}
        {scan && (
          <>
            {!image && (
              <label className="field">
                <span className="label">
                  检查轨迹 · 第 {frame + 1} / {scan.boxes.length} 帧 · 已选区域覆盖 {covered} 帧
                </span>
                <input
                  type="range"
                  min={0}
                  max={scan.boxes.length - 1}
                  value={frame}
                  onChange={(e) => seek(+e.target.value)}
                />
              </label>
            )}
            <div className="face-tracks">
              <button
                type="button"
                className="small"
                disabled={!!busy}
                onClick={() => select(ids.length === all.length ? [] : all)}
              >
                {ids.length === all.length ? '全不选' : '全选'}
              </button>
              {all.map((id) => (
                <label className="check-row" key={id}>
                  <input
                    type="checkbox"
                    checked={ids.includes(id)}
                    disabled={!!busy}
                    onChange={(e) => {
                      select(e.target.checked ? [...ids, id] : ids.filter((v) => v !== id));
                      seek(scan.boxes.findIndex((row) => row.some((f) => f.id === id)));
                    }}
                  />
                  轨迹 {id}
                </label>
              ))}
            </div>
            <p className="field-note">点击脸框或勾选轨迹。遮挡、快速移动可能导致同一人物分成多段或串人，请拖动检查。</p>
            <div className="fields three">
              <label className="field">
                扩展 {expand}%
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={expand}
                  disabled={!!busy}
                  onChange={(e) => {
                    setExpand(+e.target.value);
                    setMask(undefined);
                  }}
                />
              </label>
              <label className="field">
                羽化 {feather} px
                <input
                  type="range"
                  min="0"
                  max="64"
                  value={feather}
                  disabled={!!busy}
                  onChange={(e) => {
                    setFeather(+e.target.value);
                    setMask(undefined);
                  }}
                />
              </label>
              <label className="field">
                重绘幅度 {strength.toFixed(2)}
                <input
                  type="range"
                  min="0.01"
                  max="1"
                  step="0.01"
                  value={strength}
                  disabled={!!busy}
                  onChange={(e) => setStrength(+e.target.value)}
                />
              </label>
            </div>
            <label className="field">
              修脸提示词
              <textarea rows={2} value={prompt} disabled={!!busy} onChange={(e) => setPrompt(e.target.value)} />
            </label>
            <p className="field-note">
              {scan.width} × {scan.height} · {image ? '图片' : scan.boxes.length + ' 帧 / 24 fps'} ·{' '}
              {image === (request.mode === 'H3-Image') ? '当前模型与 LoRA' : '对应类型的默认模型'} · {request.sampler} ·
              步间缓存关闭
              {scan.originalFrames !== scan.boxes.length && ' · 已按 H3 帧数规则对齐，时长可能略有变化'}
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="banner error">
            {error}
          </p>
        )}
        {busy && (
          <p role="status">
            {busy === 'scan' ? '正在逐帧检测人脸…' : busy === 'mask' ? '正在编码遮罩…' : '正在提交修脸任务…'}
          </p>
        )}
        <div className="dialog-actions">
          {mask && (
            <a className="button small" download href={mask.url}>
              下载遮罩
            </a>
          )}
          <button type="button" disabled={busy === 'render'} onClick={close}>
            {busy ? '取消' : '关闭'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!!busy || (!!scan && !covered) || (!!mask && !prompt.trim())}
            onClick={() => void run(!scan ? 'scan' : !mask ? 'mask' : 'render')}
          >
            {!scan ? '检测人脸' : !mask ? '生成并预览遮罩' : '开始高清修脸'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
