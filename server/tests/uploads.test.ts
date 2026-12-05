import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/index.js';
import { buildUploadFilename } from '../src/storage.js';

const id = '74287667-7098-4391-9fc3-883bc598b93f';
const originalName = '黑白魅影角色设计图.png';

describe('buildUploadFilename', () => {
  it.each([originalName, 'référence 🖼.PNG'])('keeps only the lowercase extension from %s', name => {
    const filename = buildUploadFilename(id, name);
    expect(filename).toMatch(/^[a-zA-Z0-9._-]+$/);
    expect(filename).toBe(`${id}.png`);
  });

  it.each(['参考图', '参考图.图像', 'reference.123456789', 'reference.p-ng'])('uses .bin for %s', name => {
    expect(buildUploadFilename(id, name)).toBe(`${id}.bin`);
  });
});

it('stores a Unicode-named upload under an ASCII name and serves its preview', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tela-uploads-'));
  try {
    const app = await createServer(directory);
    try {
      await app.inject({ method: 'PUT', url: '/api/config', payload: { uploadsDir: join(directory, 'uploads') } });
      const form = new FormData();
      form.append('file', new Blob(['image fixture'], { type: 'image/png' }), originalName);
      const response = await app.inject({ method: 'POST', url: '/api/uploads', payload: form });
      expect(response.statusCode).toBe(201);
      const upload = response.json<{ id: string; filename: string; originalName: string; absPath: string; url: string }>();
      expect(upload.originalName).toBe(originalName);
      expect(upload.filename).toMatch(/^[a-zA-Z0-9._-]+$/);
      expect(upload.filename).toBe(`${upload.id}.png`);
      expect(basename(upload.absPath)).toBe(upload.filename);
      expect(await readFile(upload.absPath, 'utf8')).toBe('image fixture');
      const preview = await app.inject(upload.url);
      expect(preview.statusCode).toBe(200);
      expect(preview.body).toBe('image fixture');
    } finally {
      await app.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
