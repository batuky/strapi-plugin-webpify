import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import {
  convertImage,
  createJobRunner,
  type ItemOutcome,
  type JobItem,
  type JobLock,
  type JobRunner,
  type JobStore,
} from '@strapi-plugin-webpify/core';
import { allCandidateIds, candidateWhere, FILE_UID, PAIR_UID, type CandidateFilter } from './candidates';
import { resolveSettings } from './settings';
import { rewriteTextUrls } from './text-urls';
import { findUsageEntries, mergeUsageEntries, moveUsages, resolveOwnerEntries, type UsageEntry } from './usage';

const JOB_UID = 'plugin::webpify.job';
const ITEM_UID = 'plugin::webpify.job-item';

export interface MigratedPayload {
  pair: { id: number; originalId: number; webpId: number };
  direction: 'forward' | 'revert';
  entries: UsageEntry[];
}

export interface JobRequest {
  fileIds?: number[];
  all?: boolean;
  filter?: CandidateFilter;
}

/** JobStore backed by the plugin's own tables (job, job-item). #17 adds restart recovery on top. */
export function createDbJobStore(strapi: any): JobStore {
  return {
    async loadItems(jobId) {
      const rows = await strapi.db.query(ITEM_UID).findMany({ where: { jobId: Number(jobId) }, orderBy: { id: 'asc' } });
      return rows.map((r: any) => ({ id: String(r.fileId), status: r.status, reason: r.reason ?? undefined }));
    },
    async saveItem(jobId, item) {
      await strapi.db.query(ITEM_UID).update({
        where: { jobId: Number(jobId), fileId: Number(item.id) },
        data: { status: item.status, reason: item.reason ?? null },
      });
    },
    async saveJob(jobId, state) {
      await strapi.db.query(JOB_UID).update({
        where: { id: Number(jobId) },
        data: { status: state.status, pauseReason: state.pauseReason ?? null },
      });
    },
  };
}

/** In-process lock: jobs run one after another. Cross-instance locking belongs to #17 (ADR 0005). */
function createSerialLock(tail: { p: Promise<void> }): JobLock {
  let release: () => void = () => {};
  return {
    async acquire() {
      const previous = tail.p;
      tail.p = new Promise<void>((r) => (release = r));
      await previous;
      return true;
    },
    async release() {
      release();
    },
  };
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
    const filepath = path.join(dir, name);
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
      files: { filepath, originalFilename: name, mimetype: 'image/webp', size: buffer.length },
    });
    // Everything the upload pipeline does not take from fileInfo is copied as-is.
    if (original.focalPoint) {
      await strapi.db.query(FILE_UID).update({ where: { id: created.id }, data: { focalPoint: original.focalPoint } });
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
export async function migrateFile(strapi: any, fileId: number): Promise<ItemOutcome> {
  const original = await strapi.db.query(FILE_UID).findOne({ where: { id: fileId }, populate: { folder: true } });
  if (!original) return { status: 'skipped', reason: 'missing' };
  if (await strapi.db.query(PAIR_UID).findOne({ where: { originalId: fileId } })) {
    return { status: 'skipped', reason: 'paired' };
  }
  const where = { $and: [await candidateWhere(strapi), { id: fileId }] };
  if (!(await strapi.db.query(FILE_UID).count({ where }))) return { status: 'skipped', reason: 'not-candidate' };

  const settings = await resolveSettings(strapi);
  const result = await convertImage(await readOriginal(strapi, original), {
    mime: original.mime,
    quality: settings.quality,
    keepIfLarger: settings.keepIfLarger,
    maxSyncMB: settings.maxSyncMB,
    maxSyncMegapixels: settings.maxSyncMegapixels,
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
      const usageCount = mediaCount + text.count;
      const pair = await strapi.db.query(PAIR_UID).create({
        data: { originalId: original.id, webpId: webp.id, usageCount },
      });
      return { pair, entries };
    });
  } catch (err) {
    await strapi.plugin('upload').service('upload').remove(webp);
    throw err;
  }

  await notifyMigrated(strapi, {
    pair: { id: migrated.pair.id, originalId: original.id, webpId: webp.id },
    direction: 'forward',
    entries: migrated.entries,
  });
  return { status: 'done' };
}

export interface BulkService {
  start(request: JobRequest): Promise<number>;
  view(jobId: number): Promise<any | null>;
  runner(jobId: number): JobRunner | undefined;
}

export function createBulkService(strapi: any): BulkService {
  const store = createDbJobStore(strapi);
  const tail = { p: Promise.resolve() };
  const runners = new Map<number, JobRunner>();

  return {
    async start(request) {
      const ids = request.all
        ? await allCandidateIds(strapi, request.filter ?? {})
        : [...new Set(request.fileIds ?? [])];
      const job = await strapi.db.query(JOB_UID).create({ data: { status: 'queued', params: request } });
      for (const fileId of ids) {
        await strapi.db.query(ITEM_UID).create({ data: { jobId: job.id, fileId, status: 'pending' } });
      }
      const settings = (await resolveSettings(strapi)) as any;
      const runner = createJobRunner({
        jobId: String(job.id),
        store,
        lock: createSerialLock(tail),
        clock: { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
        memory: {
          read: () => {
            const s = v8.getHeapStatistics();
            return { used: s.used_heap_size, limit: s.heap_size_limit };
          },
        },
        processItem: (item: JobItem) => migrateFile(strapi, Number(item.id)),
        concurrency: settings.concurrency,
        delayBetweenFilesMs: settings.delayBetweenFilesMs,
      });
      runners.set(job.id, runner);
      void runner
        .run()
        .catch((err: Error) => strapi.log.error(`[webpify] job ${job.id} crashed: ${err.message}`))
        .finally(() => runners.delete(job.id));
      return job.id;
    },
    async view(jobId) {
      const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
      if (!job) return null;
      const rows = await strapi.db.query(ITEM_UID).findMany({ where: { jobId }, orderBy: { id: 'asc' } });
      const counts = { total: rows.length, pending: 0, done: 0, skipped: 0, failed: 0 };
      for (const r of rows) counts[r.status as 'pending' | 'done' | 'skipped' | 'failed']++;
      return {
        id: job.id,
        status: job.status,
        pauseReason: job.pauseReason ?? undefined,
        counts,
        items: rows.map((r: any) => ({ fileId: r.fileId, status: r.status, reason: r.reason ?? undefined })),
      };
    },
    runner: (jobId) => runners.get(jobId),
  };
}
