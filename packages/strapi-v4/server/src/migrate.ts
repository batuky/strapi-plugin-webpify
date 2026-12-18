import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildUrlMap,
  convertImage,
  extractJobConversionOptions,
  mergeConversionOptions,
  readOriginalWithinLimit,
  type ItemOutcome,
  type ReadOriginalResult,
} from '@strapi-plugin-webpify/core';
import { isCandidate } from './candidates';
import { FILE_UID, PAIR_UID } from './content-types';
import { resolveSettings } from './settings';
import { rewriteTextUsages } from './text-urls';
import { markPassthroughUpload } from './upload-hook';
import { moveUsages, resolveEntries, type Entry } from './usage';

export type Direction = 'forward' | 'revert';

export interface PairRecord {
  id: number;
  originalId: number;
  webpId: number;
  jobId: number | null;
}

export interface MigrationReport {
  pair: PairRecord;
  direction: Direction;
  entries: Entry[];
}

const webpName = (name: string) =>
  /\.(png|jpe?g)$/i.test(name) ? name.replace(/\.(png|jpe?g)$/i, '.webp') : `${name}.webp`;

const parseSizeKB = (size: unknown): number | undefined => {
  if (typeof size === 'number' && Number.isFinite(size)) return size;
  if (typeof size === 'string' && size.trim() !== '') {
    const n = Number(size);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
};

export async function readOriginalChecked(
  strapi: any,
  file: { url: string; size?: number | string | null },
  maxSyncMB?: number,
): Promise<ReadOriginalResult> {
  const publicDir = strapi.dirs?.static?.public ?? path.join(strapi.dirs.app.root, 'public');
  return readOriginalWithinLimit({
    url: file.url,
    sizeKB: parseSizeKB(file.size),
    publicDir,
    maxSyncMB,
  });
}

export async function readOriginal(
  strapi: any,
  file: { url: string; size?: number | string | null },
): Promise<Buffer> {
  const res = await readOriginalChecked(strapi, file);
  if (res.status !== 'ok') throw new Error('Unexpected threshold without maxSyncMB');
  return res.buffer;
}

/**
 * The per-file unit step of a bulk job (ADR 0003): convert -> WebP copy ->
 * move media-field usages and rewrite in-text URLs in the database -> save the Pair. If anything after
 * the copy was created fails, the copy is removed again and the usages stay on
 * the Original (the DB part is one transaction).
 */
export async function migrateFile(
  strapi: any,
  fileId: number,
  jobId: number | null,
  jobParams?: Record<string, unknown>,
): Promise<ItemOutcome> {
  const original = await strapi.db.query(FILE_UID).findOne({ where: { id: fileId }, populate: ['folder'] });
  if (!original) return { status: 'skipped', reason: 'missing' };
  if (await strapi.db.query(PAIR_UID).findOne({ where: { originalId: fileId } })) {
    return { status: 'skipped', reason: 'paired' };
  }
  if (!(await isCandidate(strapi, fileId))) return { status: 'skipped', reason: 'not-candidate' };

  const settings = await resolveSettings(strapi);
  const effective = mergeConversionOptions(settings, extractJobConversionOptions(jobParams));
  const loaded = await readOriginalChecked(strapi, original, settings.maxSyncMB);
  if (loaded.status === 'threshold') return { status: 'skipped', reason: 'threshold' };
  const result = await convertImage(loaded.buffer, {
    mime: original.mime,
    quality: effective.quality,
    lossless: effective.lossless,
    effort: settings.effort,
    keepIfLarger: settings.keepIfLarger,
    metadata: effective.metadata,
    maxSyncMB: settings.maxSyncMB,
    maxSyncMegapixels: settings.maxSyncMegapixels,
    maxWidth: effective.maxWidth ?? undefined,
    maxHeight: effective.maxHeight ?? undefined,
  });
  if (result.status === 'skipped') return { status: 'skipped', reason: result.reason };

  const uploadService = strapi.plugin('upload').service('upload');
  const name = webpName(original.name);
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'webpify-copy-'));
  let copy: any;
  try {
    const tmpFile = path.join(tmpDir, name.replace(/[\\/]/g, '_'));
    await fs.promises.writeFile(tmpFile, result.buffer);
    const unmark = markPassthroughUpload(tmpFile);
    try {
      [copy] = await uploadService.upload({
        data: {
          fileInfo: {
            name,
            alternativeText: original.alternativeText,
            caption: original.caption,
            folder: original.folder?.id ?? null,
          },
        },
        files: { path: tmpFile, name: path.basename(tmpFile), type: 'image/webp', size: result.buffer.length },
      });
    } finally {
      unmark();
    }
    const extra: Record<string, unknown> = {};
    if (original.focalPoint !== undefined && original.focalPoint !== null) extra.focalPoint = original.focalPoint;
    if (original.locale !== undefined && original.locale !== null) extra.locale = original.locale;
    if (Object.keys(extra).length) {
      await strapi.db.query(FILE_UID).update({ where: { id: copy.id }, data: extra });
    }
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }

  let pair: PairRecord;
  let moved: Awaited<ReturnType<typeof moveUsages>>;
  let textChanged: Awaited<ReturnType<typeof rewriteTextUsages>>;
  try {
    await strapi.db.transaction(async ({ trx }: { trx: any }) => {
      moved = await moveUsages(strapi, trx, original.id, copy.id);
      textChanged = await rewriteTextUsages(strapi, trx, buildUrlMap(original, copy));
      const migratedUsageCount = moved.length + textChanged.length;
      pair = await strapi.db.query(PAIR_UID).create({
        data: {
          originalId: original.id,
          webpId: copy.id,
          jobId,
          originalBytes: result.originalBytes,
          webpBytes: result.bytes,
          migratedUsageCount,
        },
      });
    });
  } catch (err) {
    await uploadService.remove(copy).catch((e: unknown) => strapi.log.error(`[webpify] cleanup failed: ${e}`));
    if (await strapi.db.query(PAIR_UID).findOne({ where: { originalId: fileId } })) {
      return { status: 'skipped', reason: 'paired' };
    }
    throw err;
  }

  await notifyMigrated(strapi, {
    pair: pair!,
    direction: 'forward',
    entries: await resolveEntries(strapi, [...moved!, ...textChanged!]),
  });
  return { status: 'done' };
}

/**
 * `afterMigrate` (config) and the `webpify.migrated` event. A failing hook is
 * logged, never undone: the migration itself already succeeded.
 */
export async function notifyMigrated(strapi: any, report: MigrationReport): Promise<void> {
  const hook = strapi.config.get('plugin.webpify.afterMigrate');
  try {
    if (typeof hook === 'function') await hook(report);
  } catch (err) {
    strapi.log.error(`[webpify] afterMigrate hook failed: ${err instanceof Error ? err.message : err}`);
  }
  await strapi.eventHub.emit('webpify.migrated', report);
}
