import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Resolve sharp the way the plugin does: from the Strapi install.
const sharp = createRequire(import.meta.url)('sharp') as typeof import('sharp');

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } });

/** Compressible PNG (WebP will be smaller). Default size triggers Strapi's thumbnail/small/medium/large. */
export const makePng = (width = 1200, height = 900) => solid(width, height).png().toBuffer();
export const makeJpeg = (width = 1200, height = 900) => solid(width, height).jpeg().toBuffer();
export const makeWebp = (width = 400, height = 300) => solid(width, height).webp().toBuffer();

/** 1px checkerboard PNG: compresses to ~140 bytes as PNG but ~1 kB as WebP. */
export const makeTinyPng = () => {
  const n = 64;
  const raw = Buffer.alloc(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) raw[y * n + x] = (x + y) % 2 ? 255 : 0;
  return sharp(raw, { raw: { width: n, height: n, channels: 1 } })
    .png({ compressionLevel: 9, palette: true })
    .toBuffer();
};

/** Random-noise PNG; useful as a heavy input. */
export const makeNoisePng = (width = 600, height = 600) =>
  sharp(crypto.randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();

export const makeGif = () =>
  solid(40, 40).gif().toBuffer();

export const makeSvg = () =>
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>',
  );

/** Decoded format name of a buffer, independent of any extension or mime claim. */
export async function sniffFormat(buffer: Buffer): Promise<string | undefined> {
  return (await sharp(buffer).metadata()).format;
}

export function readIccExifFixture(): Buffer {
  return fs.readFileSync(path.resolve(__dirname, '../../../core/tests/fixtures/p3-exif-gps.jpg'));
}

export async function imageInfo(buffer: Buffer) {
  return sharp(buffer).metadata();
}
