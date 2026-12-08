import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  convertImage,
  createBulkConversionJob,
  type BulkConversionJob,
  type BulkJobTables,
  type ItemOutcome,
} from '@strapi-plugin-webpify/core';
import { FILE_UID, isCandidate, PAIR_UID } from './candidates';
import { JOB_ITEM_UID, JOB_UID, LOCK_UID } from './content-types';
import { resolveSettings } from './settings';
import { rewriteTextUrls } from './text-urls';
import { findUsageEntries, mergeUsageEntries, moveUsages, resolveOwnerEntries, type UsageEntry } from './usage';

export interface MigratedPayload {
  pair: { id: number; originalId: number; webpId: number };
  direction: 'forward' | 'revert';
  entries: UsageEntry[];
}

const withExt = (name: string, ext: string) => String(name).replace(/\.[^.]+$/, '') + ext;

async function readOriginal(strapi: any, file: any): Promise<Buffer> {
  if (/^https?:\/\//.test(file.url)) {
    const res = await fetch(file.url);
    if (!res.ok) throw new Error(`could not download ${file.url} (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  return fs.promises.readFile(path.join(strapi.dirs.static.public, file.url));
}

async function createWebpCopy(strapi: any, original: any, buffer: Buffer): Promise<any> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'webpify-'));
  try {
    const name = withExt(original.name, '.webp');
    const safeTmpName = path.basename(name).replace(/[\\/]/g, '_') || 'image.webp';
    const filepath = path.join(dir, safeTmpName);
    await fs.promises.writeFile(filepath, buffer);
    const [created] = await strapi.plugin('upload').service('upload').upload({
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
export async function migrateFile(strapi: any, fileId: number, jobId: number | null = null): Promise<ItemOutcome> {
  const original = await strapi.db.query(FILE_UID).findOne({ where: { id: fileId }, populate: { folder: true } });
  if (!original) return { status: 'skipped', reason: 'missing' };
  if (await strapi.db.query(PAIR_UID).findOne({ where: { originalId: fileId } })) {
    return { status: 'skipped', reason: 'paired' };
  }
  if (!(await isCandidate(strapi, fileId))) return { status: 'skipped', reason: 'not-candidate' };

  const settings = await resolveSettings(strapi);
  const result = await convertImage(await readOriginal(strapi, original), {
    mime: original.mime,
    quality: settings.quality,
    keepIfLarger: settings.keepIfLarger,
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

const tableOf = (strapi: any, uid: string): string => strapi.db.metadata.get(uid).tableName;
const colOf = (strapi: any, uid: string, attr: string, fallback: string): string =>
  strapi.db.metadata.get(uid)?.attributes?.[attr]?.columnName ?? fallback;

function resolveStrapiTables(strapi: any): BulkJobTables {
  return {
    jobs: {
      table: tableOf(strapi, JOB_UID),
      columns: {
        id: colOf(strapi, JOB_UID, 'id', 'id'),
        status: colOf(strapi, JOB_UID, 'status', 'status'),
        pauseReason: colOf(strapi, JOB_UID, 'pauseReason', 'pause_reason'),
        params: colOf(strapi, JOB_UID, 'params', 'params'),
      },
    },
    jobItems: {
      table: tableOf(strapi, JOB_ITEM_UID),
      columns: {
        id: colOf(strapi, JOB_ITEM_UID, 'id', 'id'),
        jobId: colOf(strapi, JOB_ITEM_UID, 'jobId', 'job_id'),
        fileId: colOf(strapi, JOB_ITEM_UID, 'fileId', 'file_id'),
        status: colOf(strapi, JOB_ITEM_UID, 'status', 'status'),
        reason: colOf(strapi, JOB_ITEM_UID, 'reason', 'reason'),
      },
    },
    locks: {
      table: tableOf(strapi, LOCK_UID),
      columns: {
        name: colOf(strapi, LOCK_UID, 'name', 'name'),
        ownerId: colOf(strapi, LOCK_UID, 'ownerId', 'owner_id'),
        heartbeatAt: colOf(strapi, LOCK_UID, 'heartbeatAt', 'heartbeat_at'),
        expiresAt: colOf(strapi, LOCK_UID, 'expiresAt', 'expires_at'),
      },
    },
    files: {
      table: tableOf(strapi, FILE_UID),
      columns: {
        id: colOf(strapi, FILE_UID, 'id', 'id'),
        name: colOf(strapi, FILE_UID, 'name', 'name'),
      },
    },
  };
}

/** Thin Strapi v5 adapter over core's Bulk conversion job module (ADR 0006). */
export function createBulkJob(strapi: any): BulkConversionJob {
  let instance: BulkConversionJob | null = null;
  const get = (): BulkConversionJob => {
    if (!instance) {
      const injectedProbe = strapi.config.get('plugin::webpify.memoryProbe');
      const memoryProbe =
        typeof injectedProbe === 'function'
          ? { read: () => injectedProbe() }
          : injectedProbe && typeof injectedProbe.read === 'function'
            ? injectedProbe
            : undefined;

      instance = createBulkConversionJob({
        knex: strapi.db.connection,
        tables: resolveStrapiTables(strapi),
        processItem: (fileId, jobId) => migrateFile(strapi, fileId, jobId),
        isCandidate: (fileId) => isCandidate(strapi, fileId),
        settings: () => resolveSettings(strapi),
        memoryProbe,
        onError: (jobId, err) => {
          const message = err instanceof Error ? err.message : String(err);
          strapi.log.error(`[webpify] job ${jobId} crashed: ${message}`);
        },
      });
    }
    return instance;
  };

  return {
    create: (fileIds, params) => get().create(fileIds, params),
    control: (jobId, action) => get().control(jobId, action),
    view: (jobId) => get().view(jobId),
    list: (limit) => get().list(limit),
    start: () => get().start(),
    stop: (opts) => (instance ? instance.stop(opts) : Promise.resolve()),
  };
}
