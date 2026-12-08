import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { convertImage } from '../src/index';

// Deterministic noisy raster so encoders cannot shrink it to nothing.
function noise(width: number, height: number, channels: 3 | 4): Buffer {
  const data = Buffer.alloc(width * height * channels);
  let seed = 12345;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = seed >> 16;
  }
  return data;
}

async function jpeg(width = 64, height = 64): Promise<Buffer> {
  return sharp(noise(width, height, 3), { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function png(width = 64, height = 64, alpha = false): Promise<Buffer> {
  const channels = alpha ? 4 : 3;
  return sharp(noise(width, height, channels), { raw: { width, height, channels } })
    .png()
    .toBuffer();
}

// Tiny 2-colour palette PNG: PNG compresses it better than lossy WebP does.
async function tinyPng(): Promise<Buffer> {
  const w = 16;
  const raw = Buffer.alloc(w * w * 3);
  for (let i = 0; i < w * w; i++) {
    const v = ((i % w) + Math.floor(i / w)) % 2 ? 255 : 0;
    raw[i * 3] = raw[i * 3 + 1] = raw[i * 3 + 2] = v;
  }
  return sharp(raw, { raw: { width: w, height: w, channels: 3 } })
    .png({ palette: true, compressionLevel: 9 })
    .toBuffer();
}

describe('convertImage (seam 3: converter decisions)', () => {
  it('converts a jpg to WebP', async () => {
    const input = await jpeg();
    const result = await convertImage(input, { mime: 'image/jpeg' });

    expect(result.status).toBe('converted');
    if (result.status !== 'converted') return;
    const meta = await sharp(result.buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(result.mime).toBe('image/webp');
    expect(result).toMatchObject({ width: 64, height: 64, originalBytes: input.length });
    expect(result.bytes).toBe(result.buffer.length);
  });

  it('converts a png to WebP and keeps the alpha channel', async () => {
    const width = 32;
    const height = 32;
    // Left half fully transparent, right half opaque.
    const raw = Buffer.alloc(width * height * 4, 255);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width / 2; x++) raw[(y * width + x) * 4 + 3] = 0;
    }
    const input = await sharp(raw, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer();

    const result = await convertImage(input, { mime: 'image/png', keepIfLarger: true });

    expect(result.status).toBe('converted');
    if (result.status !== 'converted') return;
    const out = await sharp(result.buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect((await sharp(result.buffer).metadata()).hasAlpha).toBe(true);
    expect(out.data[3]).toBe(0); // pixel (0,0) transparent
    expect(out.data[(width - 1) * 4 + 3]).toBe(255); // pixel (31,0) opaque
  });

  it('skips with reason "larger" when WebP is bigger than the input and keepIfLarger is false', async () => {
    const input = await tinyPng();

    const result = await convertImage(input, { mime: 'image/png', keepIfLarger: false });

    expect(result).toEqual({ status: 'skipped', reason: 'larger' });
  });

  it('keeps a larger WebP when keepIfLarger is true', async () => {
    const input = await tinyPng();

    const result = await convertImage(input, { mime: 'image/png', keepIfLarger: true });

    expect(result.status).toBe('converted');
    if (result.status === 'converted') expect(result.bytes).toBeGreaterThan(input.length);
  });

  it('skips with reason "threshold" when the input exceeds maxSyncMB, without decoding', async () => {
    const input = await jpeg(256, 256);
    const maxSyncMB = (input.length - 1) / (1024 * 1024);

    const result = await convertImage(input, { mime: 'image/jpeg', maxSyncMB });

    expect(result).toEqual({ status: 'skipped', reason: 'threshold' });
  });

  it('skips with reason "threshold" when the input exceeds maxSyncMegapixels', async () => {
    const input = await jpeg(200, 100); // 0.02 MP

    const result = await convertImage(input, { mime: 'image/jpeg', maxSyncMegapixels: 0.01 });

    expect(result).toEqual({ status: 'skipped', reason: 'threshold' });
  });

  it('converts an input exactly at the limits', async () => {
    const input = await jpeg(100, 100); // 0.01 MP
    const result = await convertImage(input, {
      mime: 'image/jpeg',
      maxSyncMB: input.length / (1024 * 1024),
      maxSyncMegapixels: 0.01,
    });

    expect(result.status).toBe('converted');
  });

  it.each(['image/gif', 'image/svg+xml', 'image/webp', 'application/pdf'])(
    'skips %s with reason "unsupported"',
    async (mime) => {
      const result = await convertImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), {
        mime,
      });

      expect(result).toEqual({ status: 'skipped', reason: 'unsupported' });
    },
  );

  it('accepts image/jpg as a jpeg alias', async () => {
    const result = await convertImage(await jpeg(), { mime: 'image/jpg' });
    expect(result.status).toBe('converted');
  });

  it('applies defaults quality 80 for lossy output', async () => {
    const input = await jpeg(128, 128);
    const dflt = await convertImage(input, { mime: 'image/jpeg' });
    const q100 = await convertImage(input, { mime: 'image/jpeg', quality: 100, keepIfLarger: true });
    const q10 = await convertImage(input, { mime: 'image/jpeg', quality: 10 });

    if (dflt.status !== 'converted' || q100.status !== 'converted' || q10.status !== 'converted')
      throw new Error('expected conversions');
    expect(q10.bytes).toBeLessThan(dflt.bytes);
    expect(dflt.bytes).toBeLessThan(q100.bytes);
  });

  it('configures sharp for low memory: concurrency 1, no cache', async () => {
    await convertImage(await jpeg(), { mime: 'image/jpeg' });
    expect(sharp.concurrency()).toBe(1);
    expect(sharp.cache()).toMatchObject({ memory: { max: 0 }, files: { max: 0 }, items: { max: 0 } });
  });

  it('rejects images beyond the pixel guard instead of decoding them', async () => {
    const input = await jpeg(200, 100);
    // limitInputPixels guards decompression bombs even when maxSyncMegapixels is not configured
    await expect(
      convertImage(input, { mime: 'image/jpeg', limitInputPixels: 1000 }),
    ).rejects.toThrow();
  });
});
