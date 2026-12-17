import sharp from 'sharp';

export type SkipReason = 'larger' | 'threshold' | 'unsupported';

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

  if (options.maxSyncMB !== undefined && input.length > options.maxSyncMB * 1024 * 1024) {
    return { status: 'skipped', reason: 'threshold' };
  }

  configureSharp();
  const limitInputPixels = options.limitInputPixels ?? DEFAULT_LIMIT_INPUT_PIXELS;

  if (options.maxSyncMegapixels !== undefined) {
    // metadata() reads the header only; no pixel decode.
    const meta = await sharp(input, { limitInputPixels }).metadata();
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
  const useLossless = options.lossless === true && options.mime.toLowerCase() === 'image/png';
  const webpOptions: sharp.WebpOptions = useLossless
    ? { lossless: true }
    : { quality: options.quality ?? DEFAULT_QUALITY, alphaQuality: 100 };
  if (options.effort !== undefined) webpOptions.effort = options.effort;

  const { data, info } = await pipeline
    .webp(webpOptions)
    .toBuffer({ resolveWithObject: true });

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
