import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

export type SkipReason = 'larger' | 'threshold' | 'unsupported';
export type MetadataMode = 'strip' | 'keep-icc';

export interface ConvertOptions {
  /** Declared MIME type of the input. Only JPEG and PNG are converted. */
  mime: string;
  /** WebP quality (1-100). Default 80. Ignored for PNG when lossless is true. */
  quality?: number;
  /** Encode PNG inputs losslessly (ignores quality). JPEG inputs ignore this. Default false. */
  lossless?: boolean;
  /** WebP encoder compression effort (0-6). Sharp's default is 4. */
  effort?: number;
  /** Keep the WebP even when it is bigger than the input. Default false. */
  keepIfLarger?: boolean;
  /** Metadata handling: 'strip' (default) drops all metadata; 'keep-icc' keeps only the ICC profile. */
  metadata?: MetadataMode;
  /** Maximum output width in pixels (aspect ratio preserved, never enlarged). */
  maxWidth?: number;
  /** Maximum output height in pixels (aspect ratio preserved, never enlarged). */
  maxHeight?: number;
  /** Skip inputs bigger than this many MB (checked before decoding). No limit when unset. */
  maxSyncMB?: number;
  /** Skip inputs with more than this many megapixels (header only). No limit when unset. */
  maxSyncMegapixels?: number;
  /** sharp decompression-bomb guard, in pixels. Default 268402689 (sharp's own default). */
  limitInputPixels?: number;
}

export interface ConvertedResult {
  status: 'converted';
  buffer: Buffer;
  mime: 'image/webp';
  width: number;
  height: number;
  bytes: number;
  originalBytes: number;
}

export interface SkippedResult {
  status: 'skipped';
  reason: SkipReason;
}

export type ConvertResult = ConvertedResult | SkippedResult;

export const DEFAULT_QUALITY = 80;
const DEFAULT_LIMIT_INPUT_PIXELS = 268402689;
const SUPPORTED_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png']);

/** Lossless encoding applies only to PNG Originals; other MIME types ignore it. */
export function isLosslessForMime(lossless: boolean | undefined, mime: string): boolean {
  return lossless === true && mime.toLowerCase() === 'image/png';
}

/** Returns true when a known byte size exceeds the configured `maxSyncMB` threshold. */
export function exceedsMaxSyncMB(bytes: number | null | undefined, maxSyncMB?: number): boolean {
  if (maxSyncMB === undefined || bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return false;
  }
  return bytes > maxSyncMB * 1024 * 1024;
}

export interface OriginalSource {
  /** Remote HTTP(S) URL or path relative to `publicDir`. */
  url: string;
  /** Media record size in KB (from Strapi's upload file record), if known. */
  sizeKB?: number | null;
  /** Local public directory used when `url` is not HTTP(S). */
  publicDir?: string;
  /** Optional size limit in MB. When exceeded before loading, skips without reading into memory. */
  maxSyncMB?: number;
}

export type ReadOriginalResult =
  | { status: 'ok'; buffer: Buffer }
  | { status: 'threshold'; bytes: number };

/**
 * Loads an Original into a Buffer unless a known pre-read size (media record `size` in KB,
 * local `stat`, or HTTP `Content-Length`) already exceeds `maxSyncMB`.
 */
export async function readOriginalWithinLimit(source: OriginalSource): Promise<ReadOriginalResult> {
  if (source.sizeKB !== undefined && source.sizeKB !== null && Number.isFinite(source.sizeKB) && source.sizeKB >= 0) {
    const recordBytes = Math.round(source.sizeKB * 1000);
    if (exceedsMaxSyncMB(recordBytes, source.maxSyncMB)) {
      return { status: 'threshold', bytes: recordBytes };
    }
  }

  if (/^https?:\/\//i.test(source.url)) {
    const res = await fetch(source.url);
    if (!res.ok) throw new Error(`Could not download ${source.url}: HTTP ${res.status}`);
    const rawLen = res.headers.get('content-length');
    if (rawLen !== null && /^\d+$/.test(rawLen.trim())) {
      const contentLength = Number(rawLen.trim());
      if (exceedsMaxSyncMB(contentLength, source.maxSyncMB)) {
        await res.body?.cancel().catch(() => {});
        return { status: 'threshold', bytes: contentLength };
      }
    }
    return { status: 'ok', buffer: Buffer.from(await res.arrayBuffer()) };
  }

  const fullPath = source.publicDir ? path.join(source.publicDir, source.url) : source.url;
  if (source.maxSyncMB !== undefined) {
    const st = await fs.promises.stat(fullPath);
    if (exceedsMaxSyncMB(st.size, source.maxSyncMB)) {
      return { status: 'threshold', bytes: st.size };
    }
  }
  return { status: 'ok', buffer: await fs.promises.readFile(fullPath) };
}

