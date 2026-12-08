import crypto from 'node:crypto';
import v8 from 'node:v8';
import {
  createJobRunner,
  type JobItem,
  type JobRunner,
  type JobState,
  type JobStore,
  type MemoryProbe,
} from '@strapi-plugin-webpify/core';
import { FILE_UID, JOB_ITEM_UID, JOB_UID, LOCK_UID, PAIR_UID } from './content-types';
import { createDbLock } from './lock';
import { migrateFile } from './migrate';
import { resolveSettings } from './settings';

interface PodRuntime {
  owner: string;
  runners: Map<number, JobRunner>;
  activeLocks: Set<{ stopHeartbeat(): void }>;
  lastOwnerByJob: Map<number, string>;
  busy: boolean;
  pollTimer: ReturnType<typeof setInterval> | null;
  kickTimer: ReturnType<typeof setTimeout> | null;
  shuttingDown: boolean;
}

const runtimes = new WeakMap<object, PodRuntime>();

function runtimeOf(strapi: any): PodRuntime {
  let rt = runtimes.get(strapi);
  if (!rt) {
    rt = {
      owner: crypto.randomUUID(),
      runners: new Map(),
      activeLocks: new Set(),
      lastOwnerByJob: new Map(),
      busy: false,
      pollTimer: null,
      kickTimer: null,
      shuttingDown: false,
    };
    runtimes.set(strapi, rt);
  }
  return rt;
}

const FINAL_STATUSES = new Set(['completed', 'cancelled']);

/**
 * Persistence seam for the core runner: job state and per-file items live in
 * the plugin's own tables, so a job survives a restart (#16 resumes from it).
 * An item's id is the file id.
 */
export function createJobStore(strapi: any, isShuttingDown: () => boolean = () => false): JobStore {
  return {
    async loadItems(jobId) {
      if (isShuttingDown()) return [];
      const rows = await strapi.db
        .query(JOB_ITEM_UID)
        .findMany({ where: { jobId: Number(jobId) }, orderBy: { id: 'asc' } });
      return rows.map((r: any) => ({
        id: String(r.fileId),
        status: r.status,
        ...(r.reason ? { reason: r.reason } : {}),
      }));
    },
    async saveItem(jobId, item: JobItem) {
      if (isShuttingDown()) return;
      if (item.status === 'failed') strapi.log.warn(`[webpify] job ${jobId} file ${item.id} failed: ${item.reason}`);
      try {
        await strapi.db.query(JOB_ITEM_UID).update({
          where: { jobId: Number(jobId), fileId: Number(item.id) },
          data: { status: item.status, reason: item.reason ?? null },
        });
      } catch (err) {
        if (!isShuttingDown()) throw err;
      }
    },
    async saveJob(jobId, state: JobState) {
      if (isShuttingDown()) return;
      try {
        await strapi.db.query(JOB_UID).update({
          where: { id: Number(jobId) },
          data: { status: state.status, pauseReason: state.pauseReason ?? null },
        });
      } catch (err) {
        if (!isShuttingDown()) throw err;
      }
    },
  };
}

function createMemoryProbe(strapi: any): MemoryProbe {
  return {
    read() {
      const probe = strapi.config.get('plugin.webpify.memoryProbe');
      const reading = typeof probe === 'function' ? probe() : undefined;
      if (reading && typeof reading.used === 'number' && typeof reading.limit === 'number' && reading.limit > 0) {
        return reading;
      }
      return {
        used: process.memoryUsage().heapUsed,
        limit: v8.getHeapStatistics().heap_size_limit,
      };
    },
  };
}

export const runnerFor = (strapi: any, jobId: number) => runtimeOf(strapi).runners.get(jobId);

/** Creates the job + items and kicks the local poller to pick it up. Returns the job row. */
export async function startJob(strapi: any, fileIds: number[], options: Record<string, unknown> = {}) {
  const job = await strapi.db.query(JOB_UID).create({ data: { status: 'queued', params: options } });
  for (const fileId of fileIds) {
    await strapi.db.query(JOB_ITEM_UID).create({ data: { jobId: job.id, fileId, status: 'pending' } });
  }
  kickPoller(strapi);
  return job;
}

