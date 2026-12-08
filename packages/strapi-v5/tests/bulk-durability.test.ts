import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, PLUGIN_DIR, type FileRecord, type TestApp } from './helpers/app';
import { makePng } from './helpers/images';

const require = createRequire(path.join(PLUGIN_DIR, 'package.json'));
const createPeerBulk = (strapi: any) => require(path.join(PLUGIN_DIR, 'dist/server/index.js')).default.services.bulk({ strapi });

async function pollUntil<T>(fn: () => Promise<T>, pred: (v: T) => boolean, timeoutMs = 15_000, intervalMs = 40): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  while (Date.now() < deadline) {
    last = await fn();
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`pollUntil timed out; last value: ${JSON.stringify(last!)}`);
}

describe('bulk conversion durability', () => {
  let app: TestApp;

  const uploadMany = async (prefix: string, count: number): Promise<FileRecord[]> => {
    const png = await makePng(200, 200);
    const out: FileRecord[] = [];
    for (let i = 0; i < count; i++) {
      const res = await app.admin.upload({ buffer: png, filename: `${prefix}-${i}.png`, contentType: 'image/png' });
      expect(res.status).toBe(201);
      out.push(res.body[0] as FileRecord);
    }
    return out;
  };

  const getJob = async (id: number) => (await app.admin.get(`/webpify/jobs/${id}`)).body.data;
  const pairsFor = (originalIds: number[]) =>
    app.strapi.db.query('plugin::webpify.pair').findMany({ where: { originalId: { $in: originalIds } } });

  beforeAll(async () => {
    app = await bootApp({
      webpify: {
        convertOnUpload: false,
        delayBetweenFilesMs: 120,
        heapPauseRatio: 0.7,
        heapResumeRatio: 0.5,
        heapPollMs: 40,
        lockTtlMs: 350,
        lockHeartbeatMs: 100,
        lockRetryMs: 60,
      },
    });
  });

  afterAll(async () => {
    await app?.destroy();
  });

  it('pauses, resumes, and cancels jobs via admin endpoints with RBAC', async () => {
    const files = await uploadMany('prc', 4);
    const ids = files.map((f) => f.id);

    const started = await app.admin.post('/webpify/jobs', { fileIds: ids });
    expect(started.status).toBe(202);
    const jobId = started.body.data.id;

    // Wait until at least one file finishes, then pause.
    await pollUntil(() => getJob(jobId), (j) => j.counts.done >= 1 && j.counts.pending >= 1);
    const paused = await app.admin.post(`/webpify/jobs/${jobId}/pause`);
    expect(paused.status).toBe(200);
    expect(paused.body.data.status).toBe('paused');
    expect(paused.body.data.pauseReason).toBe('user');

    // Wait briefly so any in-flight file settles, then confirm progress stops while paused.
    await new Promise((r) => setTimeout(r, 200));
    const snapshot = await getJob(jobId);
    expect(snapshot.status).toBe('paused');
    await new Promise((r) => setTimeout(r, 250));
    expect((await getJob(jobId)).counts.done).toBe(snapshot.counts.done);

    // Resume and wait for completion.
    const resumed = await app.admin.post(`/webpify/jobs/${jobId}/resume`);
    expect(resumed.status).toBe(200);
    const completed = await pollUntil(() => getJob(jobId), (j) => j.status === 'completed');
    expect(completed.counts).toMatchObject({ total: 4, done: 4, pending: 0, skipped: 0, failed: 0 });
    expect(await pairsFor(ids)).toHaveLength(4);

    // Cancel a second job midway and ensure remaining files stay unconverted.
    const files2 = await uploadMany('cancel', 4);
    const ids2 = files2.map((f) => f.id);
    const started2 = await app.admin.post('/webpify/jobs', { fileIds: ids2 });
    const jobId2 = started2.body.data.id;

    await pollUntil(() => getJob(jobId2), (j) => j.counts.done >= 1 && j.counts.pending >= 1);
    const cancelledRes = await app.admin.post(`/webpify/jobs/${jobId2}/cancel`);
    expect(cancelledRes.status).toBe(200);
    const cancelled = await pollUntil(() => getJob(jobId2), (j) => j.status === 'cancelled');
    expect(cancelled.counts.pending).toBeGreaterThan(0);
    expect((await pairsFor(ids2)).length).toBeLessThan(4);

    // RBAC & 404 checks.
    const readOnly = await app.createAdminClient([{ action: 'plugin::webpify.read' }]);
    expect((await readOnly.post(`/webpify/jobs/${jobId}/pause`)).status).toBe(403);
    expect((await readOnly.post(`/webpify/jobs/${jobId}/resume`)).status).toBe(403);
    expect((await readOnly.post(`/webpify/jobs/${jobId}/cancel`)).status).toBe(403);
    expect((await app.admin.post('/webpify/jobs/999999/pause')).status).toBe(404);
  });

  it('pauses when injected heap ratio exceeds heapPauseRatio and resumes below heapResumeRatio', async () => {
    const files = await uploadMany('heap', 3);
    const ids = files.map((f) => f.id);

    let heap = { used: 800, limit: 1000 }; // 0.8 >= 0.7
    app.strapi.config.set('plugin::webpify.memoryProbe', () => heap);
    try {
      const started = await app.admin.post('/webpify/jobs', { fileIds: ids });
      expect(started.status).toBe(202);
      const jobId = started.body.data.id;

      const heapPaused = await pollUntil(() => getJob(jobId), (j) => j.status === 'paused' && j.pauseReason === 'heap');
      expect(heapPaused.counts.done).toBe(0);

      // Hysteresis: dropping to 0.6 (still >= heapResumeRatio 0.5) must stay paused.
      heap = { used: 600, limit: 1000 };
      await new Promise((r) => setTimeout(r, 140));
      const stillPaused = await getJob(jobId);
      expect(stillPaused.status).toBe('paused');
      expect(stillPaused.pauseReason).toBe('heap');
      expect(stillPaused.counts.done).toBe(0);

      // Dropping below heapResumeRatio (0.4 < 0.5) resumes and completes.
      heap = { used: 400, limit: 1000 };
      const completed = await pollUntil(() => getJob(jobId), (j) => j.status === 'completed');
      expect(completed.counts).toMatchObject({ total: 3, done: 3, pending: 0, failed: 0 });
      expect(await pairsFor(ids)).toHaveLength(3);
    } finally {
      app.strapi.config.set('plugin::webpify.memoryProbe', undefined);
    }
  });

  it('allows only one instance to run a job and lets another take over after heartbeat TTL expiry', async () => {
    // 1. Two instances sharing the same DB: only one runs the job.
    const files1 = await uploadMany('excl', 3);
    const ids1 = files1.map((f) => f.id);
    const pod2 = createPeerBulk(app.strapi);
    try {
      const started = await app.admin.post('/webpify/jobs', { fileIds: ids1 });
      const jobId = started.body.data.id;
      // Wait for pod 1 to acquire lock and start running, then ask pod 2 to recover.
      await pollUntil(() => getJob(jobId), (j) => j.status === 'running' || j.status === 'completed');
      await pod2.recover();

      const completed = await pollUntil(() => getJob(jobId), (j) => j.status === 'completed');
      expect(completed.counts).toMatchObject({ total: 3, done: 3, pending: 0, failed: 0 });
      // Every original has exactly one Pair (no duplicate conversions).
      expect(await pairsFor(ids1)).toHaveLength(3);
    } finally {
      await pod2.shutdown();
    }

    // 2. Heartbeat expiry takeover: podA crashes without releasing lock -> pod 1 takes over after TTL.
    const files2 = await uploadMany('takeover', 4);
    const ids2 = files2.map((f) => f.id);
    const podA = createPeerBulk(app.strapi);
    const jobId2 = await podA.start({ fileIds: ids2 });

    // Wait until podA has processed at least 1 file and still has pending work.
    await pollUntil(() => getJob(jobId2), (j) => j.counts.done >= 1 && j.counts.pending >= 1);

    // Crash podA: stop its runner and heartbeat WITHOUT releasing the DB lock row.
    await podA.shutdown({ releaseLock: false });
    const lockRow = await app.strapi.db.query('plugin::webpify.lock').findOne({ where: { name: 'bulk-conversion' } });
    expect(lockRow?.ownerId).toBe(podA.ownerId);

    // Ask the live Strapi instance (pod 1) to recover; it must wait for TTL expiry, then take over and finish.
    void app.strapi.plugin('webpify').service('bulk').recover();
    const completed2 = await pollUntil(() => getJob(jobId2), (j) => j.status === 'completed', 10_000);
    expect(completed2.counts).toMatchObject({ total: 4, done: 4, pending: 0, failed: 0 });
    expect(await pairsFor(ids2)).toHaveLength(4);
  });
});

