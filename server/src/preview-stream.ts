import { StringDecoder } from 'node:string_decoder';
import { crc32, deflateSync } from 'node:zlib';
import type { SseEvent } from './types.js';

type Preview = Extract<SseEvent, { type: 'preview' }>['data'];

const kittyStart = '\x1b_G';
const kittyEnd = '\x1b\\';
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const maxImageBytes = 32 * 1024 * 1024;
const maxPayloadLength = Math.ceil(maxImageBytes / 3) * 4;
const ansiControl = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ansiPixel = /\x1b\[38;2;(\d{1,3});(\d{1,3});(\d{1,3})m\x1b\[48;2;(\d{1,3});(\d{1,3});(\d{1,3})m▀/gy;
const ansiStatus = /^(?:step\s+\d+\/\d+|encode|decode|done(?:\s+\d+\/\d+)?)(?=\s|$)/i;

function readAnsiRow(line: string) {
  if (!line.includes('▀')) return;
  const upper: number[] = [];
  const lower: number[] = [];
  let end = 0;
  const start = line.indexOf('\x1b[38;2;');
  if (start < 0 || line.slice(0, start).replace(ansiControl, '').trim()) return;
  ansiPixel.lastIndex = start;
  for (let pixel = ansiPixel.exec(line); pixel; pixel = ansiPixel.exec(line)) {
    const rgb = pixel.slice(1).map(Number);
    if (rgb.some(channel => channel > 255)) return;
    upper.push(rgb[0]!, rgb[1]!, rgb[2]!);
    lower.push(rgb[3]!, rgb[4]!, rgb[5]!);
    end = ansiPixel.lastIndex;
  }
  if (!end || line.indexOf('▀', end) !== -1) return;
  const status = line.slice(end).replace(ansiControl, '').trim().match(ansiStatus)?.[0];
  return { rgb: Buffer.concat([Buffer.from(upper), Buffer.from(lower)]), status };
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function pngPreview(png: Buffer, width: number, height: number): Preview {
  return { dataUrl: `data:image/png;base64,${png.toString('base64')}`, width, height };
}

export function rgbPreview(rgb: Buffer, width: number, height: number): Preview {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;

  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++) {
    rgb.copy(rows, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
  }
  const png = Buffer.concat([
    pngSignature, pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows, { level: 1 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return pngPreview(png, width, height);
}

interface Transfer {
  format: string;
  width: number;
  height: number;
  payload: string[];
  length: number;
}

function decodePreview({ format, width, height, payload }: Transfer): Preview | undefined {
  const bytes = Buffer.from(payload.join(''), 'base64');
  if (bytes.length > maxImageBytes) return;
  if (format === '24') {
    if (width > 0 && height > 0 && bytes.length === width * height * 3) {
      return rgbPreview(bytes, width, height);
    }
  } else if (bytes.length >= 33 && bytes.subarray(0, 8).equals(pngSignature) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    const pngWidth = bytes.readUInt32BE(16);
    const pngHeight = bytes.readUInt32BE(20);
    if (pngWidth > 0 && pngHeight > 0) return pngPreview(bytes, pngWidth, pngHeight);
  }
}

export function createPreviewStream(onLine: (line: string) => void, onPreview: (preview: Preview) => void) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let line = '';
  let transfer: Transfer | undefined;
  let discarding = false;
  let kittySearchFrom = kittyStart.length;
  let ansiRows: Buffer[] = [];
  let ansiFrameStatus: string | undefined;
  let lastAnsiStatus: string | undefined;
  let lastAnsiFrame: { width: number; rgb: Buffer } | undefined;

  function emitAnsiFrame(expectedRows = ansiRows.length) {
    const rows = ansiRows;
    const status = ansiFrameStatus;
    ansiRows = [];
    ansiFrameStatus = undefined;
    if (!rows.length || rows.length !== expectedRows) return;
    if (status && status !== lastAnsiStatus) {
      lastAnsiStatus = status;
      onLine(status);
    }
    const width = rows[0]!.length / 6;
    const rgb = Buffer.concat(rows);
    const duplicate = lastAnsiFrame?.width === width && lastAnsiFrame.rgb.equals(rgb);
    lastAnsiFrame = { width, rgb };
    // Tela redraws the same pixels as its timer advances and shows a placeholder during prompt encoding.
    if (!duplicate && status !== 'encode') onPreview(rgbPreview(rgb, width, rows.length * 2));
  }

  function emitLine() {
    const row = readAnsiRow(line);
    if (row) {
      if ((ansiRows.length && row.rgb.length !== ansiRows[0]!.length) ||
          (ansiRows.length + 1) * row.rgb.length > maxImageBytes) {
        ansiRows = [];
        ansiFrameStatus = undefined;
      }
      if (row.rgb.length <= maxImageBytes) ansiRows.push(row.rgb);
      ansiFrameStatus = row.status ?? ansiFrameStatus;
    } else {
      const clean = line.replace(ansiControl, '');
      if (clean.trim() && !/^\s*▀+\s*$/.test(clean)) {
        emitAnsiFrame();
        onLine(clean);
      }
    }
    line = '';
  }

  function readPacket(packet: string) {
    const separator = packet.indexOf(';');
    if (separator < 0) return;
    const controls = Object.fromEntries(packet.slice(0, separator).split(',').map(entry => entry.split('=', 2)));
    if (controls.a !== undefined || controls.f !== undefined) {
      transfer = undefined;
      if (controls.a !== 'T' || (controls.t !== undefined && controls.t !== 'd') ||
          (controls.f !== '24' && controls.f !== '100')) return;
      transfer = {
        format: controls.f, width: Number(controls.s), height: Number(controls.v), payload: [], length: 0,
      };
    }
    if (!transfer) return;
    const payload = packet.slice(separator + 1);
    transfer.length += payload.length;
    if (transfer.length > maxPayloadLength || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
      transfer = undefined;
      return;
    }
    transfer.payload.push(payload);
    if (controls.m === '1') return;
    const complete = transfer;
    transfer = undefined;
    const preview = decodePreview(complete);
    if (preview) onPreview(preview);
  }

  function consume(text: string) {
    pending += text;
    while (pending) {
      if (discarding || pending.startsWith(kittyStart)) {
        const end = pending.indexOf(kittyEnd, discarding ? 0 : kittySearchFrom);
        if (end === -1) {
          if (discarding || pending.length > maxPayloadLength + 1024) {
            discarding = true;
            transfer = undefined;
            pending = pending.endsWith('\x1b') ? '\x1b' : '';
          } else {
            kittySearchFrom = Math.max(kittyStart.length, pending.length - 1);
          }
          return;
        }
        if (!discarding) readPacket(pending.slice(kittyStart.length, end));
        discarding = false;
        kittySearchFrom = kittyStart.length;
        pending = pending.slice(end + kittyEnd.length);
        continue;
      }

      const control = pending.search(/[\x1b\r\n]/);
      if (control === -1) {
        line += pending;
        pending = '';
      } else if (control > 0) {
        line += pending.slice(0, control);
        pending = pending.slice(control);
      } else if (pending[0] !== '\x1b') {
        emitLine();
        pending = pending.slice(1);
      } else {
        const csi = /^\x1b\[[0-?]*[ -/]*[@-~]/.exec(pending);
        if (csi) {
          const cursorUp = /^\x1b\[(\d+)A$/.exec(csi[0]);
          if (cursorUp) emitAnsiFrame(Number(cursorUp[1]));
          else line += csi[0];
          pending = pending.slice(csi[0].length);
        } else if (kittyStart.startsWith(pending) || /^\x1b\[[0-?]*[ -/]*$/.test(pending)) return;
        else pending = pending.slice(1);
      }
    }
  }

  return {
    write(chunk: Buffer) { consume(decoder.write(chunk)); },
    end() {
      consume(decoder.end());
      emitLine();
      emitAnsiFrame();
    },
  };
}