let sharpConfigured = false;
export function configureSharp(): void {
  if (sharpConfigured) return;
  sharp.concurrency(1);
  sharp.cache(false);
  sharpConfigured = true;
}

/**
 * Strapi-independent converter: image buffer + options -> WebP buffer, or a
 * "skipped" decision with the reason. Never mutates its input.
 */
export async function convertImage(
  input: Buffer,
  options: ConvertOptions,
): Promise<ConvertResult> {
  if (!SUPPORTED_MIMES.has(options.mime.toLowerCase())) {
    return { status: 'skipped', reason: 'unsupported' };
  }

  if (exceedsMaxSyncMB(input.length, options.maxSyncMB)) {
    return { status: 'skipped', reason: 'threshold' };
  }

  configureSharp();
  const limitInputPixels = options.limitInputPixels ?? DEFAULT_LIMIT_INPUT_PIXELS;

  let cachedMeta: sharp.Metadata | undefined;
  const readMeta = async () => (cachedMeta ??= await sharp(input, { limitInputPixels }).metadata());

  if (options.maxSyncMegapixels !== undefined) {
    // metadata() reads the header only; no pixel decode.
    const meta = await readMeta();
    const pixels = (meta.width ?? 0) * (meta.height ?? 0);
    if (pixels > options.maxSyncMegapixels * 1_000_000) {
      return { status: 'skipped', reason: 'threshold' };
    }
  }

  let pipeline = sharp(input, { limitInputPixels }).rotate(); // apply EXIF orientation before resizing
  if (options.maxWidth !== undefined || options.maxHeight !== undefined) {
    pipeline = pipeline.resize({
      width: options.maxWidth,
      height: options.maxHeight,
      fit: 'inside',
      withoutEnlargement: true,
    });
  }

  const useLossless = isLosslessForMime(options.lossless, options.mime);
  const webpOptions: sharp.WebpOptions = useLossless
    ? { lossless: true }
    : { quality: options.quality ?? DEFAULT_QUALITY, alphaQuality: 100 };
  if (options.effort !== undefined) webpOptions.effort = options.effort;


  let iccTmpDir: string | undefined;
  let stripFallbackMetadata = false;
  if (options.metadata === 'keep-icc') {
    if (typeof (pipeline as { keepIccProfile?: unknown }).keepIccProfile === 'function') {
      pipeline = pipeline.keepIccProfile();
    } else {
      // sharp 0.32 (Strapi v4) lacks keepIccProfile(); pass the input's ICC via
      // withMetadata({ icc }) and strip any EXIF/XMP chunks from the WebP output.
      const meta = await readMeta();
      if (meta.icc?.length) {
        iccTmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'webpify-icc-'));
        const iccPath = path.join(iccTmpDir, 'profile.icc');
        await fs.promises.writeFile(iccPath, meta.icc);
        pipeline = (pipeline as unknown as { withMetadata(opts: { icc: string }): sharp.Sharp }).withMetadata({
          icc: iccPath,
        });
        stripFallbackMetadata = true;
      }
    }
  }

  let data: Buffer;
  let info: sharp.OutputInfo;
  try {
    ({ data, info } = await pipeline.webp(webpOptions).toBuffer({ resolveWithObject: true }));
  } finally {
    if (iccTmpDir) await fs.promises.rm(iccTmpDir, { recursive: true, force: true });
  }
  if (stripFallbackMetadata) data = stripWebpExifAndXmp(data);

  if (data.length > input.length && !options.keepIfLarger) {
    return { status: 'skipped', reason: 'larger' };
  }

  return {
    status: 'converted',
    buffer: data,
    mime: 'image/webp',
    width: info.width,
    height: info.height,
    bytes: data.length,
    originalBytes: input.length,
  };
}

/** Removes EXIF and XMP chunks from a WebP RIFF buffer while keeping ICCP and image chunks intact. */
function stripWebpExifAndXmp(buf: Buffer): Buffer {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    return buf;
  }
  const chunks: Buffer[] = [];
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const end = Math.min(off + 8 + size + (size & 1), buf.length);
    if (id !== 'EXIF' && id !== 'XMP ') {
      const chunk = Buffer.from(buf.subarray(off, end));
      if (id === 'VP8X' && chunk.length >= 18) chunk[8] = chunk[8]! & ~(0x08 | 0x04);
      chunks.push(chunk);
    }
    off = end;
  }
  const body = Buffer.concat(chunks);
  const out = Buffer.alloc(12 + body.length);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(4 + body.length, 4);
  out.write('WEBP', 8, 'ascii');
  body.copy(out, 12);
  return out;
}