/** Finds the oldest unfinished job that is eligible to run (not user-paused). */
async function findNextRunnableJob(strapi: any): Promise<{ id: number } | null> {
  const jobs = await strapi.db.query(JOB_UID).findMany({
    where: { status: { $in: ['queued', 'running', 'paused'] } },
    orderBy: { id: 'asc' },
  });
  for (const j of jobs) {
    if (j.status === 'paused' && j.pauseReason === 'user') continue;
    return j;
  }
  return null;
}

async function runJob(strapi: any, jobId: number): Promise<void> {
  const rt = runtimeOf(strapi);
  if (rt.shuttingDown) return;

  const settings = await resolveSettings(strapi);

  const lock = createDbLock(strapi, {
    owner: rt.owner,
    jobId,
    ttlMs: settings.lockTtlMs,
    heartbeatMs: settings.lockHeartbeatMs,
    isShuttingDown: () => rt.shuttingDown,
  });

  const runner = createJobRunner({
    jobId: String(jobId),
    store: createJobStore(strapi, () => rt.shuttingDown),
    lock: {
      acquire: async () => {
        const acquired = await lock.acquire();
        if (acquired) rt.lastOwnerByJob.set(jobId, rt.owner);
        return acquired;
      },
      release: () => lock.release(),
    },
    clock: {
      sleep: (ms) =>
        rt.shuttingDown || ms <= 0
          ? Promise.resolve()
          : new Promise((resolve) => {
              const t = setTimeout(resolve, ms);
              t.unref?.();
            }),
    },
    memory: createMemoryProbe(strapi),
    concurrency: settings.concurrency,
    delayBetweenFilesMs: settings.delayBetweenFilesMs,
    heapPauseRatio: settings.heapPauseRatio,
    heapResumeRatio: settings.heapResumeRatio,
    heapPollMs: settings.heapPollMs,
    processItem: async (item) => {
      if (rt.shuttingDown) throw new Error('shutting down');
      const fileId = Number(item.id);
      // Guard against a crash between creating the Pair and marking the job item done.
      const existing = await strapi.db.query(PAIR_UID).findOne({ where: { originalId: fileId, jobId } });
      if (existing) return { status: 'done' };
      return migrateFile(strapi, fileId, jobId);
    },
  });

  rt.runners.set(jobId, runner);
  rt.activeLocks.add(lock);
  try {
    await runner.run();
  } catch (err) {
    if (!rt.shuttingDown) {
      strapi.log.error(`[webpify] job ${jobId} crashed: ${err instanceof Error ? err.message : err}`);
    }
  } finally {
    lock.stopHeartbeat();
    rt.activeLocks.delete(lock);
    rt.runners.delete(jobId);
  }
}

async function pollOnce(strapi: any): Promise<void> {
  const rt = runtimeOf(strapi);
  if (rt.shuttingDown || rt.busy) return;
  rt.busy = true;
  try {
    while (!rt.shuttingDown) {
      const next = await findNextRunnableJob(strapi);
      if (!next) break;
      await runJob(strapi, next.id);
      // If we failed to acquire the lock (another pod owns it), wait for the next poll tick.
      const after = await strapi.db.query(JOB_UID).findOne({ where: { id: next.id } });
      if (!after || !FINAL_STATUSES.has(after.status)) {
        // Either lock wasn't acquired or we are shutting down; don't spin tightly.
        break;
      }
    }
  } catch (err) {
    if (!rt.shuttingDown) {
      strapi.log.error(`[webpify] job poller error: ${err instanceof Error ? err.message : err}`);
    }
  } finally {
    rt.busy = false;
  }
}

export function kickPoller(strapi: any): void {
  const rt = runtimeOf(strapi);
  if (rt.shuttingDown || rt.kickTimer) return;
  rt.kickTimer = setTimeout(() => {
    rt.kickTimer = null;
    void pollOnce(strapi);
  }, 0);
  rt.kickTimer.unref?.();
}

