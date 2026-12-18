import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  convertImage,
  extractJobConversionOptions,
  mergeConversionOptions,
  readOriginalWithinLimit,
  type ItemOutcome,
  type ReadOriginalResult,
} from '@strapi-plugin-webpify/core';
import { FILE_UID, isCandidate, PAIR_UID } from './candidates';
import { resolveSettings } from './settings';
import { rewriteTextUrls } from './text-urls';
import { markPassthroughUpload } from './upload-hook';
import {
  findUsageEntries,
  mergeUsageEntries,
  moveUsages,
  resolveOwnerEntries,
  type UsageEntry,
} from './usage';

export interface MigratedPayload {
  pair: { id: number; originalId: number; webpId: number };
  direction: 'forward' | 'revert';
  entries: UsageEntry[];
}

const withExt = (name: string, ext: string) => String(name).replace(/\.[^.]+$/, '') + ext;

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
  file: any,
  maxSyncMB?: number,
): Promise<ReadOriginalResult> {
  return readOriginalWithinLimit({
    url: file.url,
    sizeKB: parseSizeKB(file.size),
    publicDir: strapi.dirs.static.public,
    maxSyncMB,
  });
}

export async function readOriginal(strapi: any, file: any): Promise<Buffer> {
  const res = await readOriginalChecked(strapi, file);
  if (res.status !== 'ok') throw new Error('Unexpected threshold without maxSyncMB');
  return res.buffer;
}

async function createWebpCopy(strapi: any, original: any, buffer: Buffer): Promise<any> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'webpify-'));
  try {
    const name = withExt(original.name, '.webp');
    const safeTmpName = path.basename(name).replace(/[\\/]/g, '_') || 'image.webp';
    const filepath = path.join(dir, safeTmpName);
    await fs.promises.writeFile(filepath, buffer);
    const unmark = markPassthroughUpload(filepath);
    let created: any;
    try {
      [created] = await strapi.plugin('upload').service('upload').upload({
        data: {
          fileInfo: {
            name,
            alternativeText: original.alternativeText ?? undefined,
            caption: original.caption ?? undefined,
            folder: original.folder?.id ?? null,
          },
        },
        files: { filepath, originalFilename: safeTmpName, mimetype: 'image/webp', size: buffer.length },
      });
    } finally {
      unmark();
    }
    // Everything the upload pipeline does not take from fileInfo is copied as-is.
    const extra: Record<string, unknown> = {};
    if (original.focalPoint !== undefined && original.focalPoint !== null) extra.focalPoint = original.focalPoint;
    if (original.locale !== undefined && original.locale !== null) extra.locale = original.locale;
    if (Object.keys(extra).length) {
      await strapi.db.query(FILE_UID).update({ where: { id: created.id }, data: extra });
    }
    return created;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

async function notifyMigrated(strapi: any, payload: MigratedPayload): Promise<void> {
  const hook = strapi.config.get('plugin::webpify.afterMigrate');
  if (typeof hook === 'function') {
    try {
      await hook(payload);
    } catch (err) {
      strapi.log.error(`[webpify] afterMigrate hook failed: ${(err as Error).message}`);
    }
  }
  strapi.eventHub.emit('webpify.migrated', payload);
}

/**
 * Per-file unit step, in order: convert -> WebP copy record -> move Usages -> save Pair.
 * Usage move and Pair save share one DB transaction; a failure there deletes the WebP copy again,
 * so the Original keeps its links and no copy is left behind.
 */
export async function migrateFile(
  strapi: any,
  fileId: number,
  jobId: number | null = null,
  jobParams?: Record<string, unknown>,
): Promise<ItemOutcome> {
  const original = await strapi.db.query(FILE_UID).findOne({ where: { id: fileId }, populate: { folder: true } });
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

  const webp = await createWebpCopy(strapi, original, result.buffer);
  let migrated: { pair: any; entries: UsageEntry[] };
  try {
    migrated = await strapi.db.transaction(async ({ trx }: { trx: any }) => {
      const mediaEntries = await findUsageEntries(strapi, original.id, trx);
      const mediaCount = await moveUsages(strapi, original.id, webp.id, trx);
      const text = await rewriteTextUrls(strapi, original, webp, trx);
      const textEntries = await resolveOwnerEntries(strapi, text.owners, trx);
      const entries = mergeUsageEntries(mediaEntries, textEntries);
      const migratedUsageCount = mediaCount + text.count;
      const pair = await strapi.db.query(PAIR_UID).create({
        data: {
          originalId: original.id,
          webpId: webp.id,
          jobId,
          originalBytes: result.originalBytes,
          webpBytes: result.bytes,
          migratedUsageCount,
        },
      });
      return { pair, entries };
    });
  } catch (err) {
    await strapi.plugin('upload').service('upload').remove(webp);
    if (await strapi.db.query(PAIR_UID).findOne({ where: { originalId: fileId } })) {
      return { status: 'skipped', reason: 'paired' };
    }
    throw err;
  }

  await notifyMigrated(strapi, {
    pair: { id: migrated.pair.id, originalId: original.id, webpId: webp.id },
    direction: 'forward',
    entries: migrated.entries,
  });
  return { status: 'done' };
}
