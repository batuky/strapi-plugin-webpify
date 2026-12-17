import fs from 'node:fs';
import path from 'node:path';
import { configureSharp, convertImage, type MetadataMode } from '@strapi-plugin-webpify/core';
import { decideUpload, type UploadChoice } from './decision';
import { resolveSettings } from './settings';

export interface UploadOutcome {
  status: 'converted' | 'kept';
  /** Why the file kept its own format (absent when converted). */
  reason?: string;
}

interface PendingChoice {
  choice?: UploadChoice;
  replace: boolean;
}

const filepathOf = (f: any): string | undefined => f && (f.filepath || f.path);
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

async function isFolderExcluded(strapi: any, file: any, excluded: Array<string | number>) {
  if (!excluded.length || !file.folderPath) return false;
  const ids = String(file.folderPath).split('/').filter(Boolean).map(Number);
  if (!ids.length) return false;
  const folders = await strapi.db
    .query('plugin::upload.folder')
    .findMany({ where: { pathId: { $in: ids } } });
  const wanted = excluded.map(String);
  return folders.some((f: any) => wanted.includes(String(f.id)) || wanted.includes(String(f.name)));
}

/**
 * Wraps the upload plugin so every channel (admin modal, legacy + new Media Library, REST,
 * programmatic) goes through the same rule (ADR 0004). In v5 `upload`/`enhanceAndValidateFile`
 * are closures, so the only override point is `image-manipulation.optimize`. That function never
 * sees `fileInfo`, so `upload.upload` / `upload.replace` record the per-file choice by temp path.
 */
export function installUploadHook(strapi: any): void {
  // Strapi reads uploads with sharp(filepath); libvips' file cache would keep those
  // temp files open and Windows then refuses to delete them (EBUSY). Disable it up front.
  configureSharp();
  const uploadService = strapi.plugin('upload').service('upload');
  const imageService = strapi.plugin('upload').service('image-manipulation');

  const pending = new Map<string, PendingChoice>();
  const outcomes = new Map<string, UploadOutcome>();

  const remember = (files: unknown, infos: any[], replace: boolean) => {
    const list = Array.isArray(files) ? files : files ? [files] : [];
    const paths: string[] = [];
    list.forEach((f, i) => {
      const p = filepathOf(f);
      if (!p) return;
      pending.set(p, { choice: infos[i]?.webpify, replace });
      paths.push(p);
    });
    return paths;
  };
  const forget = (paths: string[]) =>
    paths.forEach((p) => {
      pending.delete(p);
      outcomes.delete(p);
    });

const ORIG_UPLOAD = Symbol.for('webpify.v5.originalUpload');
const ORIG_REPLACE = Symbol.for('webpify.v5.originalReplace');
const ORIG_OPTIMIZE = Symbol.for('webpify.v5.originalOptimize');

const originalOf = (obj: any, key: string, sym: symbol) => (obj[sym] ??= obj[key]);

  const originalUpload = originalOf(uploadService, 'upload', ORIG_UPLOAD);
  uploadService.upload = async function (this: unknown, params: any, ...rest: unknown[]) {
    const info = params?.data?.fileInfo;
    const paths = remember(params?.files, Array.isArray(info) ? info : [info], false);
    try {
      const result = await originalUpload.call(this, params, ...rest);
      if (Array.isArray(result)) {
        // Surface the decision in the response (pairs by index with the request files).
        result.forEach((entity: any, i: number) => {
          const outcome = paths[i] && outcomes.get(paths[i]!);
          if (outcome && entity && typeof entity === 'object') entity.webpify = outcome;
        });
      }
      return result;
    } finally {
      forget(paths);
    }
  };

  const originalReplace = originalOf(uploadService, 'replace', ORIG_REPLACE);
  uploadService.replace = async function (this: unknown, id: unknown, params: any, ...rest: unknown[]) {
    // Replace media never converts (user decision): the file keeps its own format.
    const paths = remember(params?.file, [], true);
    try {
      const result = await originalReplace.call(this, id, params, ...rest);
      const outcome = paths[0] && outcomes.get(paths[0]);
      if (outcome && result && typeof result === 'object') result.webpify = outcome;
      return result;
    } finally {
      forget(paths);
    }
  };

  const originalOptimize = originalOf(imageService, 'optimize', ORIG_OPTIMIZE);
  imageService.optimize = async function (this: unknown, file: any) {
    const key = filepathOf(file) as string;
    if (key && passthroughPaths.has(key)) return file;
    const keep = (reason: string, level: 'info' | 'debug' = 'info') => {
      outcomes.set(key, { status: 'kept', reason });
      strapi.log[level](`[webpify] ${file.name} kept in its own format (${reason})`);
      return originalOptimize.call(this, file);
    };

    const settings = await resolveSettings(strapi);
    const request = pending.get(key) ?? { replace: false };
    const decision = decideUpload({
      replace: request.replace,
      choice: request.choice,
      folderExcluded: await isFolderExcluded(strapi, file, settings.excludedFolders),
      convertOnUpload: settings.convertOnUpload,
    });
    if (!decision.convert) return keep(decision.reason!, decision.reason === 'disabled' ? 'debug' : 'info');

    const input = await fs.promises.readFile(file.filepath);
    const result = await convertImage(input, {
      mime: file.mime,
      quality: validQuality(request.choice?.quality) ?? settings.quality,
      lossless: validLossless(request.choice?.lossless) ?? settings.lossless,
      effort: settings.effort,
      keepIfLarger: settings.keepIfLarger,
      metadata: validMetadata(request.choice?.metadata) ?? settings.metadata,
      maxWidth: resolveMaxDim(request.choice?.maxWidth, settings.maxWidth),
      maxHeight: resolveMaxDim(request.choice?.maxHeight, settings.maxHeight),
      maxSyncMB: settings.maxSyncMB,
      maxSyncMegapixels: settings.maxSyncMegapixels,
    });
    if (result.status === 'skipped') {
      return keep(result.reason, result.reason === 'unsupported' ? 'debug' : 'info');
    }

    const out = path.join(file.tmpWorkingDirectory, `webpify-${file.hash}.webp`);
    await fs.promises.writeFile(out, result.buffer);
    outcomes.set(key, { status: 'converted' });
    return {
      ...file,
      filepath: out,
      getStream: () => fs.createReadStream(out),
      ext: '.webp',
      mime: 'image/webp',
      name: String(file.name).replace(/\.[^.]+$/, '') + '.webp',
      width: result.width,
      height: result.height,
      sizeInBytes: result.bytes,
      size: Math.round((result.bytes / 1000) * 100) / 100,
    };
  };
}