export async function startJobPoller(strapi: any): Promise<void> {
  const rt = runtimeOf(strapi);
  if (rt.shuttingDown || rt.pollTimer) return;
  const settings = await resolveSettings(strapi);
  rt.pollTimer = setInterval(() => {
    void pollOnce(strapi);
  }, Math.max(50, settings.jobPollMs));
  rt.pollTimer.unref?.();
  kickPoller(strapi);
}

export function stopJobPoller(strapi: any): void {
  const rt = runtimeOf(strapi);
  rt.shuttingDown = true;
  if (rt.pollTimer) {
    clearInterval(rt.pollTimer);
    rt.pollTimer = null;
  }
  if (rt.kickTimer) {
    clearTimeout(rt.kickTimer);
    rt.kickTimer = null;
  }
  for (const lock of rt.activeLocks) lock.stopHeartbeat();
  // Wake any paused runners so they exit cleanly without writing to DB (store is a no-op on shutdown).
  for (const runner of rt.runners.values()) runner.cancel();
}

export type JobAction = 'pause' | 'resume' | 'cancel';

export async function controlJob(
  strapi: any,
  jobId: number,
  action: JobAction,
): Promise<{ status: 200; data: NonNullable<Awaited<ReturnType<typeof jobView>>> } | { status: 404 | 409; message: string }> {
  const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
  if (!job) return { status: 404, message: 'Job not found' };
  if (FINAL_STATUSES.has(job.status)) {
    return { status: 409, message: `Job is already ${job.status}` };
  }

  const rt = runtimeOf(strapi);
  const runner = rt.runners.get(jobId);

  if (action === 'pause') {
    if (runner) {
      runner.pause();
    } else {
      await strapi.db.query(JOB_UID).update({ where: { id: jobId }, data: { status: 'paused', pauseReason: 'user' } });
    }
  } else if (action === 'resume') {
    if (runner) {
      runner.resume();
    } else {
      await strapi.db.query(JOB_UID).update({ where: { id: jobId }, data: { status: 'queued', pauseReason: null } });
      kickPoller(strapi);
    }
  } else if (action === 'cancel') {
    if (runner) {
      runner.cancel();
    } else {
      await strapi.db.query(JOB_UID).update({ where: { id: jobId }, data: { status: 'cancelled', pauseReason: null } });
    }
  }

  const view = await jobView(strapi, jobId);
  return { status: 200, data: view! };
}

export async function listJobs(strapi: any, limit = 10) {
  const rows = await strapi.db.query(JOB_UID).findMany({ orderBy: { id: 'desc' }, limit });
  const views = await Promise.all(rows.map((r: any) => jobView(strapi, r.id)));
  return views.filter((v): v is NonNullable<typeof v> => v !== null);
}

export async function jobView(strapi: any, jobId: number) {
  const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
  if (!job) return null;
  const rawItems: any[] = await strapi.db
    .query(JOB_ITEM_UID)
    .findMany({ where: { jobId }, orderBy: { id: 'asc' } });
  const fileIds = rawItems.map((r) => r.fileId);
  const files: any[] = fileIds.length
    ? await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: fileIds } } })
    : [];
  const nameById = new Map<number, string>(files.map((f) => [f.id, f.name]));

  const items = rawItems.map((r) => ({
    fileId: r.fileId as number,
    fileName: nameById.get(r.fileId) ?? null,
    status: r.status as string,
    reason: (r.reason ?? null) as string | null,
  }));
  const counts = { total: items.length, pending: 0, done: 0, skipped: 0, failed: 0 };
  for (const i of items) (counts as any)[i.status] += 1;
  const lock = FINAL_STATUSES.has(job.status)
    ? null
    : await strapi.db.query(LOCK_UID).findOne({ where: { name: 'bulk-job' } });
  const owner = (lock?.ownerId ?? runtimeOf(strapi).lastOwnerByJob.get(jobId) ?? null) as string | null;
  return {
    id: job.id as number,
    status: job.status as string,
    pauseReason: (job.pauseReason ?? null) as string | null,
    owner,
    counts,
    items,
  };
}
