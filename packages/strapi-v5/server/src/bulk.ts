import crypto from 'node:crypto';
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
import { allCandidateIds, FILE_UID, isCandidate, PAIR_UID, type CandidateFilter } from './candidates';
import { createDbJobLock, type DbJobLock } from './lock';
import { resolveSettings } from './settings';
import { rewriteTextUrls } from './text-urls';
import { findUsageEntries, mergeUsageEntries, moveUsages, resolveOwnerEntries, type UsageEntry } from './usage';

import { JOB_ITEM_UID as ITEM_UID, JOB_UID } from './content-types';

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

/** JobStore backed by the plugin's own tables (job, job-item). */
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
  readonly ownerId: string;
  start(request: JobRequest): Promise<number>;
  list(limit?: number): Promise<any[]>;
  view(jobId: number): Promise<any | null>;
  pause(jobId: number): Promise<any | null>;
  resume(jobId: number): Promise<any | null>;
  cancel(jobId: number): Promise<any | null>;
  recover(): Promise<void>;
  shutdown(opts?: { releaseLock?: boolean }): Promise<void>;
  runner(jobId: number): JobRunner | undefined;
}

interface ActiveRun {
  jobId: number;
  runner: JobRunner;
  lock: DbJobLock;
  abortSleep: () => void;
  detach: (releaseLock: boolean) => void;
  done: Promise<void>;
}

function readHeap(strapi: any): { used: number; limit: number } {
  const injected = strapi.config.get('plugin::webpify.memoryProbe');
  if (typeof injected === 'function') return injected();
  if (injected && typeof injected.read === 'function') return injected.read();
  const s = v8.getHeapStatistics();
  return { used: s.used_heap_size, limit: s.heap_size_limit };
}

