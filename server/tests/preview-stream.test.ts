import { crc32, inflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { createPreviewStream } from '../src/preview-stream.js';
import type { SseEvent } from '../src/types.js';

type Preview = Extract<SseEvent, { type: 'preview' }>['data'];
const pngPrefix = 'data:image/png;base64,';
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const packet = (controls: string, payload: string) => `\x1b_G${controls};${payload}\x1b\\`;

describe('createPreviewStream', () => {
  it('converts a chunked RGB24 preview into a PNG and emits only clean stderr lines', () => {
    const onLine = vi.fn();
    const onPreview = vi.fn<(preview: Preview) => void>();
    const stream = createPreviewStream(onLine, onPreview);
    const rgb = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
    const payload = rgb.toString('base64');
    const first = Buffer.from('\x1b[?25l\x1b[33mEncoding 雪\x1b[0m\r\n' +
      packet('a=T,f=24,s=2,v=2,q=2,m=1', payload.slice(0, 5)));
    const last = Buffer.from('Sampling ' + packet('m=0', payload.slice(5)) + 'step=2/8\rDone');

    for (const byte of first) stream.write(Buffer.of(byte));
    expect(onPreview).not.toHaveBeenCalled();
    for (const byte of last) stream.write(Buffer.of(byte));
    stream.end();

    expect(onLine.mock.calls).toEqual([['Encoding 雪'], ['Sampling step=2/8'], ['Done']]);
    expect(onPreview).toHaveBeenCalledOnce();
    const [preview] = onPreview.mock.calls[0]!;
    expect(preview).toMatchObject({ width: 2, height: 2 });
    expect(preview.dataUrl).toMatch(/^data:image\/png;base64,/);
    const png = Buffer.from(preview.dataUrl.slice(pngPrefix.length), 'base64');
    expect(png.subarray(0, 8)).toEqual(signature);
    const chunks = new Map<string, Buffer>();
    for (let offset = 8; offset < png.length;) {
      const length = png.readUInt32BE(offset);
      const end = offset + 8 + length;
      chunks.set(png.toString('ascii', offset + 4, offset + 8), png.subarray(offset + 8, end));
      expect(png.readUInt32BE(end)).toBe(crc32(png.subarray(offset + 4, end)));
      offset = end + 4;
    }
    expect([...chunks.keys()]).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(chunks.get('IHDR')).toEqual(Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]));
    expect(inflateSync(chunks.get('IDAT')!)).toEqual(Buffer.concat([
      Buffer.of(0), rgb.subarray(0, 6), Buffer.of(0), rgb.subarray(6),
    ]));
  });

  it('passes through PNG bytes and gets the dimensions from IHDR', () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT1sAAAAASUVORK5CYII=';
    const onPreview = vi.fn();
    const onLine = vi.fn();
    const stream = createPreviewStream(onLine, onPreview);
    stream.write(Buffer.from(packet('a=T,f=100', png) + '\n'));
    stream.end();
    expect(onLine).not.toHaveBeenCalled();
    expect(onPreview).toHaveBeenCalledExactlyOnceWith({ dataUrl: pngPrefix + png, width: 1, height: 1 });
  });

  it('drops invalid and truncated previews without exposing their payloads in logs', () => {
    const onPreview = vi.fn();
    const onLine = vi.fn();
    const stream = createPreviewStream(onLine, onPreview);
    stream.write(Buffer.from(packet('a=T,f=24,s=2,v=2,m=0', 'AQID') +
      packet('a=d,d=A', '') + 'Decoding\nLast message\x1b_Gm=1;AQ'));
    stream.end();
    expect(onPreview).not.toHaveBeenCalled();
    expect(onLine.mock.calls).toEqual([['Decoding'], ['Last message']]);
  });
});
