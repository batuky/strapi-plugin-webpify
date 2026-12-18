import {
  convertImage,
  DEFAULT_QUALITY,
  isLosslessForMime,
  type ConvertOptions,
  type MetadataMode,
  type SkipReason,
} from './convert';

export type PreviewMode = 'lossy' | 'lossless';

export interface PreviewConvertedResult {
  status: 'converted';
  /** WebP image encoded as a data URL (`data:image/webp;base64,...`). */
  image: string;
  mime: 'image/webp';
  originalBytes: number;
  outputBytes: number;
  width: number;
  height: number;
  mode: PreviewMode;
  quality: number | null;
  skipReason: null;
}

export interface PreviewSkippedResult {
  status: 'skipped';
  image: null;
  mime: null;
  originalBytes: number;
  outputBytes: null;
  width: null;
  height: null;
  mode: PreviewMode;
  quality: number | null;
  skipReason: SkipReason;
}

export type PreviewResult = PreviewConvertedResult | PreviewSkippedResult;

export interface ParsedPreviewOptions {
  fileId?: number;
  quality?: number;
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
}

export type ParsePreviewOptionsResult =
  | { ok: true; options: ParsedPreviewOptions }
  | { ok: false; errors: string[] };

const parseIntField = (raw: unknown): number | null => {
  if (typeof raw === 'number') return Number.isInteger(raw) ? raw : null;
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) return Number(raw.trim());
  return null;
};

const parseBoolField = (raw: unknown): boolean | null => {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true') return true;
    if (s === 'false') return false;
  }
  return null;
};

/**
 * Parses and validates preview request options from either a JSON body or
 * multipart form fields.
 */
export function parsePreviewOptions(raw: unknown): ParsePreviewOptionsResult {
  if (raw === undefined || raw === null) return { ok: true, options: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['body must be an object'] };
  }
  const rec = raw as Record<string, unknown>;
  const options: ParsedPreviewOptions = {};
  const errors: string[] = [];

  if (rec.fileId !== undefined && rec.fileId !== null && rec.fileId !== '') {
    const id = parseIntField(rec.fileId);
    if (id === null || id < 1) errors.push('fileId must be a positive integer');
    else options.fileId = id;
  }

  if (rec.quality !== undefined && rec.quality !== null && rec.quality !== '') {
    const q = parseIntField(rec.quality);
    if (q === null || q < 1 || q > 100) errors.push('quality must be an integer between 1 and 100');
    else options.quality = q;
  }

  if (rec.lossless !== undefined && rec.lossless !== null && rec.lossless !== '') {
    const l = parseBoolField(rec.lossless);
    if (l === null) errors.push('lossless must be a boolean');
    else options.lossless = l;
  }

  if (rec.metadata !== undefined && rec.metadata !== null && rec.metadata !== '') {
    if (rec.metadata === 'strip' || rec.metadata === 'keep-icc') {
      options.metadata = rec.metadata;
    } else {
      errors.push("metadata must be 'strip' or 'keep-icc'");
    }
  }

  for (const key of ['maxWidth', 'maxHeight'] as const) {
    if (rec[key] === undefined) continue;
    if (rec[key] === null || rec[key] === '' || rec[key] === 'null') {
      options[key] = null;
      continue;
    }
    const dim = parseIntField(rec[key]);
    if (dim === null || dim < 1) errors.push(`${key} must be a positive integer`);
    else options[key] = dim;
  }

  return errors.length ? { ok: false, errors } : { ok: true, options };
}

/** Shapes a skipped Comparison preview result without requiring an input Buffer. */
export function buildSkippedPreview(
  originalBytes: number,
  skipReason: SkipReason,
  options: Pick<ConvertOptions, 'mime' | 'lossless' | 'quality'>,
): PreviewSkippedResult {
  const isLossless = isLosslessForMime(options.lossless, options.mime);
  const mode: PreviewMode = isLossless ? 'lossless' : 'lossy';
  const quality = isLossless ? null : (options.quality ?? DEFAULT_QUALITY);
  return {
    status: 'skipped',
    image: null,
    mime: null,
    originalBytes,
    outputBytes: null,
    width: null,
    height: null,
    mode,
    quality,
    skipReason,
  };
}

/**
 * Renders a Comparison preview using the real converter and shapes the shared
 * response contract consumed by both Strapi v4 and Strapi v5.
 */
export async function renderPreview(
  input: Buffer,
  options: ConvertOptions,
): Promise<PreviewResult> {
  const isLossless = isLosslessForMime(options.lossless, options.mime);
  const mode: PreviewMode = isLossless ? 'lossless' : 'lossy';
  const quality = isLossless ? null : (options.quality ?? DEFAULT_QUALITY);
  const result = await convertImage(input, options);

  if (result.status === 'skipped') {
    return buildSkippedPreview(input.length, result.reason, options);
  }

  return {
    status: 'converted',
    image: `data:image/webp;base64,${result.buffer.toString('base64')}`,
    mime: 'image/webp',
    originalBytes: result.originalBytes,
    outputBytes: result.bytes,
    width: result.width,
    height: result.height,
    mode,
    quality,
    skipReason: null,
  };
}
