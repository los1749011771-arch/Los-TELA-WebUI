import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import type { InferenceSession } from 'onnxruntime-node';
import { InputError, repoDir } from './config.js';
import { writableStoragePath } from './storage.js';
import type { Config, FaceBox, FaceScan } from './types.js';

const side = 640;
const model = join(repoDir, 'server/assets/yunet/face_detection_yunet_2023mar.onnx');
type Detection = Omit<FaceBox, 'id'>;
function overlap(a: Detection, b: Detection) {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

async function detect(session: InferenceSession, input: Float32Array, width: number, height: number) {
  const { Tensor } = await import('onnxruntime-node');
  const pixels = width * height;
  const output = await session.run({ input: new Tensor('float32', input, [1, 3, height, width]) });
  const candidates: (Detection & { score: number })[] = [];
  for (const stride of [8, 16, 32]) {
    const cls = output['cls_' + stride]!.data as Float32Array;
    const obj = output['obj_' + stride]!.data as Float32Array;
    const box = output['bbox_' + stride]!.data as Float32Array;
    const cols = width / stride;
    for (let i = 0; i < pixels / (stride * stride); i++) {
      const score = Math.sqrt(cls[i]! * obj[i]!);
      if (!(score >= 0.68)) continue;
      const w = (Math.exp(box[i * 4 + 2]!) * stride) / width;
      const h = (Math.exp(box[i * 4 + 3]!) * stride) / height;
      const x = (((i % cols) + box[i * 4]!) * stride) / width - w / 2;
      const y = ((Math.floor(i / cols) + box[i * 4 + 1]!) * stride) / height - h / 2;
      candidates.push({ x, y, w, h, score });
    }
  }
  const faces: Detection[] = [];
  for (const { x, y, w, h } of candidates.sort((a, b) => b.score - a.score)) {
    if (faces.every((other) => overlap(other, { x, y, w, h }) < 0.3)) faces.push({ x, y, w, h });
    if (faces.length === 24) break;
  }
  return faces;
}

// Associate short tracks by motion and overlap. Never extrapolate through a long disappearance.
export function trackFaces(frames: Detection[][]) {
  const tracks = new Map<number, { last: FaceBox; frame: number; dx: number; dy: number }>();
  const result: FaceBox[][] = frames.map(() => []);
  let next = 1;
  frames.forEach((faces, frame) => {
    const pairs = [];
    for (const [id, t] of tracks) {
      const gap = frame - t.frame;
      if (gap > 4) {
        tracks.delete(id);
        continue;
      }
      const p = { ...t.last, x: t.last.x + t.dx * gap, y: t.last.y + t.dy * gap };
      for (const face of faces) {
        const d = Math.hypot((face.x + face.w / 2 - p.x - p.w / 2) / p.w, (face.y + face.h / 2 - p.y - p.h / 2) / p.h);
        const size = Math.abs(Math.log(face.w / p.w)) + Math.abs(Math.log(face.h / p.h));
        if (d < 0.95 && size < 1.1) pairs.push({ id, face, cost: d + size * 0.4 - overlap(p, face) + gap * 0.08 });
      }
    }
    const used = new Map<Detection, number>();
    const ids = new Set<number>();
    for (const pair of pairs.sort((a, b) => a.cost - b.cost)) {
      if (ids.has(pair.id) || used.has(pair.face)) continue;
      ids.add(pair.id);
      used.set(pair.face, pair.id);
    }
    for (const face of faces) {
      const id = used.get(face) ?? next++;
      const t = tracks.get(id);
      const gap = t ? frame - t.frame : 1;
      if (t)
        for (let k = 1; k < gap; k++) {
          const mix = (a: number, b: number) => a + ((b - a) * k) / gap;
          result[t.frame + k]!.push({
            id,
            x: mix(t.last.x, face.x),
            y: mix(t.last.y, face.y),
            w: mix(t.last.w, face.w),
            h: mix(t.last.h, face.h),
          });
        }
      const last = { ...face, id };
      tracks.set(id, { last, frame, dx: t ? (face.x - t.last.x) / gap : 0, dy: t ? (face.y - t.last.y) / gap : 0 });
      result[frame]!.push(last);
    }
  });
  return result;
}

const safeInput = [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'mov,matroska,webm,avi,image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe',
];
export async function scanFaces(path: string, image: boolean, signal: AbortSignal): Promise<FaceScan> {
  const { stdout } = await promisify(execFile)(
    'ffprobe',
    [
      '-v',
      'error',
      ...safeInput,
      '-show_entries',
      'stream=codec_type,width,height:stream_side_data=rotation',
      '-of',
      'json',
      path,
    ],
    { windowsHide: true, timeout: 15000, signal },
  );
  const streams: { codec_type: string; width: number; height: number; side_data_list?: { rotation?: number }[] }[] =
    JSON.parse(stdout).streams;
  const video = streams.find((s) => s.codec_type === 'video');
  if (!video?.width || !video.height) throw new InputError('无法读取画面尺寸。');
  const rotated = video.side_data_list?.some((s) => Math.abs(s.rotation ?? 0) === 90);
  const [w, h] = rotated ? [video.height, video.width] : [video.width, video.height];
  if (w * h > 16777216 || Math.min(w, h) < 32)
    throw new InputError('素材尺寸超出范围，请使用 32 像素以上、最多 1600 万像素的画面。');
  const scale = side / Math.max(w, h);
  const grid = (n: number) => Math.max(32, Math.round(n / 32) * 32);
  const width = Math.round(w * scale),
    height = Math.round(h * scale),
    pixels = side * side;
  const ort = await import('onnxruntime-node');
  const session = await ort.InferenceSession.create(model, { executionProviders: ['cpu'], intraOpNumThreads: 3 });
  const child = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      ...safeInput,
      '-i',
      path,
      '-an',
      '-vf',
      (image ? '' : 'fps=24,') + 'scale=' + width + ':' + height + ',pad=640:640:0:0',
      '-frames:v',
      image ? '1' : '1441',
      '-pix_fmt',
      'bgr24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], signal },
  );
  const done = once(child, 'close');
  done.catch(() => {});
  const bytes = Buffer.alloc(pixels * 3),
    input = new Float32Array(bytes.length);
  const frames: Detection[][] = [];
  let offset = 0;
  try {
    for await (const chunk of child.stdout) {
      for (let pos = 0; pos < chunk.length;) {
        const count = Math.min(bytes.length - offset, chunk.length - pos);
        chunk.copy(bytes, offset, pos, pos + count);
        offset += count;
        pos += count;
        if (offset !== bytes.length) continue;
        if (frames.length >= 1440) throw new InputError('请先将视频切成不超过 60 秒的片段。');
        for (let i = 0; i < pixels; i++) {
          input[i] = bytes[3 * i]!;
          input[pixels + i] = bytes[3 * i + 1]!;
          input[2 * pixels + i] = bytes[3 * i + 2]!;
        }
        const found = await detect(session, input, side, side);
        frames.push(
          found
            .map((f) => ({
              x: (f.x * side) / width,
              y: (f.y * side) / height,
              w: (f.w * side) / width,
              h: (f.h * side) / height,
            }))
            .filter((f) => f.x + f.w / 2 < 1 && f.y + f.h / 2 < 1 && f.x + f.w / 2 > 0 && f.y + f.h / 2 > 0),
        );
        offset = 0;
      }
    }
    if ((await done)[0] !== 0 || !frames.length || offset) throw new InputError('视频解码失败，请换用 MP4 或 PNG。');
  } finally {
    child.kill();
    await session.release();
  }
  if (!frames.some((f) => f.length)) throw new InputError('未识别到人脸，请换用更清晰的画面或手动上传遮罩。');
  const boxes = trackFaces(frames);
  const count = image ? 1 : 5 + 17 * Math.max(0, Math.round((boxes.length - 5) / 17));
  const originalFrames = boxes.length;
  while (boxes.length < count) boxes.push(boxes.at(-1)!);
  boxes.length = count;
  return {
    id: randomUUID(),
    width: grid(w),
    height: grid(h),
    originalFrames,
    boxes,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
  };
}

