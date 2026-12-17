import knex, { type Knex } from 'knex';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createBulkConversionJob,
  createContentTypes,
  createLazyBulkConversionJob,
  DEFAULT_JOB_SETTINGS,
  DEFAULT_JOB_TABLES,
  ensurePairUniqueIndex,
  extractJobConversionOptions,
  JOB_ITEM_UID,
  JOB_UID,
  LOCK_UID,
  mergeConversionOptions,
  normalizeMemoryProbe,
  PAIR_UID,
  resolveBulkJobTables,
  validateConversionOptions,
  type BulkConversionJob,
  type BulkConversionJobOptions,
  type ContentTypeSchema,
  type ItemOutcome,
  type JobClock,
  type JobView,
} from '../src/index';

const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

async function createTablesFromSchemas(db: Knex): Promise<void> {
  const types = createContentTypes();
  for (const def of Object.values(types)) {
    const schema: ContentTypeSchema = def.schema;
    await db.schema.createTable(schema.collectionName, (t) => {
      t.increments('id').primary();
      for (const [attrName, attr] of Object.entries(schema.attributes)) {
        const colName = toSnake(attrName);
        let col: Knex.ColumnBuilder;
        switch (attr.type) {
          case 'integer':
            col = t.integer(colName);
            break;
          case 'biginteger':
            col = t.bigInteger(colName);
            break;
          case 'string':
            col = t.string(colName);
            break;
          case 'text':
            col = t.text(colName);
            break;
          case 'json':
            col = t.json(colName);
            break;
        }
        if (attr.default !== undefined) col.defaultTo(attr.default);
        if (attr.unique) col.unique();
      }
    });
  }
}

interface ScheduledTimer {
  id: number;
  at: number;
  interval?: number;
  fn: () => void;
  cancelled: boolean;
}

class FakeClock implements JobClock {
  private currentTime = 1_000_000;
  private nextId = 1;
  private timers: ScheduledTimer[] = [];

  now(): number {
    return this.currentTime;
  }

  sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.setTimeout(resolve, ms);
    });
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const timer: ScheduledTimer = {
      id: this.nextId++,
      at: this.currentTime + Math.max(0, ms),
      fn,
      cancelled: false,
    };
    this.timers.push(timer);
    return timer.id;
  }

  clearTimeout(handle: unknown): void {
    const t = this.timers.find((x) => x.id === handle);
    if (t) t.cancelled = true;
  }

  setInterval(fn: () => void, ms: number): unknown {
    const interval = Math.max(1, ms);
    const timer: ScheduledTimer = {
      id: this.nextId++,
      at: this.currentTime + interval,
      interval,
      fn,
      cancelled: false,
    };
    this.timers.push(timer);
    return timer.id;
  }

  clearInterval(handle: unknown): void {
    this.clearTimeout(handle);
  }

  pendingTimers(): number {
    return this.timers.filter((t) => !t.cancelled).length;
  }

  async flushMicrotasks(turns = 12): Promise<void> {
    for (let i = 0; i < turns; i++) {
      await Promise.resolve();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (let i = 0; i < turns; i++) {
      await Promise.resolve();
    }
  }

  async advance(ms: number): Promise<void> {
    const target = this.currentTime + ms;
    while (true) {
      await this.flushMicrotasks();
      const due = this.timers
        .filter((t) => !t.cancelled && t.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id);
      const next = due[0];
      if (!next) break;
      this.currentTime = next.at;
      if (next.interval !== undefined) {
        next.at += next.interval;
      } else {
        next.cancelled = true;
      }
      next.fn();
    }
    this.currentTime = target;
    await this.flushMicrotasks();
  }
}

async function waitForView(
  job: BulkConversionJob,
  jobId: number,
  clock: FakeClock,
  pred: (v: JobView) => boolean,
  stepMs = 10,
  maxSteps = 200,
): Promise<JobView> {
  for (let i = 0; i < maxSteps; i++) {
    await clock.flushMicrotasks();
    const v = await job.view(jobId);
    if (v && pred(v)) return v;
    await clock.advance(stepMs);
  }
  const last = await job.view(jobId);
  throw new Error(`waitForView timed out; last view: ${JSON.stringify(last)}`);
}

