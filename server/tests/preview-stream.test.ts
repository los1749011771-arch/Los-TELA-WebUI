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

  it('emits both Tela sampling previews on cursor-up and filters dashboard redraws from the log', () => {
    const onLine = vi.fn();
    const onPreview = vi.fn<(preview: Preview) => void>();
    const stream = createPreviewStream(onLine, onPreview);
    const redraw = '\x1b[15A\r';
    const frame = (status: string, upper: string, lower: string) => {
      const pixels = `\x1b[38;2;${upper}m\x1b[48;2;${lower}m▀`.repeat(30);
      return Array.from({ length: 15 }, (_, row) => {
        const side = row === 5 ? `  \x1b[38;2;244;239;231m${status}\x1b[0m   █▓▒░    11.6 s` : '';
        return `${pixels}\x1b[0m${side}\x1b[K\r\n`;
      }).join('');
    };
    const write = (data: string) => {
      const bytes = Buffer.from(data);
      for (let i = 0; i < bytes.length; i += 17) stream.write(bytes.subarray(i, i + 17));
    };

    write('\x1b[K\x1b[?25l' + frame('encode', '21;18;16', '31;27;24') + redraw);
    write(frame('step 1/2', '21;18;16', '31;27;24') + redraw);
    expect(onPreview).not.toHaveBeenCalled();

    const first = frame('step 1/2', '227;205;164', '226;203;163');
    write(first);
    expect(onPreview).not.toHaveBeenCalled();
    write(redraw);
    expect(onPreview).toHaveBeenCalledTimes(1);
    write(frame('step 2/2', '227;205;164', '226;203;163') + redraw);
    expect(onPreview).toHaveBeenCalledTimes(1);
    write(frame('step 2/2', '174;122;86', '175;122;87') + redraw);
    expect(onPreview).toHaveBeenCalledTimes(2);

    const [one, two] = onPreview.mock.calls.map(([preview]) => preview);
    expect(one).toMatchObject({ width: 30, height: 30 });
    expect(two).toMatchObject({ width: 30, height: 30 });
    const png = Buffer.from(one!.dataUrl.slice(pngPrefix.length), 'base64');
    const pixels = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    expect(pixels.subarray(0, 4)).toEqual(Buffer.of(0, 227, 205, 164));
    expect(pixels.subarray(91, 95)).toEqual(Buffer.of(0, 226, 203, 163));
    expect(two!.dataUrl).not.toBe(one!.dataUrl);
    write('saved output.mp4\r\n');
    stream.end();
    expect(onLine.mock.calls).toEqual([['encode'], ['step 1/2'], ['step 2/2'], ['saved output.mp4']]);
  });

  it('flushes the last ANSI frame when normal logging resumes without a cursor-up', () => {
    const onLine = vi.fn();
    const onPreview = vi.fn();
    const stream = createPreviewStream(onLine, onPreview);
    stream.write(Buffer.from('\x1b[38;2;1;2;3m\x1b[48;2;4;5;6m▀\x1b[0m\x1b[K\r\n'));
    stream.write(Buffer.from('\x1b[?25hRender complete\r\n'));
    expect(onPreview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ width: 1, height: 2 }));
    expect(onLine).toHaveBeenCalledExactlyOnceWith('Render complete');
    stream.end();
    expect(onPreview).toHaveBeenCalledTimes(1);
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
