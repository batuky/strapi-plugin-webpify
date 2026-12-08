import v8 from 'node:v8';
import {
  createJobRunner,
  type JobItem,
  type JobLock,
  type JobRunner,
  type JobState,
  type JobStore,
} from '@strapi-plugin-webpify/core';
import { JOB_ITEM_UID, JOB_UID } from './content-types';
import { migrateFile } from './migrate';
import { resolveSettings } from './settings';

/**
 * Persistence seam for the core runner: job state and per-file items live in
 * the plugin's own tables, so a job survives a restart (#16 resumes from it).
 * An item's id is the file id.
 */
export function createJobStore(strapi: any): JobStore {
  return {
    async loadItems(jobId) {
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
      if (item.status === 'failed') strapi.log.warn(`[webpify] job ${jobId} file ${item.id} failed: ${item.reason}`);
      await strapi.db.query(JOB_ITEM_UID).update({
        where: { jobId: Number(jobId), fileId: Number(item.id) },
        data: { status: item.status, reason: item.reason ?? null },
      });
    },
    async saveJob(jobId, state: JobState) {
      await strapi.db.query(JOB_UID).update({
        where: { id: Number(jobId) },
        data: { status: state.status, pauseReason: state.pauseReason ?? null },
      });
    },
  };
}

/** Jobs run one at a time per process; the cross-instance lock arrives with #16. */
function createProcessLock(): JobLock {
  return {
    acquire: async () => true,
    release: async () => {},
  };
}

const runners = new Map<number, JobRunner>();
let queue: Promise<unknown> = Promise.resolve();

export const runnerFor = (jobId: number) => runners.get(jobId);

/** Creates the job + items and starts it in the background. Returns the job row. */
export async function startJob(strapi: any, fileIds: number[], options: Record<string, unknown> = {}) {
  const job = await strapi.db.query(JOB_UID).create({ data: { status: 'queued', options } });
  for (const fileId of fileIds) {
    await strapi.db.query(JOB_ITEM_UID).create({ data: { jobId: job.id, fileId, status: 'pending' } });
  }
  schedule(strapi, job.id);
  return job;
}

/** Queues a job's run behind any job already running in this process. */
export function schedule(strapi: any, jobId: number): void {
  queue = queue.then(async () => {
    const settings = await resolveSettings(strapi);
    const runner = createJobRunner({
      jobId: String(jobId),
      store: createJobStore(strapi),
      lock: createProcessLock(),
      clock: { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
      memory: {
        read: () => ({
          used: process.memoryUsage().heapUsed,
          limit: v8.getHeapStatistics().heap_size_limit,
        }),
      },
      delayBetweenFilesMs: settings.jobDelayMs,
      processItem: (item) => migrateFile(strapi, Number(item.id), jobId),
    });
    runners.set(jobId, runner);
    try {
      await runner.run();
    } catch (err) {
      strapi.log.error(`[webpify] job ${jobId} crashed: ${err instanceof Error ? err.message : err}`);
    } finally {
      runners.delete(jobId);
    }
  });
}

export async function jobView(strapi: any, jobId: number) {
  const job = await strapi.db.query(JOB_UID).findOne({ where: { id: jobId } });
  if (!job) return null;
  const items: Array<{ fileId: number; status: string; reason: string | null }> = (
    await strapi.db.query(JOB_ITEM_UID).findMany({ where: { jobId }, orderBy: { id: 'asc' } })
  ).map((r: any) => ({ fileId: r.fileId, status: r.status, reason: r.reason ?? null }));
  const counts = { total: items.length, pending: 0, done: 0, skipped: 0, failed: 0 };
  for (const i of items) (counts as any)[i.status] += 1;
  return { id: job.id, status: job.status, pauseReason: job.pauseReason ?? null, counts, items };
}