export function maskFrame(faces: FaceBox[], width: number, height: number, expand: number) {
  const frame = Buffer.alloc(width * height);
  for (const face of faces) {
    const cx = (face.x + face.w / 2) * width,
      cy = (face.y + face.h / 2) * height;
    const rx = (face.w * width * (1 + expand / 100)) / 2,
      ry = (face.h * height * (1 + expand / 100)) / 2;
    for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(height, cy + ry); y++) {
      const dx = rx * Math.sqrt(Math.max(0, 1 - ((y + 0.5 - cy) / ry) ** 2));
      const start = Math.max(0, Math.floor(cx - dx)),
        end = Math.min(width, Math.ceil(cx + dx));
      if (end > start) frame.fill(255, y * width + start, y * width + end);
    }
  }
  return frame;
}

export async function encodeMask(
  scan: FaceScan,
  ids: Set<number>,
  expand: number,
  feather: number,
  config: Config,
  signal: AbortSignal,
) {
  const { width, height, boxes } = scan;
  const image = boxes.length === 1;
  const filename = randomUUID() + (image ? '.png' : '.mp4');
  const path = await writableStoragePath(join(config.uploadsDir, filename), config);
  await mkdir(config.uploadsDir, { recursive: true });
  async function* frames() {
    for (const row of boxes)
      yield maskFrame(
        row.filter((f) => ids.has(f.id)),
        width,
        height,
        expand,
      );
  }
  const child = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-s',
      width + 'x' + height,
      '-r',
      '24',
      '-i',
      'pipe:0',
      ...(feather ? ['-vf', 'gblur=sigma=' + feather / 2] : []),
      ...(image
        ? ['-frames:v', '1']
        : ['-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']),
      '-n',
      path,
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], signal },
  );
  const done = once(child, 'close');
  try {
    const [[code]] = await Promise.all([done, pipeline(frames(), child.stdin)]);
    if (code !== 0) throw new InputError('遮罩编码失败，请检查 FFmpeg。');
    return { absPath: path, url: '/api/uploads/' + filename };
  } catch (error) {
    child.kill();
    await done.catch(() => {});
    await rm(path, { force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  }
}
