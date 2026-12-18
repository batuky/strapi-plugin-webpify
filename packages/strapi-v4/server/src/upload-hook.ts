import fs from 'node:fs';
import path from 'node:path';
import { configureSharp, convertImage, type MetadataMode } from '@strapi-plugin-webpify/core';
import { resolveSettings, type WebpifySettings } from './settings';

/** Per-file choice carried from the upload request to `optimize` (ADR 0004). */
interface Choice {
  convert?: boolean;
  quality?: number;
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
  /** Set for Replace media: the file keeps its own format. */
  replace?: boolean;
}

interface UploadFile {
  name: string;
  hash: string;
  ext: string;
  mime: string;
  filepath: string;
  folder?: number | null;
  folderPath?: string | null;
  tmpWorkingDirectory: string;
  [key: string]: unknown;
}

const CONVERTIBLE_MIME = /^image\/(png|jpe?g)$/i;
const filepathOf = (f: any): string | undefined => f && (f.filepath ?? f.path);
const validQuality = (q: unknown): number | undefined =>
  typeof q === 'number' && Number.isInteger(q) && q >= 1 && q <= 100 ? q : undefined;
const validLossless = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const validMetadata = (v: unknown): MetadataMode | undefined =>
  v === 'strip' || v === 'keep-icc' ? v : undefined;
const resolveMaxDim = (raw: unknown, fallback: number | null): number | undefined => {
  if (raw === null) return undefined;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return raw;
  return fallback ?? undefined;
};

/**
 * Temp filepaths of WebP copies already encoded by bulk conversion. Without bypassing Strapi's
 * `image-manipulation.optimize`, its default `sizeOptimization` re-encodes the upload with
 * `sharp().webp({ quality: 80 })`, turning lossless VP8L copies lossy.
 */
const passthroughPaths = new Set<string>();
export function markPassthroughUpload(filepath: string): () => void {
  passthroughPaths.add(filepath);
  return () => passthroughPaths.delete(filepath);
}

export interface UploadOutcome {
  converted: boolean;
  reason?: string;
}

/**
 * Wraps the upload plugin so every upload path (admin modal, REST, programmatic,
 * Replace media) goes through the same conversion rule. `fileInfo.webpify` is
 * dropped by Strapi's `formatFileInfo` before `optimize` runs, so the choice is
 * recorded by temp file path in `upload`/`replace` wrappers and read back in
 * the `optimize` override.
 */
