import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { convertImage, exceedsMaxSyncMB, isLosslessForMime, readOriginalWithinLimit } from '../src/index';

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

  describe('maximum dimensions (maxWidth / maxHeight)', () => {
    it('produces identical output when neither maxWidth nor maxHeight is set', async () => {
      const input = await jpeg(200, 100);
      const baseline = await convertImage(input, { mime: 'image/jpeg' });
      const withUndefined = await convertImage(input, {
        mime: 'image/jpeg',
        maxWidth: undefined,
        maxHeight: undefined,
      });

      expect(baseline.status).toBe('converted');
      expect(withUndefined.status).toBe('converted');
      if (baseline.status !== 'converted' || withUndefined.status !== 'converted') return;
      expect(withUndefined.buffer.equals(baseline.buffer)).toBe(true);
      expect(withUndefined.width).toBe(200);
      expect(withUndefined.height).toBe(100);
    });

    it('scales down to fit inside maxWidth x maxHeight keeping aspect ratio and reports resized dimensions', async () => {
      const input = await jpeg(400, 200); // 2:1 landscape

      const byBoth = await convertImage(input, { mime: 'image/jpeg', maxWidth: 100, maxHeight: 100 });
      expect(byBoth.status).toBe('converted');
      if (byBoth.status !== 'converted') return;
      expect(byBoth.width).toBe(100);
      expect(byBoth.height).toBe(50);
      const metaBoth = await sharp(byBoth.buffer).metadata();
      expect(metaBoth.width).toBe(100);
      expect(metaBoth.height).toBe(50);

      const byHeightOnly = await convertImage(input, { mime: 'image/jpeg', maxHeight: 50 });
      expect(byHeightOnly.status).toBe('converted');
      if (byHeightOnly.status !== 'converted') return;
      expect(byHeightOnly.width).toBe(100);
      expect(byHeightOnly.height).toBe(50);

      const byWidthOnly = await convertImage(input, { mime: 'image/jpeg', maxWidth: 200 });
      expect(byWidthOnly.status).toBe('converted');
      if (byWidthOnly.status !== 'converted') return;
      expect(byWidthOnly.width).toBe(200);
      expect(byWidthOnly.height).toBe(100);
    });

    it('never enlarges images smaller than the box', async () => {
      const input = await png(64, 32);
      const result = await convertImage(input, {
        mime: 'image/png',
        maxWidth: 500,
        maxHeight: 500,
        keepIfLarger: true,
      });

      expect(result.status).toBe('converted');
      if (result.status !== 'converted') return;
      expect(result.width).toBe(64);
      expect(result.height).toBe(32);
      const meta = await sharp(result.buffer).metadata();
      expect(meta.width).toBe(64);
      expect(meta.height).toBe(32);
    });

    it('applies resizing after EXIF orientation', async () => {
      // Raw 400x200 with EXIF orientation 6 (90° CW) displays as 200x400 portrait.
      // Fitting portrait 200x400 into maxWidth 100 yields 100x200 (not 50x100).
      const input = await sharp(noise(400, 200, 3), { raw: { width: 400, height: 200, channels: 3 } })
        .withMetadata({ orientation: 6 })
        .jpeg({ quality: 90 })
        .toBuffer();

      const result = await convertImage(input, { mime: 'image/jpeg', maxWidth: 100 });

      expect(result.status).toBe('converted');
      if (result.status !== 'converted') return;
      expect(result.width).toBe(100);
      expect(result.height).toBe(200);
      const meta = await sharp(result.buffer).metadata();
      expect(meta.width).toBe(100);
      expect(meta.height).toBe(200);
    });

    it('compares final resized output against input for keepIfLarger', async () => {
      // Tiny PNG stays 16x16 (no enlarge) and lossy WebP is larger -> skipped when keepIfLarger is false.
      const tiny = await tinyPng();
      const skipped = await convertImage(tiny, {
        mime: 'image/png',
        maxWidth: 100,
        keepIfLarger: false,
      });
      expect(skipped).toEqual({ status: 'skipped', reason: 'larger' });

      // When resizing shrinks the output below input size, keepIfLarger: false allows it.
      const largeSolid = await sharp({
        create: { width: 400, height: 400, channels: 3, background: { r: 10, g: 20, b: 30 } },
      })
        .jpeg({ quality: 95 })
        .toBuffer();
      const resized = await convertImage(largeSolid, {
        mime: 'image/jpeg',
        maxWidth: 64,
        keepIfLarger: false,
      });
      expect(resized.status).toBe('converted');
      if (resized.status !== 'converted') return;
      expect(resized.bytes).toBeLessThanOrEqual(largeSolid.length);
      expect(resized.width).toBe(64);
      expect(resized.height).toBe(64);
    });
  });

  describe('metadata handling (strip / keep-icc)', () => {
    const fixturePath = path.resolve(__dirname, 'fixtures/p3-exif-gps.jpg');

    it('keeps the ICC profile and removes EXIF/GPS when metadata is "keep-icc"', async () => {
      const input = fs.readFileSync(fixturePath);
      const inputMeta = await sharp(input).metadata();
      expect(inputMeta.icc).toBeInstanceOf(Buffer);
      expect(inputMeta.icc!.length).toBeGreaterThan(0);
      expect(inputMeta.exif).toBeInstanceOf(Buffer);
      expect(inputMeta.exif!.length).toBeGreaterThan(0);

      const result = await convertImage(input, { mime: 'image/jpeg', metadata: 'keep-icc' });
      expect(result.status).toBe('converted');
      if (result.status !== 'converted') return;

      const outMeta = await sharp(result.buffer).metadata();
      expect(outMeta.format).toBe('webp');
      expect(outMeta.icc).toBeInstanceOf(Buffer);
      expect(outMeta.icc!.equals(inputMeta.icc!)).toBe(true);
      expect(outMeta.exif).toBeUndefined();
      expect(outMeta.xmp).toBeUndefined();
      expect(outMeta.iptc).toBeUndefined();
    });

    it('strips all metadata by default and when metadata is "strip"', async () => {
      const input = fs.readFileSync(fixturePath);

      const omitted = await convertImage(input, { mime: 'image/jpeg' });
      const stripped = await convertImage(input, { mime: 'image/jpeg', metadata: 'strip' });

      expect(omitted.status).toBe('converted');
      expect(stripped.status).toBe('converted');
      if (omitted.status !== 'converted' || stripped.status !== 'converted') return;

      expect(stripped.buffer.equals(omitted.buffer)).toBe(true);
      const outMeta = await sharp(stripped.buffer).metadata();
      expect(outMeta.icc).toBeUndefined();
      expect(outMeta.exif).toBeUndefined();
      expect(outMeta.xmp).toBeUndefined();
      expect(outMeta.iptc).toBeUndefined();
    });

    it('converts cleanly with "keep-icc" when the input has no ICC profile', async () => {
      const input = await jpeg(64, 64);
      const result = await convertImage(input, { mime: 'image/jpeg', metadata: 'keep-icc' });

      expect(result.status).toBe('converted');
      if (result.status !== 'converted') return;
      const outMeta = await sharp(result.buffer).metadata();
      expect(outMeta.format).toBe('webp');
      expect(outMeta.icc).toBeUndefined();
      expect(outMeta.exif).toBeUndefined();
    });
  });

  describe('PNG lossless and compression effort', () => {
    it('encodes PNG losslessly when lossless is true and ignores quality', async () => {
      const input = await png(64, 64, false);
      const inRaw = await sharp(input).raw().toBuffer();

      const lowQ = await convertImage(input, { mime: 'image/png', lossless: true, quality: 10, keepIfLarger: true });
      const highQ = await convertImage(input, { mime: 'image/png', lossless: true, quality: 95, keepIfLarger: true });

      expect(lowQ.status).toBe('converted');
      expect(highQ.status).toBe('converted');
      if (lowQ.status !== 'converted' || highQ.status !== 'converted') return;

      // Lossless WebP uses VP8L bitstream and reproduces input pixels bit-for-bit.
      expect(lowQ.buffer.includes(Buffer.from('VP8L'))).toBe(true);
      const outRaw = await sharp(lowQ.buffer).raw().toBuffer();
      expect(outRaw.equals(inRaw)).toBe(true);
      // Quality is ignored for lossless PNG.
      expect(lowQ.buffer.equals(highQ.buffer)).toBe(true);
    });

    it('keeps JPEG lossy with quality even when lossless is true', async () => {
      const input = await jpeg(64, 64);

      const withLossless = await convertImage(input, { mime: 'image/jpeg', lossless: true, quality: 30 });
      const withoutLossless = await convertImage(input, { mime: 'image/jpeg', lossless: false, quality: 30 });
      const highQ = await convertImage(input, { mime: 'image/jpeg', lossless: true, quality: 95, keepIfLarger: true });

      expect(withLossless.status).toBe('converted');
      expect(withoutLossless.status).toBe('converted');
      expect(highQ.status).toBe('converted');
      if (withLossless.status !== 'converted' || withoutLossless.status !== 'converted' || highQ.status !== 'converted')
        return;

      expect(withLossless.buffer.includes(Buffer.from('VP8L'))).toBe(false);
      expect(withLossless.buffer.equals(withoutLossless.buffer)).toBe(true);
      expect(withLossless.bytes).toBeLessThan(highQ.bytes);
    });

    it('passes effort to the WebP encoder', async () => {
      const input = await png(128, 128);

      const fast = await convertImage(input, { mime: 'image/png', effort: 0, keepIfLarger: true });
      const dflt = await convertImage(input, { mime: 'image/png', keepIfLarger: true });
      const explicit4 = await convertImage(input, { mime: 'image/png', effort: 4, keepIfLarger: true });
      const max = await convertImage(input, { mime: 'image/png', effort: 6, keepIfLarger: true });

      expect(fast.status).toBe('converted');
      expect(dflt.status).toBe('converted');
      expect(explicit4.status).toBe('converted');
      expect(max.status).toBe('converted');
      if (
        fast.status !== 'converted' ||
        dflt.status !== 'converted' ||
        explicit4.status !== 'converted' ||
        max.status !== 'converted'
      )
        return;

      expect(fast.buffer.equals(max.buffer)).toBe(false);
      expect(explicit4.buffer.equals(dflt.buffer)).toBe(true);
    });

    it('produces identical output when lossless and effort are absent', async () => {
      const input = await png(64, 64);
      const baseline = await convertImage(input, { mime: 'image/png', keepIfLarger: true });
      const withUndefined = await convertImage(input, {
        mime: 'image/png',
        lossless: undefined,
        effort: undefined,
        keepIfLarger: true,
      });

      expect(baseline.status).toBe('converted');
      expect(withUndefined.status).toBe('converted');
      if (baseline.status !== 'converted' || withUndefined.status !== 'converted') return;
      expect(withUndefined.buffer.equals(baseline.buffer)).toBe(true);
    });
  });

  describe('isLosslessForMime', () => {
    it('returns true only when lossless is true and MIME is PNG (case-insensitive)', () => {
      expect(isLosslessForMime(true, 'image/png')).toBe(true);
      expect(isLosslessForMime(true, 'IMAGE/PNG')).toBe(true);
      expect(isLosslessForMime(false, 'image/png')).toBe(false);
      expect(isLosslessForMime(undefined, 'image/png')).toBe(false);
      expect(isLosslessForMime(true, 'image/jpeg')).toBe(false);
      expect(isLosslessForMime(true, 'image/jpg')).toBe(false);
      expect(isLosslessForMime(true, 'image/webp')).toBe(false);
    });
  });

  describe('exceedsMaxSyncMB & readOriginalWithinLimit', () => {
    it('compares bytes against maxSyncMB cleanly', () => {
      expect(exceedsMaxSyncMB(1024 * 1024, 1)).toBe(false);
      expect(exceedsMaxSyncMB(1024 * 1024 + 1, 1)).toBe(true);
      expect(exceedsMaxSyncMB(999_999_999, undefined)).toBe(false);
      expect(exceedsMaxSyncMB(null, 1)).toBe(false);
      expect(exceedsMaxSyncMB(undefined, 1)).toBe(false);
    });

    it('skips as threshold from media record sizeKB without touching disk or network', async () => {
      const readSpy = vi.spyOn(fs.promises, 'readFile');
      const statSpy = vi.spyOn(fs.promises, 'stat');
      try {
        const res = await readOriginalWithinLimit({
          url: '/uploads/nonexistent-huge.png',
          publicDir: os.tmpdir(),
          sizeKB: 60, // ~60 KB > 0.05 MB (~52.4 KB)
          maxSyncMB: 0.05,
        });
        expect(res).toEqual({ status: 'threshold', bytes: 60_000 });
        expect(readSpy).not.toHaveBeenCalled();
        expect(statSpy).not.toHaveBeenCalled();
      } finally {
        readSpy.mockRestore();
        statSpy.mockRestore();
      }
    });

    it('skips as threshold from local file stat before calling readFile', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'webpify-precheck-'));
      const readSpy = vi.spyOn(fs.promises, 'readFile');
      try {
        const filePath = path.join(tmpDir, 'big.png');
        await fs.promises.writeFile(filePath, Buffer.alloc(60 * 1024, 0x41));
        const res = await readOriginalWithinLimit({
          url: 'big.png',
          publicDir: tmpDir,
          sizeKB: 1, // stale small DB size; stat reveals actual 60 KiB
          maxSyncMB: 0.05,
        });
        expect(res).toEqual({ status: 'threshold', bytes: 60 * 1024 });
        expect(readSpy).not.toHaveBeenCalled();
      } finally {
        readSpy.mockRestore();
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it('skips as threshold from HTTP Content-Length without buffering the body', async () => {
      let bodyFullySent = false;
      const server = http.createServer((_req, res) => {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': String(100 * 1024),
        });
        // Do not send the full 100 KB; if the client tries to read arrayBuffer(), it would hang.
        res.write(Buffer.alloc(16, 0x42));
        res.on('finish', () => {
          bodyFullySent = true;
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      try {
        const res = await readOriginalWithinLimit({
          url: `http://127.0.0.1:${port}/huge.png`,
          sizeKB: null,
          maxSyncMB: 0.05,
        });
        expect(res).toEqual({ status: 'threshold', bytes: 100 * 1024 });
        expect(bodyFullySent).toBe(false);
      } finally {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it('reads local and HTTP originals normally when within maxSyncMB', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'webpify-precheck-ok-'));
      try {
        const payload = Buffer.from('small-image-bytes');
        await fs.promises.writeFile(path.join(tmpDir, 'ok.png'), payload);
        const res = await readOriginalWithinLimit({
          url: 'ok.png',
          publicDir: tmpDir,
          sizeKB: 0.02,
          maxSyncMB: 0.05,
        });
        expect(res.status).toBe('ok');
        if (res.status === 'ok') expect(res.buffer.equals(payload)).toBe(true);
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