export function createBulkService(strapi: any, opts: { ownerId?: string } = {}): BulkService {
  const ownerId = opts.ownerId ?? crypto.randomUUID();
  const store = createDbJobStore(strapi);
  let active: ActiveRun | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let draining = false;
  let stopped = false;

  const clearRetry = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = (delayMs: number) => {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void drain();
    }, delayMs);
    retryTimer.unref?.();
  };

  const drain = async (): Promise<void> => {
    if (stopped || active || draining) return;
    draining = true;
    try {
      const next = await strapi.db.query(JOB_UID).findMany({
        where: {
          $or: [{ status: 'queued' }, { status: 'running' }, { status: 'paused', pauseReason: 'heap' }],
        },
        orderBy: { id: 'asc' },
        limit: 1,
      });
      if (!next.length || stopped) {
        clearRetry();
        return;
      }

      const job = next[0];
      const settings = await resolveSettings(strapi);
      const lock = createDbJobLock(strapi, {
        ownerId,
        ttlMs: settings.lockTtlMs,
        heartbeatMs: settings.lockHeartbeatMs,
      });

      let detached = false;
      let keepLockOnDetach = false;
      const sleepers = new Set<() => void>();
      const abortSleep = () => {
        for (const wake of [...sleepers]) wake();
        sleepers.clear();
      };

      const guardedStore: JobStore = {
        loadItems: (id) => store.loadItems(id),
        saveItem: (id, item) => store.saveItem(id, item),
        saveJob: async (id, state) => {
          if (detached) return;
          await store.saveJob(id, state);
        },
      };

      const guardedLock: JobLock = {
        acquire: () => lock.acquire(),
        release: async () => {
          if (keepLockOnDetach) {
            lock.stopHeartbeat();
            return;
          }
          await lock.release();
        },
      };

      const runner = createJobRunner({
        jobId: String(job.id),
        store: guardedStore,
        lock: guardedLock,
        clock: {
          sleep: (ms) =>
            ms <= 0 || detached
              ? Promise.resolve()
              : new Promise<void>((resolve) => {
                  const finish = () => {
                    clearTimeout(t);
                    sleepers.delete(finish);
                    resolve();
                  };
                  const t = setTimeout(finish, ms);
                  t.unref?.();
                  sleepers.add(finish);
                }),
        },
        memory: { read: () => readHeap(strapi) },
        processItem: (item: JobItem) => migrateFile(strapi, Number(item.id), job.id),
        concurrency: settings.concurrency,
        delayBetweenFilesMs: settings.delayBetweenFilesMs,
        heapPauseRatio: settings.heapPauseRatio,
        heapResumeRatio: settings.heapResumeRatio,
        heapPollMs: settings.heapPollMs,
      });

      let runOutcome: string | undefined;
      const done = runner
        .run()
        .then((res) => {
          runOutcome = res;
        })
        .catch((err: Error) => {
          if (!detached) strapi.log.error(`[webpify] job ${job.id} crashed: ${err.message}`);
        })
        .finally(() => {
          abortSleep();
          if (active?.jobId === job.id) active = null;
          if (stopped) return;
          if (runOutcome === 'queued') {
            scheduleRetry(settings.lockRetryMs);
          } else {
            void drain();
          }
        });

      active = {
        jobId: job.id,
        runner,
        lock,
        abortSleep,
        detach: (releaseLock) => {
          detached = true;
          keepLockOnDetach = !releaseLock;
          if (!releaseLock) lock.stopHeartbeat();
          runner.cancel();
          abortSleep();
        },
        done,
      };
    } finally {
      draining = false;
    }
  };

  const view = async (jobId: number) => {
    const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
    if (!job) return null;
    const rows = await strapi.db.query(ITEM_UID).findMany({ where: { jobId }, orderBy: { id: 'asc' } });
    const fileIds = rows.map((r: any) => r.fileId);
    const files = fileIds.length
      ? await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: fileIds } }, select: ['id', 'name'] })
      : [];
    const names = new Map<number, string>(files.map((f: any) => [f.id, f.name]));
    const counts = { total: rows.length, pending: 0, done: 0, skipped: 0, failed: 0 };
    for (const r of rows) counts[r.status as 'pending' | 'done' | 'skipped' | 'failed']++;
    return {
      id: job.id,
      status: job.status,
      pauseReason: job.pauseReason ?? undefined,
      counts,
      items: rows.map((r: any) => ({
        fileId: r.fileId,
        fileName: names.get(r.fileId),
        status: r.status,
        reason: r.reason ?? undefined,
      })),
    };
  };

  return {
    ownerId,
    async start(request) {
      const ids = request.all
        ? await allCandidateIds(strapi, request.filter ?? {})
        : [...new Set(request.fileIds ?? [])];
      const job = await strapi.db.query(JOB_UID).create({ data: { status: 'queued', params: request } });
      for (const fileId of ids) {
        await strapi.db.query(ITEM_UID).create({ data: { jobId: job.id, fileId, status: 'pending' } });
      }
      void drain();
      return job.id;
    },
    async list(limit = 10) {
      const rows = await strapi.db.query(JOB_UID).findMany({ orderBy: { id: 'desc' }, limit });
      const views = await Promise.all(rows.map((r: any) => view(r.id)));
      return views.filter((v): v is NonNullable<typeof v> => v !== null);
    },
    view,
    async pause(jobId) {
      const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
      if (!job) return null;
      if (job.status === 'completed' || job.status === 'cancelled') return view(jobId);
      if (active?.jobId === jobId) {
        active.runner.pause();
        await store.saveJob(String(jobId), { status: 'paused', pauseReason: 'user' });
      } else if (job.status === 'queued' || job.status === 'running') {
        await store.saveJob(String(jobId), { status: 'paused', pauseReason: 'user' });
      }
      return view(jobId);
    },
    async resume(jobId) {
      const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
      if (!job) return null;
      if (job.status === 'completed' || job.status === 'cancelled') return view(jobId);
      if (active?.jobId === jobId) {
        active.runner.resume();
        if (job.status === 'paused') await store.saveJob(String(jobId), { status: 'running' });
      } else if (job.status === 'paused') {
        await store.saveJob(String(jobId), { status: 'queued' });
        void drain();
      }
      return view(jobId);
    },
    async cancel(jobId) {
      const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
      if (!job) return null;
      if (job.status === 'completed' || job.status === 'cancelled') return view(jobId);
      if (active?.jobId === jobId) {
        active.runner.cancel();
        active.abortSleep();
        await store.saveJob(String(jobId), { status: 'cancelled' });
      } else {
        await store.saveJob(String(jobId), { status: 'cancelled' });
      }
      return view(jobId);
    },
    async recover() {
      if (stopped) return;
      await drain();
    },
    async shutdown(shutdownOpts = {}) {
      const releaseLock = shutdownOpts.releaseLock ?? true;
      stopped = true;
      clearRetry();
      const current = active;
      if (current) {
        current.detach(releaseLock);
        await current.done;
      }
    },
    runner: (jobId) => (active?.jobId === jobId ? active.runner : undefined),
  };
}