export function installUploadHook(strapi: any): void {
  // Strapi reads uploads with sharp(filepath); libvips' file cache would keep those
  // temp files open and Windows then refuses to delete them (EBUSY). Disable it up front.
  configureSharp();
  const uploadPlugin = strapi.plugin('upload');
  const uploadService = uploadPlugin.service('upload');
  const imageManipulation = uploadPlugin.service('image-manipulation');
  const choices = new Map<string, Choice>();
  const outcomes = new Map<string, UploadOutcome>();

  const wrapUpload = (original: (...a: any[]) => any) =>
    async function (this: unknown, params: any, ...rest: any[]) {
      const files: any[] = Array.isArray(params?.files) ? params.files : params?.files ? [params.files] : [];
      const infos: any[] = Array.isArray(params?.data?.fileInfo) ? params.data.fileInfo : [params?.data?.fileInfo];
      const fileKeys: Array<string | undefined> = [];
      files.forEach((file, i) => {
        const key = filepathOf(file);
        fileKeys.push(key);
        const choice = infos[i]?.webpify;
        if (key && choice && typeof choice === 'object') {
          choices.set(key, choice);
        }
      });
      try {
        const result = await original.call(this, params, ...rest);
        if (Array.isArray(result)) {
          result.forEach((entity: any, i: number) => {
            const key = fileKeys[i];
            const outcome = key ? outcomes.get(key) : undefined;
            if (outcome && entity && typeof entity === 'object') entity.webpify = outcome;
          });
        }
        return result;
      } finally {
        fileKeys.forEach((k) => {
          if (k) {
            choices.delete(k);
            outcomes.delete(k);
          }
        });
      }
    };

  const originalReplace = uploadService.replace;
  uploadService.replace = async function (this: unknown, id: unknown, params: any, ...rest: any[]) {
    const key = filepathOf(params?.file);
    if (key) choices.set(key, { replace: true });
    try {
      const result = await originalReplace.call(this, id, params, ...rest);
      const outcome = key ? outcomes.get(key) : undefined;
      if (outcome && result && typeof result === 'object') result.webpify = outcome;
      return result;
    } finally {
      if (key) {
        choices.delete(key);
        outcomes.delete(key);
      }
    }
  };
  uploadService.upload = wrapUpload(uploadService.upload);

  const originalOptimize = imageManipulation.optimize;
  imageManipulation.optimize = async function (this: unknown, file: UploadFile) {
    const key = filepathOf(file);
    if (key && passthroughPaths.has(key)) return file;
    const keepOriginal = (reason: string, log = true) => {
      if (key) outcomes.set(key, { converted: false, reason });
      if (log) strapi.log.info(`[webpify] ${file.name} kept in its own format (reason: ${reason})`);
      return originalOptimize.call(this, file);
    };

    if (!CONVERTIBLE_MIME.test(file.mime)) return keepOriginal('unsupported', false);

    const choice = key ? choices.get(key) : undefined;
    if (choice?.replace) return keepOriginal('replace');

    const settings = await resolveSettings(strapi);
    if (choice?.convert === false) return keepOriginal('disabled-by-request');
    if (choice?.convert !== true) {
      if (!settings.convertOnUpload) return keepOriginal('convertOnUpload-off');
      if (await isInExcludedFolder(strapi, file, settings)) return keepOriginal('excluded-folder');
    }

    const input = await fs.promises.readFile(file.filepath);
    const result = await convertImage(input, {
      mime: file.mime,
      quality: validQuality(choice?.quality) ?? settings.quality,
      lossless: validLossless(choice?.lossless) ?? settings.lossless,
      effort: settings.effort,
      keepIfLarger: settings.keepIfLarger,
      metadata: validMetadata(choice?.metadata) ?? settings.metadata,
      maxWidth: resolveMaxDim(choice?.maxWidth, settings.maxWidth),
      maxHeight: resolveMaxDim(choice?.maxHeight, settings.maxHeight),
      maxSyncMB: settings.maxSyncMB,
      maxSyncMegapixels: settings.maxSyncMegapixels,
    });
    if (result.status === 'skipped') return keepOriginal(result.reason);

    const out = path.join(file.tmpWorkingDirectory, `webpify-${file.hash}.webp`);
    await fs.promises.writeFile(out, result.buffer);
    if (key) outcomes.set(key, { converted: true });
    return {
      ...file,
      filepath: out,
      getStream: () => fs.createReadStream(out),
      ext: '.webp',
      mime: 'image/webp',
      name: file.name.replace(/\.(png|jpe?g)$/i, '') + (/\.(png|jpe?g)$/i.test(file.name) ? '.webp' : ''),
      width: result.width,
      height: result.height,
      sizeInBytes: result.bytes,
      size: Math.round((result.bytes / 1000) * 100) / 100,
    };
  };
}

async function isInExcludedFolder(strapi: any, file: UploadFile, settings: WebpifySettings): Promise<boolean> {
  if (!settings.excludedFolders.length || !file.folderPath || file.folderPath === '/') return false;
  const pathIds = file.folderPath.split('/').filter(Boolean).map(Number);
  const folders: Array<{ id: number; name: string }> = await strapi.db
    .query('plugin::upload.folder')
    .findMany({ where: { pathId: { $in: pathIds } } });
  const excluded = settings.excludedFolders.map(String);
  return folders.some((f) => excluded.includes(String(f.id)) || excluded.includes(f.name));
}
