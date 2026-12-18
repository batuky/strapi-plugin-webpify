import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

/** Deterministic noisy raster so encoders cannot shrink it to nothing. */
function noise(width: number, height: number, channels: 3 | 4): Buffer {
  const data = Buffer.alloc(width * height * channels);
  let seed = 12345;
  for (let i = 0; i < data.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    data[i] = seed >> 16;
  }
  return data;
}

/** Photo-like raster: smooth gradient plus light noise (lossy WebP is clearly smaller than PNG). */
function photoLike(width: number, height: number): Buffer {
  const n = noise(width, height, 3);
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) {
        const base = 128 + 100 * Math.sin((x + c * 40) / 37) * Math.cos(y / 53);
        data[i + c] = Math.max(0, Math.min(255, base + ((n[i + c]! % 16) - 8)));
      }
    }
  }
  return data;
}

export async function makePng(width = 64, height = 64): Promise<Buffer> {
  return sharp(photoLike(width, height), { raw: { width, height, channels: 3 } }).png().toBuffer();
}

export async function makeJpeg(width = 64, height = 64): Promise<Buffer> {
  return sharp(photoLike(width, height), { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
}

/** Tiny 2-colour palette PNG: PNG compresses it better than lossy WebP does ("larger" skip). */
export async function makeTinyPng(): Promise<Buffer> {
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

export async function makeGif(width = 16, height = 16): Promise<Buffer> {
  return sharp(noise(width, height, 3), { raw: { width, height, channels: 3 } })
    .gif()
    .toBuffer();
}

export function makeSvg(): Buffer {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>',
  );
}

export function readIccExifFixture(): Buffer {
  return fs.readFileSync(path.resolve(__dirname, '../../../core/tests/fixtures/p3-exif-gps.jpg'));
}

export async function imageInfo(buf: Buffer): Promise<{
  format?: string;
  width?: number;
  height?: number;
  icc?: Buffer;
  exif?: Buffer;
}> {
  const m = await sharp(buf).metadata();
  return { format: m.format, width: m.width, height: m.height, icc: m.icc, exif: m.exif };
}