describe('bulk job restart recovery', () => {
  it('resumes an unfinished job on Strapi restart without creating duplicate WebP copies', async () => {
    const app1 = await bootApp({
      keepRoot: true,
      webpify: {
        convertOnUpload: false,
        delayBetweenFilesMs: 200,
        lockTtlMs: 2000,
        lockHeartbeatMs: 500,
        lockRetryMs: 80,
      },
    });
    const rootDir = app1.rootDir;
    let app2: TestApp | undefined;
    try {
      const png = await makePng(200, 200);
      const ids: number[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await app1.admin.upload({ buffer: png, filename: `restart-${i}.png`, contentType: 'image/png' });
        expect(res.status).toBe(201);
        ids.push(res.body[0].id);
      }

      const started = await app1.admin.post('/webpify/jobs', { fileIds: ids });
      expect(started.status).toBe(202);
      const jobId = started.body.data.id;

      // Wait until at least 1 item is done and at least 1 is still pending, then shut down Strapi #1.
      await pollUntil(
        async () => (await app1.admin.get(`/webpify/jobs/${jobId}`)).body.data,
        (j) => j.counts.done >= 1 && j.counts.pending >= 1,
      );
      await app1.destroy();

      // Boot Strapi #2 against the exact same SQLite DB and uploads folder.
      app2 = await bootApp({
        rootDir,
        keepRoot: false,
        webpify: {
          convertOnUpload: false,
          delayBetweenFilesMs: 0,
          lockTtlMs: 2000,
          lockHeartbeatMs: 500,
          lockRetryMs: 80,
        },
      });

      // Without starting any new job, Strapi #2's bootstrap must resume and finish the job.
      const completed = await pollUntil(
        async () => (await app2!.admin.get(`/webpify/jobs/${jobId}`)).body.data,
        (j) => j.status === 'completed',
      );
      expect(completed.counts).toMatchObject({ total: 4, done: 4, pending: 0, skipped: 0, failed: 0 });

      // Zero duplicate WebP copies: 4 originals + 4 WebP copies = 8 files, 4 pairs.
      const pairs = await app2.strapi.db.query('plugin::webpify.pair').findMany({ where: { originalId: { $in: ids } } });
      expect(pairs).toHaveLength(4);
      const files = await app2.files();
      expect(files).toHaveLength(8);
      expect(files.filter((f) => f.mime === 'image/webp')).toHaveLength(4);
    } finally {
      if (app2) await app2.destroy();
    }
  });
});