describe('Bulk conversion job module', () => {
  const openDbs: Knex[] = [];
  const openJobs: BulkConversionJob[] = [];

  afterEach(async () => {
    for (const j of openJobs.splice(0)) {
      await j.stop();
    }
    for (const db of openDbs.splice(0)) {
      await db.destroy();
    }
  });

  async function setup(overrides: Partial<BulkConversionJobOptions> = {}) {
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    openDbs.push(db);
    await createTablesFromSchemas(db);

    const clock = new FakeClock();
    const processed: number[] = [];
    const memory = { read: () => ({ used: 10, limit: 100 }) };

    const makeJob = (extra: Partial<BulkConversionJobOptions> = {}) => {
      const instance = createBulkConversionJob({
        knex: db,
        tables: DEFAULT_JOB_TABLES,
        isCandidate: () => true,
        processItem: async (fileId): Promise<ItemOutcome> => {
          processed.push(fileId);
          return { status: 'done' };
        },
        settings: { delayBetweenFilesMs: 0 },
        clock,
        memoryProbe: memory,
        ...overrides,
        ...extra,
      });
      openJobs.push(instance);
      return instance;
    };

    const job = makeJob();
    return { db, clock, processed, job, makeJob };
  }

  it('has default lock timings of 30s TTL, 10s heartbeat, and 15s retry', () => {
    expect(DEFAULT_JOB_SETTINGS.lockTtlMs).toBe(30_000);
    expect(DEFAULT_JOB_SETTINGS.lockHeartbeatMs).toBe(10_000);
    expect(DEFAULT_JOB_SETTINGS.lockRetryMs).toBe(15_000);
  });

  it('happy path: creates a job, processes all items, completes, and exposes view/list', async () => {
    const { clock, processed, job } = await setup();

    const jobId = await job.create([10, 20, 30], { source: 'test' });
    const completed = await waitForView(job, jobId, clock, (v) => v.status === 'completed');

    expect(processed).toEqual([10, 20, 30]);
    expect(completed).toEqual({
      id: jobId,
      status: 'completed',
      params: { source: 'test' },
      counts: { total: 3, pending: 0, done: 3, skipped: 0, failed: 0 },
      items: [
        { fileId: 10, status: 'done' },
        { fileId: 20, status: 'done' },
        { fileId: 30, status: 'done' },
      ],
    });

    const listed = await job.list(10);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toEqual(completed);
    expect(await job.view(999999)).toBeNull();
  });

  it('marks throwing items failed with reason, records skipped items, and continues the job', async () => {
    const { clock, processed, job } = await setup({
      processItem: async (fileId) => {
        processed.push(fileId);
        if (fileId === 1) throw new Error('corrupt image');
        if (fileId === 2) return { status: 'skipped', reason: 'paired' };
        return { status: 'done' };
      },
    });

    const jobId = await job.create([1, 2, 3]);
    const completed = await waitForView(job, jobId, clock, (v) => v.status === 'completed');

    expect(processed).toEqual([1, 2, 3]);
    expect(completed.counts).toEqual({ total: 3, pending: 0, done: 1, skipped: 1, failed: 1 });
    expect(completed.items).toEqual([
      { fileId: 1, status: 'failed', reason: 'corrupt image' },
      { fileId: 2, status: 'skipped', reason: 'paired' },
      { fileId: 3, status: 'done' },
    ]);
  });

  it('create() excludes non-Candidates and deduplicates fileIds', async () => {
    const candidates = new Set([2, 4]);
    const { clock, processed, job } = await setup({
      isCandidate: async (fileId) => candidates.has(fileId),
    });

    const jobId = await job.create([1, 2, 3, 2, 4, 5]);
    const completed = await waitForView(job, jobId, clock, (v) => v.status === 'completed');

    expect(processed).toEqual([2, 4]);
    expect(completed.counts).toEqual({ total: 2, pending: 0, done: 2, skipped: 0, failed: 0 });
    expect(completed.items.map((i) => i.fileId)).toEqual([2, 4]);
  });

  it('pauses, resumes, and cancels an active job, and control() on a finished job returns the view unchanged', async () => {
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let continueFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      continueFirst = resolve;
    });

    const { clock, processed, job } = await setup({
      processItem: async (fileId) => {
        processed.push(fileId);
        if (fileId === 1) {
          releaseFirst();
          await firstGate;
        }
        return { status: 'done' };
      },
    });

    const jobId = await job.create([1, 2, 3]);
    await firstStarted;

    const paused = await job.control(jobId, 'pause');
    expect(paused?.status).toBe('paused');
    expect(paused?.pauseReason).toBe('user');

    continueFirst();
    await clock.advance(50);
    expect(processed).toEqual([1]);

    const resumed = await job.control(jobId, 'resume');
    expect(resumed?.status).toBe('running');

    const completed = await waitForView(job, jobId, clock, (v) => v.status === 'completed');
    expect(processed).toEqual([1, 2, 3]);

    // Control on completed job returns view unchanged.
    expect(await job.control(jobId, 'pause')).toEqual(completed);
    expect(await job.control(jobId, 'resume')).toEqual(completed);
    expect(await job.control(jobId, 'cancel')).toEqual(completed);
    expect(await job.control(999999, 'cancel')).toBeNull();

    // Cancel a second job midway and verify control on cancelled job returns view unchanged.
    let releaseSecond!: () => void;
    const secondStarted = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let continueSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      continueSecond = resolve;
    });
    const { clock: clock2, processed: processed2, job: job2 } = await setup({
      processItem: async (fileId) => {
        processed2.push(fileId);
        if (fileId === 10) {
          releaseSecond();
          await secondGate;
        }
        return { status: 'done' };
      },
    });

    const jobId2 = await job2.create([10, 20, 30]);
    await secondStarted;
    const cancelled = await job2.control(jobId2, 'cancel');
    expect(cancelled?.status).toBe('cancelled');
    continueSecond();
    await clock2.advance(50);

    const finalCancelled = (await job2.view(jobId2))!;
    expect(finalCancelled.status).toBe('cancelled');
    expect(finalCancelled.counts.done).toBe(1);
    expect(finalCancelled.counts.pending).toBe(2);
    expect(await job2.control(jobId2, 'resume')).toEqual(finalCancelled);
    expect(await job2.control(jobId2, 'pause')).toEqual(finalCancelled);
  });

  it('pauses on heap pressure and resumes below heapResumeRatio (with hysteresis)', async () => {
    let heap = { used: 80, limit: 100 }; // 0.8 >= 0.7
    const { clock, processed, job } = await setup({
      memoryProbe: { read: () => heap },
      settings: {
        delayBetweenFilesMs: 0,
        heapPauseRatio: 0.7,
        heapResumeRatio: 0.5,
        heapPollMs: 100,
      },
    });

    const jobId = await job.create([1, 2]);
    const heapPaused = await waitForView(
      job,
      jobId,
      clock,
      (v) => v.status === 'paused' && v.pauseReason === 'heap',
    );
    expect(heapPaused.counts.done).toBe(0);
    expect(processed).toEqual([]);

    // Hysteresis: 0.6 is below pauseRatio (0.7) but >= resumeRatio (0.5), must stay paused.
    heap = { used: 60, limit: 100 };
    await clock.advance(300);
    const stillPaused = (await job.view(jobId))!;
    expect(stillPaused.status).toBe('paused');
    expect(stillPaused.pauseReason).toBe('heap');
    expect(processed).toEqual([]);

    // Below resumeRatio (0.4 < 0.5): resumes and completes.
    heap = { used: 40, limit: 100 };
    const completed = await waitForView(job, jobId, clock, (v) => v.status === 'completed');
    expect(completed.counts).toEqual({ total: 2, pending: 0, done: 2, skipped: 0, failed: 0 });
    expect(processed).toEqual([1, 2]);
  });

  it('restart recovery resumes running jobs without reprocessing done items', async () => {
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let continueFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      continueFirst = resolve;
    });

    const { clock, processed, job: pod1, makeJob } = await setup({
      processItem: async (fileId) => {
        processed.push(fileId);
        if (fileId === 1) {
          releaseFirst();
          await firstGate;
        }
        return { status: 'done' };
      },
    });

    const jobId = await pod1.create([1, 2, 3]);
    await firstStarted;
    const stopping = pod1.stop();
    continueFirst();
    await stopping;

    const afterStop = (await pod1.view(jobId))!;
    expect(afterStop.status).toBe('running');
    expect(afterStop.counts).toEqual({ total: 3, pending: 2, done: 1, skipped: 0, failed: 0 });

    const pod2 = makeJob({
      processItem: async (fileId) => {
        processed.push(fileId);
        return { status: 'done' };
      },
    });
    await pod2.start();
    const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
    expect(completed.counts).toEqual({ total: 3, pending: 0, done: 3, skipped: 0, failed: 0 });
    expect(processed).toEqual([1, 2, 3]);
  });

  it('records run-time skip reasons (paired, not-candidate, missing) and completes', async () => {
    const { clock, job } = await setup({
      processItem: async (fileId) => {
        if (fileId === 1) return { status: 'skipped', reason: 'paired' };
        if (fileId === 2) return { status: 'skipped', reason: 'not-candidate' };
        return { status: 'skipped', reason: 'missing' };
      },
    });

    const jobId = await job.create([1, 2, 3]);
    const completed = await waitForView(job, jobId, clock, (v) => v.status === 'completed');

    expect(completed.counts).toEqual({ total: 3, pending: 0, done: 0, skipped: 3, failed: 0 });
    expect(completed.items).toEqual([
      { fileId: 1, status: 'skipped', reason: 'paired' },
      { fileId: 2, status: 'skipped', reason: 'not-candidate' },
      { fileId: 3, status: 'skipped', reason: 'missing' },
    ]);
  });

  it('uses event-driven scheduling with no idle polling and clears timers after completion', async () => {
    const { clock, processed, job } = await setup({
      settings: { delayBetweenFilesMs: 0, lockRetryMs: 15_000, lockHeartbeatMs: 10_000 },
    });

    await job.start();
    await clock.flushMicrotasks();
    expect(clock.pendingTimers()).toBe(0);

    await clock.advance(10 * DEFAULT_JOB_SETTINGS.lockRetryMs);
    expect(clock.pendingTimers()).toBe(0);
    expect(processed).toEqual([]);

    const jobId = await job.create([1, 2]);
    await waitForView(job, jobId, clock, (v) => v.status === 'completed');
    await clock.flushMicrotasks();
    expect(clock.pendingTimers()).toBe(0);
  });

  it('cancelling a user-paused active job ends cancelled and stop() resolves without hanging', async () => {
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let continueFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      continueFirst = resolve;
    });

    const { clock, processed, job } = await setup({
      processItem: async (fileId) => {
        processed.push(fileId);
        if (fileId === 1) {
          releaseFirst();
          await firstGate;
        }
        return { status: 'done' };
      },
    });

    const jobId = await job.create([1, 2, 3]);
    await firstStarted;
    await job.control(jobId, 'pause');
    continueFirst();
    await clock.advance(20);
    expect((await job.view(jobId))?.status).toBe('paused');

    const cancelled = await job.control(jobId, 'cancel');
    expect(cancelled?.status).toBe('cancelled');
    await clock.advance(20);

    const finalView = (await job.view(jobId))!;
    expect(finalView.status).toBe('cancelled');
    expect(finalView.counts).toEqual({ total: 3, pending: 2, done: 1, skipped: 0, failed: 0 });
    expect(processed).toEqual([1]);

    await job.stop();
  });

  it('does not start a runner if stop() lands while drain() is resolving settings', async () => {
    let resolveSettingsGate!: () => void;
    const settingsGate = new Promise<void>((resolve) => {
      resolveSettingsGate = resolve;
    });
    let settingsCalled!: () => void;
    const settingsStarted = new Promise<void>((resolve) => {
      settingsCalled = resolve;
    });

    const { clock, processed, job: pod1, makeJob } = await setup();
    await pod1.stop();
    const jobId = await pod1.create([1, 2]);
    expect((await pod1.view(jobId))?.status).toBe('queued');

    const pod2 = makeJob({
      settings: async () => {
        settingsCalled();
        await settingsGate;
        return { delayBetweenFilesMs: 0 };
      },
    });

    const starting = pod2.start();
    await settingsStarted;
    const stopping = pod2.stop();
    resolveSettingsGate();
    await Promise.all([starting, stopping]);
    await new Promise((r) => setTimeout(r, 30));

    expect(processed).toEqual([]);
    expect((await pod2.view(jobId))?.status).toBe('queued');
  });

  it('restart recovery resumes a queued job on its own', async () => {
    const { clock, processed, job: pod1, makeJob } = await setup();
    await pod1.stop();

    const jobId = await pod1.create([1, 2]);
    const beforeRestart = (await pod1.view(jobId))!;
    expect(beforeRestart.status).toBe('queued');
    expect(beforeRestart.counts).toEqual({ total: 2, pending: 2, done: 0, skipped: 0, failed: 0 });

    const pod2 = makeJob();
    await pod2.start();
    const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
    expect(completed.counts).toEqual({ total: 2, pending: 0, done: 2, skipped: 0, failed: 0 });
    expect(processed).toEqual([1, 2]);
  });

  it('restart recovery resumes a heap-paused job when heap drops', async () => {
    let heap = { used: 80, limit: 100 };
    const { clock, processed, job: pod1, makeJob } = await setup({
      memoryProbe: { read: () => heap },
      settings: { delayBetweenFilesMs: 0, heapPollMs: 100 },
    });

    const jobId = await pod1.create([1, 2]);
    await waitForView(pod1, jobId, clock, (v) => v.status === 'paused' && v.pauseReason === 'heap');
    await pod1.stop();

    const beforeRestart = (await pod1.view(jobId))!;
    expect(beforeRestart.status).toBe('paused');
    expect(beforeRestart.pauseReason).toBe('heap');
    expect(processed).toEqual([]);

    heap = { used: 20, limit: 100 };
    const pod2 = makeJob({
      memoryProbe: { read: () => heap },
      settings: { delayBetweenFilesMs: 0, heapPollMs: 100 },
    });
    await pod2.start();
    const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
    expect(completed.counts).toEqual({ total: 2, pending: 0, done: 2, skipped: 0, failed: 0 });
    expect(processed).toEqual([1, 2]);
  });

  it('restart recovery leaves a user-paused job paused until explicitly resumed', async () => {
    const { clock, processed, job: pod1, makeJob } = await setup();
    await pod1.stop();

    const jobId = await pod1.create([1, 2]);
    await pod1.control(jobId, 'pause');

    const beforeRestart = (await pod1.view(jobId))!;
    expect(beforeRestart.status).toBe('paused');
    expect(beforeRestart.pauseReason).toBe('user');

    const pod2 = makeJob();
    await pod2.start();
    await clock.advance(500);

    const stillPaused = (await pod2.view(jobId))!;
    expect(stillPaused.status).toBe('paused');
    expect(stillPaused.pauseReason).toBe('user');
    expect(processed).toEqual([]);

    await pod2.control(jobId, 'resume');
    const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
    expect(completed.counts).toEqual({ total: 2, pending: 0, done: 2, skipped: 0, failed: 0 });
    expect(processed).toEqual([1, 2]);
  });

  it('retries acquiring the lock every lockRetryMs when another pod holds it', async () => {
    let releasePod1!: () => void;
    const pod1Started = new Promise<void>((resolve) => {
      releasePod1 = resolve;
    });
    let continuePod1!: () => void;
    const pod1Gate = new Promise<void>((resolve) => {
      continuePod1 = resolve;
    });

    const { clock, processed, job: pod1, makeJob } = await setup({
      settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 15_000 },
      processItem: async (fileId) => {
        processed.push(fileId);
        if (fileId === 1) {
          releasePod1();
          await pod1Gate;
        }
        return { status: 'done' };
      },
    });

    const jobId = await pod1.create([1, 2]);
    await pod1Started;

    // pod2 starts while pod1 holds the lock: pod2 cannot acquire yet and schedules a retry.
    const pod2 = makeJob({
      settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 15_000 },
      processItem: async (fileId) => {
        processed.push(fileId);
        return { status: 'done' };
      },
    });
    await pod2.start();
    await clock.flushMicrotasks();

    // pod1 gracefully stops (releasing lock, leaving item 2 pending).
    const stopping = pod1.stop({ releaseLock: true });
    continuePod1();
    await stopping;

    // Before lockRetryMs elapses, item 2 is still pending.
    await clock.advance(14_999);
    expect((await pod2.view(jobId))?.counts.pending).toBe(1);

    // At lockRetryMs (15s), pod2 retries, acquires the lock, and finishes item 2.
    await clock.advance(1);
    const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
    expect(completed.counts).toEqual({ total: 2, pending: 0, done: 2, skipped: 0, failed: 0 });
    expect(processed).toEqual([1, 2]);
  });

  describe('cross-pod coordination', () => {
    it('cancel from non-owning pod stops running pod within one file and never overwrites cancelled', async () => {
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let continueFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        continueFirst = resolve;
      });

      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        processItem: async (fileId) => {
          processed.push(fileId);
          if (fileId === 1) {
            releaseFirst();
            await firstGate;
          }
          return { status: 'done' };
        },
      });
      const pod2 = makeJob({ ownerId: 'pod-2' });

      const jobId = await pod1.create([1, 2, 3]);
      await firstStarted;

      // Non-owning pod2 cancels while pod1 is in-flight on item 1.
      const cancelledView = await pod2.control(jobId, 'cancel');
      expect(cancelledView?.status).toBe('cancelled');

      // Item 1 finishes; pod1 must NOT process items 2 or 3 and must NOT overwrite cancelled.
      continueFirst();
      await clock.flushMicrotasks(40);
      await clock.advance(100);

      const finalView = (await pod1.view(jobId))!;
      expect(finalView.status).toBe('cancelled');
      expect(finalView.counts).toEqual({ total: 3, pending: 2, done: 1, skipped: 0, failed: 0 });
      expect(processed).toEqual([1]);
      expect(clock.pendingTimers()).toBe(0);
    });

    it('cancel from non-owning pod on the last file never gets overwritten by completed', async () => {
      let releaseOnly!: () => void;
      const onlyStarted = new Promise<void>((resolve) => {
        releaseOnly = resolve;
      });
      let continueOnly!: () => void;
      const onlyGate = new Promise<void>((resolve) => {
        continueOnly = resolve;
      });

      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        processItem: async (fileId) => {
          processed.push(fileId);
          releaseOnly();
          await onlyGate;
          return { status: 'done' };
        },
      });
      const pod2 = makeJob({ ownerId: 'pod-2' });

      const jobId = await pod1.create([1]);
      await onlyStarted;

      await pod2.control(jobId, 'cancel');
      continueOnly();
      await clock.flushMicrotasks(40);
      await clock.advance(100);

      const finalView = (await pod1.view(jobId))!;
      expect(finalView.status).toBe('cancelled');
      expect(finalView.counts).toEqual({ total: 1, pending: 0, done: 1, skipped: 0, failed: 0 });
      expect(processed).toEqual([1]);
      expect(clock.pendingTimers()).toBe(0);
    });

    it('cancel from non-owning pod reaches a heap-paused running pod', async () => {
      const heap = { used: 80, limit: 100 };
      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        memoryProbe: { read: () => heap },
        settings: { delayBetweenFilesMs: 0, heapPollMs: 100 },
      });
      const pod2 = makeJob({
        ownerId: 'pod-2',
        memoryProbe: { read: () => heap },
        settings: { delayBetweenFilesMs: 0, heapPollMs: 100 },
      });

      const jobId = await pod1.create([1, 2]);
      await waitForView(pod1, jobId, clock, (v) => v.status === 'paused' && v.pauseReason === 'heap');

      await pod2.control(jobId, 'cancel');
      await clock.advance(200);

      const finalView = (await pod1.view(jobId))!;
      expect(finalView.status).toBe('cancelled');
      expect(finalView.counts).toEqual({ total: 2, pending: 2, done: 0, skipped: 0, failed: 0 });
      expect(processed).toEqual([]);
      expect(clock.pendingTimers()).toBe(0);
    });

    it('pause from non-owning pod pauses owner within one file and resume from owner continues', async () => {
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let continueFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        continueFirst = resolve;
      });

      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        processItem: async (fileId) => {
          processed.push(fileId);
          if (fileId === 1) {
            releaseFirst();
            await firstGate;
          }
          return { status: 'done' };
        },
      });
      const pod2 = makeJob({ ownerId: 'pod-2' });

      const jobId = await pod1.create([1, 2, 3]);
      await firstStarted;

      const pausedView = await pod2.control(jobId, 'pause');
      expect(pausedView?.status).toBe('paused');
      expect(pausedView?.pauseReason).toBe('user');

      continueFirst();
      await clock.flushMicrotasks(40);
      await clock.advance(100);

      const midView = (await pod1.view(jobId))!;
      expect(midView.status).toBe('paused');
      expect(midView.pauseReason).toBe('user');
      expect(midView.counts).toEqual({ total: 3, pending: 2, done: 1, skipped: 0, failed: 0 });
      expect(processed).toEqual([1]);
      expect(clock.pendingTimers()).toBe(0);

      // Resume from original owning pod1 continues and completes.
      await pod1.control(jobId, 'resume');
      const completed = await waitForView(pod1, jobId, clock, (v) => v.status === 'completed');
      expect(completed.counts).toEqual({ total: 3, pending: 0, done: 3, skipped: 0, failed: 0 });
      expect(processed).toEqual([1, 2, 3]);
    });

    it('pause from non-owning pod pauses owner within one file and resume from non-owning pod continues', async () => {
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let continueFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        continueFirst = resolve;
      });

      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        processItem: async (fileId) => {
          processed.push(fileId);
          if (fileId === 1) {
            releaseFirst();
            await firstGate;
          }
          return { status: 'done' };
        },
      });
      const pod2 = makeJob({
        ownerId: 'pod-2',
        processItem: async (fileId) => {
          processed.push(fileId);
          return { status: 'done' };
        },
      });

      const jobId = await pod1.create([1, 2, 3]);
      await firstStarted;

      await pod2.control(jobId, 'pause');
      continueFirst();
      await clock.flushMicrotasks(40);
      await clock.advance(100);

      const midView = (await pod2.view(jobId))!;
      expect(midView.status).toBe('paused');
      expect(midView.pauseReason).toBe('user');
      expect(processed).toEqual([1]);
      expect(clock.pendingTimers()).toBe(0);

      // Resume from non-owning pod2 continues and completes.
      await pod2.control(jobId, 'resume');
      const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
      expect(completed.counts).toEqual({ total: 3, pending: 0, done: 3, skipped: 0, failed: 0 });
      expect(processed).toEqual([1, 2, 3]);
    });

    it('pause from non-owning pod reaches a heap-paused running pod', async () => {
      const heap = { used: 80, limit: 100 };
      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        memoryProbe: { read: () => heap },
        settings: { delayBetweenFilesMs: 0, heapPollMs: 100 },
      });
      const pod2 = makeJob({
        ownerId: 'pod-2',
        memoryProbe: { read: () => heap },
        settings: { delayBetweenFilesMs: 0, heapPollMs: 100 },
      });

      const jobId = await pod1.create([1, 2]);
      await waitForView(pod1, jobId, clock, (v) => v.status === 'paused' && v.pauseReason === 'heap');

      await pod2.control(jobId, 'pause');
      await clock.advance(200);

      const pausedView = (await pod1.view(jobId))!;
      expect(pausedView.status).toBe('paused');
      expect(pausedView.pauseReason).toBe('user');
      expect(processed).toEqual([]);
      expect(clock.pendingTimers()).toBe(0);
    });

    it('lock expiry causes first pod to stop without a final write while second pod finishes the job', async () => {
      const pod1Processed: number[] = [];
      const pod2Processed: number[] = [];

      let pod1StartedItem1!: () => void;
      const pod1InFlight = new Promise<void>((resolve) => {
        pod1StartedItem1 = resolve;
      });
      let releasePod1!: () => void;
      const pod1Gate = new Promise<void>((resolve) => {
        releasePod1 = resolve;
      });

      let pod2StartedItem1!: () => void;
      const pod2InFlight = new Promise<void>((resolve) => {
        pod2StartedItem1 = resolve;
      });
      let releasePod2!: () => void;
      const pod2Gate = new Promise<void>((resolve) => {
        releasePod2 = resolve;
      });

      const { clock, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        settings: {
          delayBetweenFilesMs: 0,
          lockTtlMs: 1_000,
          lockHeartbeatMs: 2_500,
          lockRetryMs: 10_000,
        },
        processItem: async (fileId) => {
          pod1Processed.push(fileId);
          if (fileId === 1) {
            pod1StartedItem1();
            await pod1Gate;
          }
          return { status: 'done' };
        },
      });

      const pod2 = makeJob({
        ownerId: 'pod-2',
        settings: {
          delayBetweenFilesMs: 0,
          lockTtlMs: 30_000,
          lockHeartbeatMs: 10_000,
          lockRetryMs: 1_500,
        },
        processItem: async (fileId) => {
          pod2Processed.push(fileId);
          if (fileId === 1) {
            pod2StartedItem1();
            await pod2Gate;
          }
          return { status: 'done' };
        },
      });

      try {
        const jobId = await pod1.create([1, 2, 3]);
        await pod1InFlight;

        // pod2 tries to start while pod1 holds the lock; schedules retry at t+1500ms.
        await pod2.start();
        await clock.flushMicrotasks(30);

        // Advance past pod1's TTL (1000ms) to pod2's retry (1500ms); pod2 steals the lock.
        await clock.advance(1_500);
        await pod2InFlight;

        // Advance to pod1's heartbeat (2500ms); heartbeat updates 0 rows -> lock lost.
        await clock.advance(1_000);

        // pod1 finishes its in-flight item 1; must NOT process items 2/3 or write final status.
        releasePod1();
        await clock.flushMicrotasks(40);
        await clock.advance(100);

        expect(pod1Processed).toEqual([1]);
        const midView = (await pod2.view(jobId))!;
        expect(midView.status).toBe('running');

        // pod2 finishes its work and completes the job.
        releasePod2();
        const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
        expect(completed.counts).toEqual({ total: 3, pending: 0, done: 3, skipped: 0, failed: 0 });
        expect(pod2Processed).toEqual([1, 2, 3]);
      } finally {
        releasePod1();
        releasePod2();
      }
    });

    it('graceful stop releases the lock so another pod takes over on the next retry before TTL', async () => {
      let pod1Started!: () => void;
      const pod1InFlight = new Promise<void>((resolve) => {
        pod1Started = resolve;
      });
      let releasePod1!: () => void;
      const pod1Gate = new Promise<void>((resolve) => {
        releasePod1 = resolve;
      });

      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 5_000 },
        processItem: async (fileId) => {
          processed.push(fileId);
          if (fileId === 1) {
            pod1Started();
            await pod1Gate;
          }
          return { status: 'done' };
        },
      });

      const pod2 = makeJob({
        ownerId: 'pod-2',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 5_000 },
        processItem: async (fileId) => {
          processed.push(fileId);
          return { status: 'done' };
        },
      });

      const jobId = await pod1.create([1, 2, 3]);
      await pod1InFlight;

      await pod2.start();
      await clock.flushMicrotasks();

      const stopping = pod1.stop({ releaseLock: true });
      releasePod1();
      await stopping;

      // Job stays running after graceful stop; pod2 has not retried yet.
      expect((await pod2.view(jobId))?.status).toBe('running');
      expect((await pod2.view(jobId))?.counts).toEqual({ total: 3, pending: 2, done: 1, skipped: 0, failed: 0 });

      // Takeover happens at lockRetryMs (5s), well before lockTtlMs (30s).
      await clock.advance(4_999);
      expect((await pod2.view(jobId))?.counts.pending).toBe(2);

      await clock.advance(1);
      const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
      expect(completed.counts).toEqual({ total: 3, pending: 0, done: 3, skipped: 0, failed: 0 });
      expect(processed).toEqual([1, 2, 3]);
    });

    it('crash simulation (stop({ releaseLock: false })) holds lock until TTL, then another pod takes over on retry', async () => {
      let pod1Started!: () => void;
      const pod1InFlight = new Promise<void>((resolve) => {
        pod1Started = resolve;
      });
      let releasePod1!: () => void;
      const pod1Gate = new Promise<void>((resolve) => {
        releasePod1 = resolve;
      });

      const { clock, processed, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 15_000 },
        processItem: async (fileId) => {
          processed.push(fileId);
          if (fileId === 1) {
            pod1Started();
            await pod1Gate;
          }
          return { status: 'done' };
        },
      });

      const pod2 = makeJob({
        ownerId: 'pod-2',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 15_000 },
        processItem: async (fileId) => {
          processed.push(fileId);
          return { status: 'done' };
        },
      });

      const jobId = await pod1.create([1, 2, 3]);
      await pod1InFlight;

      await pod2.start();
      await clock.flushMicrotasks();

      // Simulate crash: lock is NOT released, heartbeat stops, job stays running.
      const stopping = pod1.stop({ releaseLock: false });
      releasePod1();
      await stopping;

      expect((await pod2.view(jobId))?.status).toBe('running');
      expect((await pod2.view(jobId))?.counts).toEqual({ total: 3, pending: 2, done: 1, skipped: 0, failed: 0 });

      // First retry at 15s: lock TTL (30s) has not expired yet, so pod2 cannot take over.
      await clock.advance(15_000);
      expect((await pod2.view(jobId))?.status).toBe('running');
      expect((await pod2.view(jobId))?.counts.pending).toBe(2);

      // Still blocked just before TTL expires (29.999s).
      await clock.advance(14_999);
      expect((await pod2.view(jobId))?.counts.pending).toBe(2);

      // At 30s (TTL + retry): pod2 acquires the expired lock and finishes remaining items.
      await clock.advance(1);
      const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
      expect(completed.counts).toEqual({ total: 3, pending: 0, done: 3, skipped: 0, failed: 0 });
      expect(processed).toEqual([1, 2, 3]);
    });

    it('duplicate Original across two pods yields one Pair and skips the second item as paired', async () => {
      let nextWebpId = 100;
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let continueFirst!: () => void;
      const firstGate = new Promise<void>((resolve) => {
        continueFirst = resolve;
      });

      let dbRef!: Knex;
      const convertWithPair = async (fileId: number, jobId: number): Promise<ItemOutcome> => {
        try {
          await dbRef('webpify_pairs').insert({
            original_id: fileId,
            webp_id: nextWebpId++,
            job_id: jobId,
          });
          return { status: 'done' };
        } catch {
          return { status: 'skipped', reason: 'paired' };
        }
      };

      const { db, clock, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 500 },
        processItem: async (fileId, jobId) => {
          if (fileId === 1 && jobId === 1) {
            releaseFirst();
            await firstGate;
          }
          return convertWithPair(fileId, jobId);
        },
      });
      dbRef = db;

      const pod2 = makeJob({
        ownerId: 'pod-2',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 500 },
        processItem: (fileId, jobId) => convertWithPair(fileId, jobId),
      });

      // Both pods create jobs for Original 1 before either has created a Pair.
      const job1 = await pod1.create([1]);
      await firstStarted;
      const job2 = await pod2.create([1]);

      continueFirst();
      const view1 = await waitForView(pod1, job1, clock, (v) => v.status === 'completed');
      const view2 = await waitForView(pod2, job2, clock, (v) => v.status === 'completed');

      expect(view1.items).toEqual([{ fileId: 1, status: 'done' }]);
      expect(view2.items).toEqual([{ fileId: 1, status: 'skipped', reason: 'paired' }]);
      const pairs = await db('webpify_pairs').where({ original_id: 1 });
      expect(pairs).toHaveLength(1);
    });

    it('concurrent race on the same Original after lock expiry keeps one Pair and does not overwrite done with skipped', async () => {
      let nextWebpId = 200;
      let pod1Started!: () => void;
      const pod1InFlight = new Promise<void>((resolve) => {
        pod1Started = resolve;
      });
      let releasePod1!: () => void;
      const pod1Gate = new Promise<void>((resolve) => {
        releasePod1 = resolve;
      });

      let dbRef!: Knex;
      const insertPair = async (fileId: number, jobId: number): Promise<ItemOutcome> => {
        try {
          await dbRef('webpify_pairs').insert({
            original_id: fileId,
            webp_id: nextWebpId++,
            job_id: jobId,
          });
          return { status: 'done' };
        } catch {
          return { status: 'skipped', reason: 'paired' };
        }
      };

      const { db, clock, job: pod1, makeJob } = await setup({
        ownerId: 'pod-1',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 1_000, lockHeartbeatMs: 2_500, lockRetryMs: 10_000 },
        processItem: async (fileId, jobId) => {
          pod1Started();
          await pod1Gate;
          return insertPair(fileId, jobId);
        },
      });
      dbRef = db;

      const pod2 = makeJob({
        ownerId: 'pod-2',
        settings: { delayBetweenFilesMs: 0, lockTtlMs: 30_000, lockHeartbeatMs: 10_000, lockRetryMs: 1_500 },
        processItem: (fileId, jobId) => insertPair(fileId, jobId),
      });

      try {
        const jobId = await pod1.create([1]);
        await pod1InFlight;

        await pod2.start();
        await clock.flushMicrotasks();

        // Lock expires -> pod2 takes over, inserts the Pair, marks item 1 done, completes job.
        await clock.advance(1_500);
        const completed = await waitForView(pod2, jobId, clock, (v) => v.status === 'completed');
        expect(completed.items).toEqual([{ fileId: 1, status: 'done' }]);

        // Now pod1's delayed in-flight work finishes and hits the unique constraint -> returns skipped 'paired'.
        // It must NOT overwrite the already-done item in the job.
        releasePod1();
        await clock.flushMicrotasks(40);
        await clock.advance(100);

        const afterPod1 = (await pod2.view(jobId))!;
        expect(afterPod1.status).toBe('completed');
        expect(afterPod1.items).toEqual([{ fileId: 1, status: 'done' }]);
        const pairs = await db('webpify_pairs').where({ original_id: 1 });
        expect(pairs).toHaveLength(1);
      } finally {
        releasePod1();
      }
    });

    it('control() updates conditionally so stale resume/pause/cancel never overwrites cancelled or completed', async () => {
      // Helper wrapping knex so a single jobs-table .first() read pauses right after reading
      // the row, letting another pod change the job status before the caller's UPDATE runs.
      const wrapKnexToPauseAfterJobRead = (
        base: Knex,
        onRead: () => Promise<void>,
      ): { knex: Knex; fired: () => boolean } => {
        let armed = true;
        let didFire = false;
        const wrapped = new Proxy(base, {
          apply(target, thisArg, argArray) {
            const qb = Reflect.apply(target, thisArg, argArray);
            if (!armed || argArray[0] !== 'webpify_jobs') return qb;
            const qbProxy: unknown = new Proxy(qb, {
              get(t, prop) {
                if (prop === 'first' && armed) {
                  return async (...args: unknown[]) => {
                    armed = false;
                    didFire = true;
                    const row = await (t.first as (...a: unknown[]) => Promise<unknown>)(...args);
                    await onRead();
                    return row;
                  };
                }
                const val = Reflect.get(t, prop, t);
                if (typeof val !== 'function') return val;
                return (...args: unknown[]) => {
                  const res = val.apply(t, args);
                  return res === t ? qbProxy : res;
                };
              },
            });
            return qbProxy;
          },
        });
        return { knex: wrapped, fired: () => didFire };
      };

      // (a) Stale resume must not overwrite cancelled or restart a cancelled job.
      {
        const { db, clock, processed, job: pod1, makeJob } = await setup({ ownerId: 'pod-1' });
        await pod1.stop();
        const jobId = await pod1.create([1, 2]);
        await pod1.control(jobId, 'pause');
        expect((await pod1.view(jobId))?.status).toBe('paused');

        const probe = wrapKnexToPauseAfterJobRead(db, async () => {
          await pod1.control(jobId, 'cancel');
        });
        const pod2 = makeJob({ ownerId: 'pod-2', knex: probe.knex });

        const viewAfterResume = await pod2.control(jobId, 'resume');
        await clock.advance(100);
        expect(probe.fired()).toBe(true);
        expect(viewAfterResume?.status).toBe('cancelled');
        expect((await pod1.view(jobId))?.status).toBe('cancelled');
        expect(processed).toEqual([]);
      }

      // (b) Stale pause must not overwrite completed.
      {
        let started!: () => void;
        const inFlight = new Promise<void>((resolve) => {
          started = resolve;
        });
        let finish!: () => void;
        const gate = new Promise<void>((resolve) => {
          finish = resolve;
        });

        const { db, clock, job: pod1, makeJob } = await setup({
          ownerId: 'pod-1',
          processItem: async () => {
            started();
            await gate;
            return { status: 'done' };
          },
        });

        const jobId = await pod1.create([1]);
        await inFlight;

        const probe = wrapKnexToPauseAfterJobRead(db, async () => {
          finish();
          await waitForView(pod1, jobId, clock, (v) => v.status === 'completed');
        });
        const pod2 = makeJob({ ownerId: 'pod-2', knex: probe.knex });

        const viewAfterPause = await pod2.control(jobId, 'pause');
        expect(probe.fired()).toBe(true);
        expect(viewAfterPause?.status).toBe('completed');
        expect(viewAfterPause?.pauseReason).toBeUndefined();
      }

      // (c) Stale cancel must not overwrite completed.
      {
        let started!: () => void;
        const inFlight = new Promise<void>((resolve) => {
          started = resolve;
        });
        let finish!: () => void;
        const gate = new Promise<void>((resolve) => {
          finish = resolve;
        });

        const { db, clock, job: pod1, makeJob } = await setup({
          ownerId: 'pod-1',
          processItem: async () => {
            started();
            await gate;
            return { status: 'done' };
          },
        });

        const jobId = await pod1.create([1]);
        await inFlight;

        const probe = wrapKnexToPauseAfterJobRead(db, async () => {
          finish();
          await waitForView(pod1, jobId, clock, (v) => v.status === 'completed');
        });
        const pod2 = makeJob({ ownerId: 'pod-2', knex: probe.knex });

        const viewAfterCancel = await pod2.control(jobId, 'cancel');
        expect(probe.fired()).toBe(true);
        expect(viewAfterCancel?.status).toBe('completed');
      }
    });
  });

  describe('ensurePairUniqueIndex', () => {
    it('enforces at most one Pair per Original at the database level', async () => {
      const db = knex({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      });
      try {
        // Create webpify_pairs without a SQL unique constraint (matching Strapi's table creation).
        await db.schema.createTable('webpify_pairs', (t) => {
          t.increments('id').primary();
          t.integer('original_id').notNullable();
          t.integer('webp_id').notNullable();
        });

        await ensurePairUniqueIndex(db);
        // Calling a second time must be idempotent.
        await ensurePairUniqueIndex(db);

        await db('webpify_pairs').insert({ original_id: 42, webp_id: 100 });
        await expect(db('webpify_pairs').insert({ original_id: 42, webp_id: 101 })).rejects.toThrow();

        const rows = await db('webpify_pairs').where({ original_id: 42 });
        expect(rows).toHaveLength(1);
      } finally {
        await db.destroy();
      }
    });

    it('resolves custom table and column names from a metadata port', async () => {
      const db = knex({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      });
      try {
        await db.schema.createTable('custom_pairs', (t) => {
          t.increments('id').primary();
          t.integer('orig_ref').notNullable();
          t.integer('webp_ref').notNullable();
        });

        const metadata = {
          get: (uid: string) =>
            uid === PAIR_UID
              ? { tableName: 'custom_pairs', attributes: { originalId: { columnName: 'orig_ref' } } }
              : undefined,
        };

        await ensurePairUniqueIndex(db, { metadata });
        await db('custom_pairs').insert({ orig_ref: 7, webp_ref: 8 });
        await expect(db('custom_pairs').insert({ orig_ref: 7, webp_ref: 9 })).rejects.toThrow();
      } finally {
        await db.destroy();
      }
    });
  });

  describe('normalizeMemoryProbe', () => {
    it('accepts a function or { read } object and falls back to v8 heap stats on invalid readings', () => {
      const fnProbe = normalizeMemoryProbe(() => ({ used: 123, limit: 1000 }));
      expect(fnProbe.read()).toEqual({ used: 123, limit: 1000 });

      const objProbe = normalizeMemoryProbe({ read: () => ({ used: 456, limit: 2000 }) });
      expect(objProbe.read()).toEqual({ used: 456, limit: 2000 });

      for (const bad of [
        undefined,
        null,
        42,
        {},
        () => undefined,
        () => ({ used: 100, limit: 0 }),
        () => ({ used: 100, limit: -5 }),
        { read: () => ({ used: 'bad', limit: 100 }) },
      ]) {
        const reading = normalizeMemoryProbe(bad).read();
        expect(reading.used).toBeGreaterThan(0);
        expect(reading.limit).toBeGreaterThan(0);
      }
    });
  });

  describe('resolveBulkJobTables', () => {
    it('resolves table and column names from a metadata port with snake_case fallbacks', () => {
      const metadata = {
        get: (uid: string) => {
          if (uid === JOB_UID) {
            return {
              tableName: 'custom_jobs',
              attributes: { pauseReason: { columnName: 'pause_why' } },
            };
          }
          if (uid === JOB_ITEM_UID) {
            return { tableName: 'custom_items', attributes: {} };
          }
          if (uid === LOCK_UID) {
            return {
              tableName: 'custom_locks',
              attributes: { ownerId: { columnName: 'holder' } },
            };
          }
          if (uid === 'plugin::upload.file') {
            return { tableName: 'upload_files', attributes: { name: { columnName: 'filename' } } };
          }
          return undefined;
        },
      };

      expect(resolveBulkJobTables(metadata, { fileUid: 'plugin::upload.file' })).toEqual({
        jobs: {
          table: 'custom_jobs',
          columns: { id: 'id', status: 'status', pauseReason: 'pause_why', params: 'params' },
        },
        jobItems: {
          table: 'custom_items',
          columns: { id: 'id', jobId: 'job_id', fileId: 'file_id', status: 'status', reason: 'reason' },
        },
        locks: {
          table: 'custom_locks',
          columns: { name: 'name', ownerId: 'holder', heartbeatAt: 'heartbeat_at', expiresAt: 'expires_at' },
        },
        files: {
          table: 'upload_files',
          columns: { id: 'id', name: 'filename' },
        },
      });
    });
  });

  describe('createLazyBulkConversionJob', () => {
    it('defers instantiation until first call, is a no-op on stop() before init, and normalizes memoryProbe', async () => {
      const db = knex({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      });
      try {
        await createTablesFromSchemas(db);
        const clock = new FakeClock();
        let knexCalls = 0;
        let metaCalls = 0;
        const metadata = {
          get: (uid: string) => {
            if (uid === JOB_UID) return { tableName: 'webpify_jobs' };
            if (uid === JOB_ITEM_UID) return { tableName: 'webpify_job_items' };
            if (uid === LOCK_UID) return { tableName: 'webpify_locks' };
            return undefined;
          },
        };

        const lazy = createLazyBulkConversionJob({
          getKnex: () => {
            knexCalls++;
            return db;
          },
          getMetadata: () => {
            metaCalls++;
            return metadata;
          },
          processItem: async () => ({ status: 'done' }),
          isCandidate: () => true,
          settings: { delayBetweenFilesMs: 0 },
          clock,
          // Returns undefined like v4's test config when no override is active -> falls back to v8.
          getMemoryProbe: () => () => undefined,
        });

        // stop() before any other call must not instantiate.
        await lazy.stop();
        expect(knexCalls).toBe(0);
        expect(metaCalls).toBe(0);

        const jobId = await lazy.create([1, 2]);
        expect(knexCalls).toBe(1);
        expect(metaCalls).toBe(1);

        const view = await waitForView(lazy, jobId, clock, (v) => v.status === 'completed');
        expect(view.counts).toEqual({ total: 2, pending: 0, done: 2, skipped: 0, failed: 0 });
        expect(knexCalls).toBe(1);
        expect(metaCalls).toBe(1);

        await lazy.stop();
      } finally {
        await db.destroy();
      }
    });
  });

  describe('job params and Conversion options', () => {
    it('round-trips params through view() and passes them to processItem()', async () => {
      const db = knex({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      });
      try {
        await createTablesFromSchemas(db);
        const clock = new FakeClock();
        const seen: Array<{ fileId: number; jobId: number; params?: Record<string, unknown> }> = [];
        const job = createBulkConversionJob({
          knex: db,
          tables: DEFAULT_JOB_TABLES,
          processItem: async (fileId, jobId, params) => {
            seen.push({ fileId, jobId, params });
            return { status: 'done' };
          },
          isCandidate: () => true,
          settings: { delayBetweenFilesMs: 0 },
          clock,
        });

        const storedParams = {
          all: false,
          fileIds: [10, 11],
          options: { quality: 65, lossless: true, metadata: 'keep-icc', maxWidth: 1200, maxHeight: null },
        };
        const jobId = await job.create([10, 11], storedParams);
        const view = await waitForView(job, jobId, clock, (v) => v.status === 'completed');

        expect(view.params).toEqual(storedParams);
        expect(seen).toEqual([
          { fileId: 10, jobId, params: storedParams },
          { fileId: 11, jobId, params: storedParams },
        ]);

        // Legacy job with no params passes undefined and omits params on view.
        const legacyId = await job.create([12]);
        const legacyView = await waitForView(job, legacyId, clock, (v) => v.status === 'completed');
        expect(legacyView.params).toBeUndefined();
        expect(seen[2]).toEqual({ fileId: 12, jobId: legacyId, params: undefined });

        await job.stop();
      } finally {
        await db.destroy();
      }
    });

    it('keeps stored options across user pause/resume and pod restart', async () => {
      const db = knex({
        client: 'better-sqlite3',
        connection: { filename: ':memory:' },
        useNullAsDefault: true,
      });
      try {
        await createTablesFromSchemas(db);
        const clock = new FakeClock();
        const seen: Array<{ pod: string; fileId: number; options: unknown }> = [];

        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((r) => {
          releaseFirst = r;
        });

        const podA = createBulkConversionJob({
          knex: db,
          tables: DEFAULT_JOB_TABLES,
          processItem: async (fileId, _jobId, params) => {
            seen.push({ pod: 'A', fileId, options: extractJobConversionOptions(params) });
            if (fileId === 1) await firstGate;
            return { status: 'done' };
          },
          isCandidate: () => true,
          settings: { delayBetweenFilesMs: 0 },
          clock,
          ownerId: 'pod-a',
        });

        const options = { quality: 55, lossless: true, metadata: 'keep-icc' as const, maxWidth: 800, maxHeight: 600 };
        const jobId = await podA.create([1, 2, 3], { all: false, fileIds: [1, 2, 3], options });
        await clock.flushMicrotasks();

        // Pause while item 1 is in flight, then release item 1.
        await podA.control(jobId, 'pause');
        releaseFirst();
        await waitForView(podA, jobId, clock, (v) => v.status === 'paused');

        // Simulate pod restart: podA stops, podB starts and resumes the paused job.
        await podA.stop();

        const podB = createBulkConversionJob({
          knex: db,
          tables: DEFAULT_JOB_TABLES,
          processItem: async (fileId, _jobId, params) => {
            seen.push({ pod: 'B', fileId, options: extractJobConversionOptions(params) });
            return { status: 'done' };
          },
          isCandidate: () => true,
          settings: { delayBetweenFilesMs: 0 },
          clock,
          ownerId: 'pod-b',
        });

        await podB.control(jobId, 'resume');
        const finished = await waitForView(podB, jobId, clock, (v) => v.status === 'completed');

        expect(finished.params).toEqual({ all: false, fileIds: [1, 2, 3], options });
        expect(seen).toEqual([
          { pod: 'A', fileId: 1, options },
          { pod: 'B', fileId: 2, options },
          { pod: 'B', fileId: 3, options },
        ]);

        await podB.stop();
      } finally {
        await db.destroy();
      }
    });

    it('validates Conversion options and merges them over settings', () => {
      expect(validateConversionOptions({})).toEqual([]);
      expect(
        validateConversionOptions({
          quality: 75,
          lossless: true,
          metadata: 'keep-icc',
          maxWidth: 1600,
          maxHeight: null,
        }),
      ).toEqual([]);

      expect(validateConversionOptions(null)).toHaveLength(1);
      expect(validateConversionOptions([])).toHaveLength(1);
      expect(validateConversionOptions({ quality: 0 })).toHaveLength(1);
      expect(validateConversionOptions({ quality: 101 })).toHaveLength(1);
      expect(validateConversionOptions({ quality: 80.5 })).toHaveLength(1);
      expect(validateConversionOptions({ lossless: 'true' })).toHaveLength(1);
      expect(validateConversionOptions({ metadata: 'keep-all' })).toHaveLength(1);
      expect(validateConversionOptions({ maxWidth: 0 })).toHaveLength(1);
      expect(validateConversionOptions({ maxHeight: -10 })).toHaveLength(1);
      expect(validateConversionOptions({ effort: 2 })).toHaveLength(1);
      expect(validateConversionOptions({ unknownKey: 1 })).toHaveLength(1);

      const base = {
        quality: 80,
        lossless: false,
        metadata: 'strip' as const,
        maxWidth: 1000,
        maxHeight: 800,
      };
      // Omitted options use settings.
      expect(mergeConversionOptions(base, undefined)).toEqual(base);
      // Explicit null clears a default dimension; omitted field falls back to settings.
      expect(mergeConversionOptions(base, { quality: 60, maxWidth: null })).toEqual({
        quality: 60,
        lossless: false,
        metadata: 'strip',
        maxWidth: null,
        maxHeight: 800,
      });
    });
  });
});
