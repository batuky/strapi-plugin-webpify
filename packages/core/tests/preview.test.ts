import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { parsePreviewOptions, renderPreview } from '../src/index';

function photoLike(width: number, height: number): Buffer {
  const data = Buffer.alloc(width * height * 3);
  let seed = 12345;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const base = 128 + 100 * Math.sin((x + c * 40) / 37) * Math.cos(y / 53);
        data[i + c] = Math.max(0, Math.min(255, base + (((seed >> 16) % 16) - 8)));
      }
    }
  }
  return data;
}

async function makePng(width = 64, height = 64): Promise<Buffer> {
  return sharp(photoLike(width, height), { raw: { width, height, channels: 3 } }).png().toBuffer();
}

describe('renderPreview', () => {
  it('converts a PNG and returns a WebP data URL with stats', async () => {
    const input = await makePng(80, 60);
    const result = await renderPreview(input, { mime: 'image/png', quality: 75 });

    expect(result.status).toBe('converted');
    if (result.status !== 'converted') return;
    expect(result.mime).toBe('image/webp');
    expect(result.originalBytes).toBe(input.length);
    expect(result.outputBytes).toBeGreaterThan(0);
    expect(result.outputBytes).toBeLessThan(input.length);
    expect(result.width).toBe(80);
    expect(result.height).toBe(60);
    expect(result.mode).toBe('lossy');
    expect(result.quality).toBe(75);
    expect(result.skipReason).toBeNull();
    expect(result.image.startsWith('data:image/webp;base64,')).toBe(true);

    const decoded = Buffer.from(result.image.slice('data:image/webp;base64,'.length), 'base64');
    expect(decoded.length).toBe(result.outputBytes);
    const meta = await sharp(decoded).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(80);
    expect(meta.height).toBe(60);
  });

  it('reports threshold without decoding when input exceeds maxSyncMB', async () => {
    // Not a valid image: if sharp attempted to decode it, this would throw.
    const oversizedGarbage = Buffer.alloc(2048, 0x41);
    const result = await renderPreview(oversizedGarbage, {
      mime: 'image/png',
      maxSyncMB: 1024 / (1024 * 1024),
    });

    expect(result).toEqual({
      status: 'skipped',
      image: null,
      mime: null,
      originalBytes: 2048,
      outputBytes: null,
      width: null,
      height: null,
      mode: 'lossy',
      quality: 80,
      skipReason: 'threshold',
    });
  });

  it('reports threshold when input exceeds maxSyncMegapixels', async () => {
    const input = await makePng(200, 100); // 0.02 MP
    const result = await renderPreview(input, {
      mime: 'image/png',
      maxSyncMegapixels: 0.01,
    });

    expect(result.status).toBe('skipped');
    expect(result.skipReason).toBe('threshold');
    expect(result.image).toBeNull();
    expect(result.originalBytes).toBe(input.length);
  });

  it('reports unsupported for non-PNG/JPEG inputs', async () => {
    const input = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const result = await renderPreview(input, { mime: 'image/svg+xml' });

    expect(result.status).toBe('skipped');
    expect(result.skipReason).toBe('unsupported');
    expect(result.image).toBeNull();
    expect(result.originalBytes).toBe(input.length);
  });

  it('reports larger when WebP output exceeds input and keepIfLarger is false', async () => {
    const w = 16;
    const raw = Buffer.alloc(w * w * 3);
    for (let i = 0; i < w * w; i++) {
      const v = ((i % w) + Math.floor(i / w)) % 2 ? 255 : 0;
      raw[i * 3] = raw[i * 3 + 1] = raw[i * 3 + 2] = v;
    }
    const tinyPng = await sharp(raw, { raw: { width: w, height: w, channels: 3 } })
      .png({ palette: true, compressionLevel: 9 })
      .toBuffer();

    const result = await renderPreview(tinyPng, { mime: 'image/png', keepIfLarger: false });

    expect(result.status).toBe('skipped');
    expect(result.skipReason).toBe('larger');
    expect(result.image).toBeNull();
    expect(result.originalBytes).toBe(tinyPng.length);
  });
});

describe('parsePreviewOptions', () => {
  it('parses JSON and multipart string values for quality, keepIfLarger, and fileId', () => {
    expect(parsePreviewOptions({ quality: 65, keepIfLarger: true, fileId: 42 })).toEqual({
      ok: true,
      options: { quality: 65, keepIfLarger: true, fileId: 42 },
    });
    expect(parsePreviewOptions({ quality: '65', keepIfLarger: 'false', fileId: '42' })).toEqual({
      ok: true,
      options: { quality: 65, keepIfLarger: false, fileId: 42 },
    });
    expect(parsePreviewOptions({})).toEqual({
      ok: true,
      options: {},
    });
  });

  it('rejects out-of-range or malformed option values', () => {
    for (const bad of [
      { quality: 0 },
      { quality: 101 },
      { quality: 'high' },
      { quality: 50.5 },
      { keepIfLarger: 'yes' },
      { fileId: 0 },
      { fileId: -3 },
      { fileId: 'abc' },
    ]) {
      const res = parsePreviewOptions(bad);
      expect(res.ok, JSON.stringify(bad)).toBe(false);
    }
  });
});
