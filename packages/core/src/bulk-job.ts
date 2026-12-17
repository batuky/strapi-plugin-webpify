import crypto from 'node:crypto';
import v8 from 'node:v8';
import type { Knex } from 'knex';
import {
  createJobRunner,
  type ItemOutcome,
  type ItemStatus,
  type JobItem,
  type JobLock,
  type JobRunner,
  type JobStatus,
  type JobStore,
  type MemoryProbe,
  type PauseReason,
} from './runner';
import type { MetadataMode } from './convert';
import { JOB_ITEM_UID, JOB_UID, LOCK_UID, PAIR_UID } from './schemas';

export interface ConversionOptionsOverride {
  quality?: number;
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
}

export interface ResolvedConversionOptions {
  quality: number;
  lossless: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
}

const CONVERSION_OPTION_KEYS = ['quality', 'lossless', 'metadata', 'maxWidth', 'maxHeight'] as const;

const isNullablePositiveInt = (v: unknown) =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 1);

/** Validates optional Conversion options for a Bulk conversion job. Returns error messages; empty when valid. */
export function validateConversionOptions(input: unknown): string[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return ['options must be an object'];
  }
  const errors: string[] = [];
  const allowed = new Set<string>(CONVERSION_OPTION_KEYS);
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key)) {
      errors.push(`${key}: unknown or not allowed option`);
      continue;
    }
    if (value === undefined) continue;
    switch (key) {
      case 'quality':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) {
          errors.push('quality must be an integer between 1 and 100');
        }
        break;
      case 'lossless':
        if (typeof value !== 'boolean') {
          errors.push('lossless must be a boolean');
        }
        break;
      case 'metadata':
        if (value !== 'strip' && value !== 'keep-icc') {
          errors.push("metadata must be 'strip' or 'keep-icc'");
        }
        break;
      case 'maxWidth':
      case 'maxHeight':
        if (!isNullablePositiveInt(value)) {
          errors.push(`${key} must be a positive integer or null`);
        }
        break;
    }
  }
  return errors;
}

/** Picks only defined Conversion option keys (preserving explicit `null` for dimensions). */
export function pickConversionOptions(input: Record<string, unknown>): ConversionOptionsOverride {
  const out: ConversionOptionsOverride = {};
  if (input.quality !== undefined) out.quality = input.quality as number;
  if (input.lossless !== undefined) out.lossless = input.lossless as boolean;
  if (input.metadata !== undefined) out.metadata = input.metadata as MetadataMode;
  if (input.maxWidth !== undefined) out.maxWidth = input.maxWidth as number | null;
  if (input.maxHeight !== undefined) out.maxHeight = input.maxHeight as number | null;
  return out;
}

/** Extracts stored Conversion options from persisted job params, if present. */
export function extractJobConversionOptions(
  params?: Record<string, unknown>,
): ConversionOptionsOverride | undefined {
  const raw = params?.options;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return pickConversionOptions(raw as Record<string, unknown>);
}

/** Merges stored job Conversion options over the current settings. */
export function mergeConversionOptions(
  base: ResolvedConversionOptions,
  override?: ConversionOptionsOverride,
): ResolvedConversionOptions {
  if (!override) return { ...base };
  return {
    quality: override.quality !== undefined ? override.quality : base.quality,
    lossless: override.lossless !== undefined ? override.lossless : base.lossless,
    metadata: override.metadata !== undefined ? override.metadata : base.metadata,
    maxWidth: 'maxWidth' in override && override.maxWidth !== undefined ? override.maxWidth : base.maxWidth,
    maxHeight: 'maxHeight' in override && override.maxHeight !== undefined ? override.maxHeight : base.maxHeight,
  };
}

function parseJobParams(raw: unknown): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return undefined;
}

export interface BulkJobSettings {
  concurrency: number;
  delayBetweenFilesMs: number;
  heapPauseRatio: number;
  heapResumeRatio: number;
  heapPollMs: number;
  lockTtlMs: number;
  lockHeartbeatMs: number;
  lockRetryMs: number;
}

export const DEFAULT_JOB_SETTINGS: BulkJobSettings = {
  concurrency: 1,
  delayBetweenFilesMs: 200,
  heapPauseRatio: 0.7,
  heapResumeRatio: 0.5,
  heapPollMs: 1000,
  lockTtlMs: 30_000,
  lockHeartbeatMs: 10_000,
  lockRetryMs: 15_000,
};

export interface BulkJobTables {
  jobs: {
    table: string;
    columns?: {
      id?: string;
      status?: string;
      pauseReason?: string;
      params?: string;
    };
  };
  jobItems: {
    table: string;
    columns?: {
      id?: string;
      jobId?: string;
      fileId?: string;
      status?: string;
      reason?: string;
    };
  };
  locks: {
    table: string;
    columns?: {
      name?: string;
      ownerId?: string;
      heartbeatAt?: string;
      expiresAt?: string;
    };
  };
  files?: {
    table: string;
    columns?: {
      id?: string;
      name?: string;
    };
  };
}

export const DEFAULT_JOB_TABLES: BulkJobTables = {
  jobs: { table: 'webpify_jobs' },
  jobItems: { table: 'webpify_job_items' },
  locks: { table: 'webpify_locks' },
};

export interface JobClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface JobCounts {
  total: number;
  pending: number;
  done: number;
  skipped: number;
  failed: number;
}

export interface JobItemView {
  fileId: number;
  fileName?: string;
  status: ItemStatus;
  reason?: string;
}

export interface JobView {
  id: number;
  status: JobStatus;
  pauseReason?: PauseReason;
  params?: Record<string, unknown>;
  counts: JobCounts;
  items: JobItemView[];
}

export type JobControlAction = 'pause' | 'resume' | 'cancel';

export interface BulkConversionJobOptions {
  knex: Knex;
  tables: BulkJobTables;
  /** Per-file step; throwing marks the item failed and the job continues. */
  processItem(fileId: number, jobId: number, params?: Record<string, unknown>): Promise<ItemOutcome>;
  /** Candidate predicate used at `create()` to exclude non-Candidates from the item list. */
  isCandidate(fileId: number): Promise<boolean> | boolean;
  /** Static overrides or a resolver called per job run. */
  settings?: Partial<BulkJobSettings> | (() => Promise<Partial<BulkJobSettings>> | Partial<BulkJobSettings>);
  clock?: JobClock;
  memoryProbe?: MemoryProbe;
  ownerId?: string;
  lockName?: string;
  onError?: (jobId: number, error: unknown) => void;
}

export interface BulkConversionJob {
  create(fileIds: number[], params?: Record<string, unknown>): Promise<number>;
  control(jobId: number, action: JobControlAction): Promise<JobView | null>;
  view(jobId: number): Promise<JobView | null>;
  list(limit?: number): Promise<JobView[]>;
  start(): Promise<void>;
  stop(opts?: { releaseLock?: boolean }): Promise<void>;
}

const DEFAULT_LOCK_NAME = 'bulk-conversion';

const realClock: JobClock = {
  now: () => Date.now(),
  sleep: (ms) =>
    ms <= 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ms);
          t.unref?.();
        }),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => {
    const t = setInterval(fn, ms);
    t.unref?.();
    return t;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

const defaultMemoryProbe: MemoryProbe = {
  read() {
    const s = v8.getHeapStatistics();
    return { used: s.used_heap_size, limit: s.heap_size_limit };
  },
};

/**
 * Normalises a user/adapter-supplied memory probe (either a function or an object
 * with `.read()`) and falls back to `v8.getHeapStatistics()` when missing or when a
 * reading is invalid (`used`/`limit` not finite numbers or `limit <= 0`).
 */
export function normalizeMemoryProbe(input: unknown): MemoryProbe {
  const readInjected =
    typeof input === 'function'
      ? () => (input as () => unknown)()
      : input && typeof (input as { read?: unknown }).read === 'function'
        ? () => (input as { read: () => unknown }).read()
        : undefined;
  if (!readInjected) return defaultMemoryProbe;
  return {
    read() {
      const reading = readInjected() as { used?: unknown; limit?: unknown } | null | undefined;
      if (
        reading &&
        typeof reading.used === 'number' &&
        typeof reading.limit === 'number' &&
        Number.isFinite(reading.used) &&
        Number.isFinite(reading.limit) &&
        reading.limit > 0
      ) {
        return { used: reading.used, limit: reading.limit };
      }
      return defaultMemoryProbe.read();
    },
  };
}

interface ResolvedTables {
  jobs: { table: string; id: string; status: string; pauseReason: string; params: string };
  jobItems: { table: string; id: string; jobId: string; fileId: string; status: string; reason: string };
  locks: { table: string; name: string; ownerId: string; heartbeatAt: string; expiresAt: string };
  files?: { table: string; id: string; name: string };
}

function resolveTables(tables: BulkJobTables): ResolvedTables {
  return {
    jobs: {
      table: tables.jobs.table,
      id: tables.jobs.columns?.id ?? 'id',
      status: tables.jobs.columns?.status ?? 'status',
      pauseReason: tables.jobs.columns?.pauseReason ?? 'pause_reason',
      params: tables.jobs.columns?.params ?? 'params',
    },
    jobItems: {
      table: tables.jobItems.table,
      id: tables.jobItems.columns?.id ?? 'id',
      jobId: tables.jobItems.columns?.jobId ?? 'job_id',
      fileId: tables.jobItems.columns?.fileId ?? 'file_id',
      status: tables.jobItems.columns?.status ?? 'status',
      reason: tables.jobItems.columns?.reason ?? 'reason',
    },
    locks: {
      table: tables.locks.table,
      name: tables.locks.columns?.name ?? 'name',
      ownerId: tables.locks.columns?.ownerId ?? 'owner_id',
      heartbeatAt: tables.locks.columns?.heartbeatAt ?? 'heartbeat_at',
      expiresAt: tables.locks.columns?.expiresAt ?? 'expires_at',
    },
    files: tables.files
      ? {
          table: tables.files.table,
          id: tables.files.columns?.id ?? 'id',
          name: tables.files.columns?.name ?? 'name',
        }
      : undefined,
  };
}

export interface TableMetadataEntry {
  tableName: string;
  attributes?: Record<string, { columnName?: string } | undefined>;
}

export interface TableMetadataPort {
  get(uid: string): TableMetadataEntry | undefined;
}

export interface EnsurePairUniqueIndexOptions {
  table?: string;
  originalIdColumn?: string;
  metadata?: TableMetadataPort;
}

const indexedLocks = new WeakSet<object>();

async function ensureLockUniqueIndex(knex: Knex, lockTable: ResolvedTables['locks']): Promise<void> {
  if (indexedLocks.has(knex)) return;
  try {
    await knex.schema.alterTable(lockTable.table, (t) => {
      t.unique([lockTable.name], { indexName: `${lockTable.table}_${lockTable.name}_uidx` });
    });
  } catch {
    /* index already exists */
  }
  indexedLocks.add(knex);
}

/**
 * Ensures a real DB-level unique index on `webpify_pairs(original_id)` so inserting
 * a second Pair for the same Original is rejected by the database.
 */
export async function ensurePairUniqueIndex(
  knex: Knex,
  opts: EnsurePairUniqueIndexOptions = {},
): Promise<void> {
  const meta = opts.metadata?.get(PAIR_UID);
  const table = opts.table ?? meta?.tableName ?? 'webpify_pairs';
  const originalIdCol =
    opts.originalIdColumn ?? meta?.attributes?.originalId?.columnName ?? 'original_id';
  try {
    await knex.schema.alterTable(table, (t) => {
      t.unique([originalIdCol], { indexName: `${table}_${originalIdCol}_uidx` });
    });
  } catch {
    /* index already exists */
  }
}

interface InternalLock extends JobLock {
  stopHeartbeat(): void;
}

function createDbLock(
  knex: Knex,
  lockTable: ResolvedTables['locks'],
  clock: JobClock,
  opts: { name: string; ownerId: string; ttlMs: number; heartbeatMs: number; onLost?: () => void },
): InternalLock {
  let heartbeatHandle: unknown = null;

  const stopHeartbeat = () => {
    if (heartbeatHandle !== null) {
      clock.clearInterval(heartbeatHandle);
      heartbeatHandle = null;
    }
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    heartbeatHandle = clock.setInterval(() => {
      const ts = clock.now();
      void knex(lockTable.table)
        .where({ [lockTable.name]: opts.name, [lockTable.ownerId]: opts.ownerId })
        .update({
          [lockTable.heartbeatAt]: ts,
          [lockTable.expiresAt]: ts + opts.ttlMs,
        })
        .then((updated) => {
          if (updated === 0) {
            stopHeartbeat();
            opts.onLost?.();
          }
        })
        .catch(() => {
          /* DB may be closing during shutdown */
        });
    }, opts.heartbeatMs);
  };

  return {
    stopHeartbeat,
    async acquire(): Promise<boolean> {
      const ts = clock.now();
      const expiresAt = ts + opts.ttlMs;
      await ensureLockUniqueIndex(knex, lockTable);

      const updated = await knex(lockTable.table)
        .where({ [lockTable.name]: opts.name })
        .andWhere((qb) => qb.where(lockTable.expiresAt, '<=', ts).orWhere(lockTable.ownerId, opts.ownerId))
        .update({
          [lockTable.ownerId]: opts.ownerId,
          [lockTable.heartbeatAt]: ts,
          [lockTable.expiresAt]: expiresAt,
        });

      if (updated > 0) {
        startHeartbeat();
        return true;
      }

      try {
        await knex(lockTable.table).insert({
          [lockTable.name]: opts.name,
          [lockTable.ownerId]: opts.ownerId,
          [lockTable.heartbeatAt]: ts,
          [lockTable.expiresAt]: expiresAt,
        });
        startHeartbeat();
        return true;
      } catch {
        return false;
      }
    },
    async release(): Promise<void> {
      stopHeartbeat();
      try {
        await knex(lockTable.table)
          .where({ [lockTable.name]: opts.name, [lockTable.ownerId]: opts.ownerId })
          .del();
      } catch {
        /* DB may already be closed */
      }
    },
  };
}

interface ActiveRun {
  jobId: number;
  runner: JobRunner;
  abortSleep: () => void;
  detach: (releaseLock: boolean) => void;
  done: Promise<void>;
}

export function createBulkConversionJob(opts: BulkConversionJobOptions): BulkConversionJob {
  const { knex, processItem, isCandidate, onError } = opts;
  const tables = resolveTables(opts.tables);
  const clock = opts.clock ?? realClock;
  const memoryProbe = normalizeMemoryProbe(opts.memoryProbe);
  const ownerId = opts.ownerId ?? crypto.randomUUID();
  const lockName = opts.lockName ?? DEFAULT_LOCK_NAME;

  let active: ActiveRun | null = null;
  let retryHandle: unknown = null;
  let draining = false;
  let stopped = false;

  const resolveSettings = async (): Promise<BulkJobSettings> => {
    const partial = typeof opts.settings === 'function' ? await opts.settings() : opts.settings;
    return { ...DEFAULT_JOB_SETTINGS, ...(partial ?? {}) };
  };

  const clearRetry = () => {
    if (retryHandle !== null) {
      clock.clearTimeout(retryHandle);
      retryHandle = null;
    }
  };

  const triggerDrain = () => {
    void drain().catch((err) => onError?.(0, err));
  };

  const scheduleRetry = (delayMs: number) => {
    if (stopped || retryHandle !== null) return;
    retryHandle = clock.setTimeout(() => {
      retryHandle = null;
      triggerDrain();
    }, delayMs);
  };

  const store: JobStore = {
    async loadItems(jobId) {
      const rows = await knex(tables.jobItems.table)
        .where({ [tables.jobItems.jobId]: Number(jobId) })
        .orderBy(tables.jobItems.id, 'asc');
      return rows.map((r: Record<string, unknown>) => ({
        id: String(r[tables.jobItems.fileId]),
        status: r[tables.jobItems.status] as ItemStatus,
        reason: (r[tables.jobItems.reason] as string | null) ?? undefined,
      }));
    },
    async saveItem(jobId, item) {
      await knex(tables.jobItems.table)
        .where({
          [tables.jobItems.jobId]: Number(jobId),
          [tables.jobItems.fileId]: Number(item.id),
          [tables.jobItems.status]: 'pending',
        })
        .update({
          [tables.jobItems.status]: item.status,
          [tables.jobItems.reason]: item.reason ?? null,
        });
    },
    async saveJob(jobId, state) {
      await knex(tables.jobs.table)
        .where({ [tables.jobs.id]: Number(jobId) })
        .update({
          [tables.jobs.status]: state.status,
          [tables.jobs.pauseReason]: state.pauseReason ?? null,
        });
    },
    async loadJob(jobId) {
      const row = (await knex(tables.jobs.table)
        .where({ [tables.jobs.id]: Number(jobId) })
        .first()) as Record<string, unknown> | undefined;
      if (!row) return null;
      const pauseReason = row[tables.jobs.pauseReason];
      return pauseReason !== null && pauseReason !== undefined
        ? { status: row[tables.jobs.status] as JobStatus, pauseReason: pauseReason as PauseReason }
        : { status: row[tables.jobs.status] as JobStatus };
    },
  };

  const drain = async (): Promise<void> => {
    if (stopped || active || draining) return;
    draining = true;
    try {
      const next = await knex(tables.jobs.table)
        .where(tables.jobs.status, 'queued')
        .orWhere(tables.jobs.status, 'running')
        .orWhere((qb) => qb.where(tables.jobs.status, 'paused').andWhere(tables.jobs.pauseReason, 'heap'))
        .orderBy(tables.jobs.id, 'asc')
        .limit(1);

      if (!next.length || stopped) {
        clearRetry();
        return;
      }

      const jobRow = next[0] as Record<string, unknown>;
      const jobId = Number(jobRow[tables.jobs.id]);
      const jobParams = parseJobParams(jobRow[tables.jobs.params]);
      const settings = await resolveSettings();
      if (stopped) return;
      let detached = false;
      let keepLockOnDetach = false;
      let lockLost = false;
      let runner: JobRunner | null = null;
      const sleepers = new Set<() => void>();
      const abortSleep = () => {
        for (const wake of [...sleepers]) wake();
        sleepers.clear();
      };

      const lock = createDbLock(knex, tables.locks, clock, {
        name: lockName,
        ownerId,
        ttlMs: settings.lockTtlMs,
        heartbeatMs: settings.lockHeartbeatMs,
        onLost: () => {
          lockLost = true;
          runner?.abort();
          abortSleep();
        },
      });

      const guardedStore: JobStore = {
        loadItems: (id) => store.loadItems(id),
        loadJob: (id) => store.loadJob!(id),
        saveItem: (id, item) => store.saveItem(id, item),
        saveJob: async (id, state) => {
          if (detached || lockLost) return;
          if (state.status === 'cancelled') {
            await store.saveJob(id, state);
            return;
          }
          await knex(tables.jobs.table)
            .where({ [tables.jobs.id]: Number(id) })
            .andWhereNot(tables.jobs.status, 'cancelled')
            .andWhereNot((qb) =>
              qb.where(tables.jobs.status, 'paused').andWhere(tables.jobs.pauseReason, 'user'),
            )
            .update({
              [tables.jobs.status]: state.status,
              [tables.jobs.pauseReason]: state.pauseReason ?? null,
            });
        },
      };

      const guardedLock: JobLock = {
        acquire: () => lock.acquire(),
        release: async () => {
          if (keepLockOnDetach || lockLost) {
            lock.stopHeartbeat();
            return;
          }
          await lock.release();
        },
      };

      const activeRunner = createJobRunner({
        jobId: String(jobId),
        store: guardedStore,
        lock: guardedLock,
        clock: {
          sleep: (ms) =>
            ms <= 0 || detached || lockLost
              ? Promise.resolve()
              : new Promise<void>((resolve) => {
                  const finish = () => {
                    clock.clearTimeout(t);
                    sleepers.delete(finish);
                    resolve();
                  };
                  const t = clock.setTimeout(finish, ms);
                  sleepers.add(finish);
                }),
        },
        memory: memoryProbe,
        processItem: (item: JobItem) => processItem(Number(item.id), jobId, jobParams),
        concurrency: settings.concurrency,
        delayBetweenFilesMs: settings.delayBetweenFilesMs,
        heapPauseRatio: settings.heapPauseRatio,
        heapResumeRatio: settings.heapResumeRatio,
        heapPollMs: settings.heapPollMs,
      });
      runner = activeRunner;

      let runOutcome: string | undefined;
      const done = activeRunner
        .run()
        .then((res) => {
          runOutcome = res;
        })
        .catch((err: unknown) => {
          if (!detached) onError?.(jobId, err);
        })
        .finally(() => {
          abortSleep();
          if (active?.jobId === jobId) active = null;
          if (stopped) return;
          if (runOutcome === 'queued' || lockLost) {
            scheduleRetry(settings.lockRetryMs);
          } else {
            triggerDrain();
          }
        });

      active = {
        jobId,
        runner: activeRunner,
        abortSleep,
        detach: (releaseLock) => {
          detached = true;
          keepLockOnDetach = !releaseLock;
          if (!releaseLock) lock.stopHeartbeat();
          activeRunner.abort();
          abortSleep();
        },
        done,
      };
    } finally {
      draining = false;
    }
  };

  const view = async (jobId: number): Promise<JobView | null> => {
    const job = (await knex(tables.jobs.table)
      .where({ [tables.jobs.id]: jobId })
      .first()) as Record<string, unknown> | undefined;
    if (!job) return null;

    const rows = (await knex(tables.jobItems.table)
      .where({ [tables.jobItems.jobId]: jobId })
      .orderBy(tables.jobItems.id, 'asc')) as Array<Record<string, unknown>>;

    const fileIds = rows.map((r) => Number(r[tables.jobItems.fileId]));
    const names = new Map<number, string>();
    if (tables.files && fileIds.length) {
      const files = (await knex(tables.files.table)
        .whereIn(tables.files.id, fileIds)
        .select(tables.files.id, tables.files.name)) as Array<Record<string, unknown>>;
      for (const f of files) {
        names.set(Number(f[tables.files.id]), String(f[tables.files.name]));
      }
    }

    const counts: JobCounts = { total: rows.length, pending: 0, done: 0, skipped: 0, failed: 0 };
    const items: JobItemView[] = rows.map((r) => {
      const status = r[tables.jobItems.status] as ItemStatus;
      counts[status]++;
      const fileId = Number(r[tables.jobItems.fileId]);
      const item: JobItemView = { fileId, status };
      const fileName = names.get(fileId);
      if (fileName !== undefined) item.fileName = fileName;
      const reason = r[tables.jobItems.reason];
      if (reason !== null && reason !== undefined) item.reason = String(reason);
      return item;
    });

    const result: JobView = {
      id: Number(job[tables.jobs.id]),
      status: job[tables.jobs.status] as JobStatus,
      counts,
      items,
    };
    const pauseReason = job[tables.jobs.pauseReason];
    if (pauseReason !== null && pauseReason !== undefined) {
      result.pauseReason = pauseReason as PauseReason;
    }
    const params = parseJobParams(job[tables.jobs.params]);
    if (params !== undefined) {
      result.params = params;
    }
    return result;
  };

  return {
    async create(fileIds: number[], params?: Record<string, unknown>): Promise<number> {
      const unique = [...new Set(fileIds)];
      const eligible: number[] = [];
      for (const id of unique) {
        if (await isCandidate(id)) eligible.push(id);
      }

      const jobId = await knex.transaction(async (trx) => {
        const inserted = await trx(tables.jobs.table)
          .insert({
            [tables.jobs.status]: 'queued',
            [tables.jobs.params]: params !== undefined ? JSON.stringify(params) : null,
          })
          .returning(tables.jobs.id);

        const first = inserted[0] as Record<string, unknown> | number;
        const id = typeof first === 'object' && first !== null ? Number(first[tables.jobs.id]) : Number(first);

        if (eligible.length) {
          await trx(tables.jobItems.table).insert(
            eligible.map((fileId) => ({
              [tables.jobItems.jobId]: id,
              [tables.jobItems.fileId]: fileId,
              [tables.jobItems.status]: 'pending',
            })),
          );
        }
        return id;
      });

      triggerDrain();
      return jobId;
    },

    async control(jobId: number, action: JobControlAction): Promise<JobView | null> {
      const job = (await knex(tables.jobs.table)
        .where({ [tables.jobs.id]: jobId })
        .first()) as Record<string, unknown> | undefined;
      if (!job) return null;

      const status = job[tables.jobs.status] as JobStatus;
      if (status === 'completed' || status === 'cancelled') return view(jobId);

      if (action === 'pause') {
        const updated = await knex(tables.jobs.table)
          .where({ [tables.jobs.id]: jobId })
          .whereIn(tables.jobs.status, ['queued', 'running', 'paused'])
          .update({
            [tables.jobs.status]: 'paused',
            [tables.jobs.pauseReason]: 'user',
          });
        if (updated > 0 && active?.jobId === jobId) {
          active.runner.pause();
        }
      } else if (action === 'resume') {
        if (active?.jobId === jobId) {
          const updated = await knex(tables.jobs.table)
            .where({ [tables.jobs.id]: jobId, [tables.jobs.status]: 'paused' })
            .update({
              [tables.jobs.status]: 'running',
              [tables.jobs.pauseReason]: null,
            });
          if (updated > 0) active.runner.resume();
        } else {
          const updated = await knex(tables.jobs.table)
            .where({ [tables.jobs.id]: jobId, [tables.jobs.status]: 'paused' })
            .update({
              [tables.jobs.status]: 'queued',
              [tables.jobs.pauseReason]: null,
            });
          if (updated > 0) triggerDrain();
        }
      } else if (action === 'cancel') {
        const updated = await knex(tables.jobs.table)
          .where({ [tables.jobs.id]: jobId })
          .whereNotIn(tables.jobs.status, ['completed', 'cancelled'])
          .update({
            [tables.jobs.status]: 'cancelled',
            [tables.jobs.pauseReason]: null,
          });
        if (updated > 0 && active?.jobId === jobId) {
          active.runner.cancel();
          active.abortSleep();
        }
      }

      return view(jobId);
    },

    view,

    async list(limit = 10): Promise<JobView[]> {
      const rows = (await knex(tables.jobs.table)
        .orderBy(tables.jobs.id, 'desc')
        .limit(limit)) as Array<Record<string, unknown>>;
      const views = await Promise.all(rows.map((r) => view(Number(r[tables.jobs.id]))));
      return views.filter((v): v is JobView => v !== null);
    },

    async start(): Promise<void> {
      if (stopped) return;
      await drain();
    },

    async stop(stopOpts: { releaseLock?: boolean } = {}): Promise<void> {
      const releaseLock = stopOpts.releaseLock ?? true;
      stopped = true;
      clearRetry();
      const current = active;
      if (current) {
        current.detach(releaseLock);
        await current.done;
      }
    },
  };
}

/**
 * Resolves `BulkJobTables` from a Strapi-agnostic metadata port using the shared
 * content-type UIDs defined in core, falling back to standard snake_case columns.
 */
export function resolveBulkJobTables(
  metadata: TableMetadataPort,
  opts: { fileUid?: string } = {},
): BulkJobTables {
  const tableOf = (uid: string, fallback: string): string => metadata.get(uid)?.tableName ?? fallback;
  const colOf = (uid: string, attr: string, fallback: string): string =>
    metadata.get(uid)?.attributes?.[attr]?.columnName ?? fallback;

  const tables: BulkJobTables = {
    jobs: {
      table: tableOf(JOB_UID, 'webpify_jobs'),
      columns: {
        id: colOf(JOB_UID, 'id', 'id'),
        status: colOf(JOB_UID, 'status', 'status'),
        pauseReason: colOf(JOB_UID, 'pauseReason', 'pause_reason'),
        params: colOf(JOB_UID, 'params', 'params'),
      },
    },
    jobItems: {
      table: tableOf(JOB_ITEM_UID, 'webpify_job_items'),
      columns: {
        id: colOf(JOB_ITEM_UID, 'id', 'id'),
        jobId: colOf(JOB_ITEM_UID, 'jobId', 'job_id'),
        fileId: colOf(JOB_ITEM_UID, 'fileId', 'file_id'),
        status: colOf(JOB_ITEM_UID, 'status', 'status'),
        reason: colOf(JOB_ITEM_UID, 'reason', 'reason'),
      },
    },
    locks: {
      table: tableOf(LOCK_UID, 'webpify_locks'),
      columns: {
        name: colOf(LOCK_UID, 'name', 'name'),
        ownerId: colOf(LOCK_UID, 'ownerId', 'owner_id'),
        heartbeatAt: colOf(LOCK_UID, 'heartbeatAt', 'heartbeat_at'),
        expiresAt: colOf(LOCK_UID, 'expiresAt', 'expires_at'),
      },
    },
  };

  if (opts.fileUid && metadata.get(opts.fileUid)) {
    tables.files = {
      table: tableOf(opts.fileUid, 'files'),
      columns: {
        id: colOf(opts.fileUid, 'id', 'id'),
        name: colOf(opts.fileUid, 'name', 'name'),
      },
    };
  }

  return tables;
}

export interface LazyBulkConversionJobOptions {
  getKnex: () => Knex;
  getMetadata: () => TableMetadataPort;
  fileUid?: string;
  processItem(fileId: number, jobId: number, params?: Record<string, unknown>): Promise<ItemOutcome>;
  isCandidate(fileId: number): Promise<boolean> | boolean;
  settings?: BulkConversionJobOptions['settings'];
  clock?: JobClock;
  getMemoryProbe?: () => unknown;
  ownerId?: string;
  lockName?: string;
  logError?: (message: string) => void;
}

/**
 * Lazy-singleton wrapper around `createBulkConversionJob` for adapters whose DB
 * connection and table metadata are only ready after plugin registration.
 */
export function createLazyBulkConversionJob(opts: LazyBulkConversionJobOptions): BulkConversionJob {
  let instance: BulkConversionJob | null = null;
  const get = (): BulkConversionJob => {
    if (!instance) {
      instance = createBulkConversionJob({
        knex: opts.getKnex(),
        tables: resolveBulkJobTables(opts.getMetadata(), { fileUid: opts.fileUid }),
        processItem: opts.processItem,
        isCandidate: opts.isCandidate,
        settings: opts.settings,
        clock: opts.clock,
        memoryProbe: normalizeMemoryProbe(opts.getMemoryProbe?.()),
        ownerId: opts.ownerId,
        lockName: opts.lockName,
        onError: opts.logError
          ? (jobId, err) => {
              const message = err instanceof Error ? err.message : String(err);
              opts.logError!(`[webpify] job ${jobId} crashed: ${message}`);
            }
          : undefined,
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
    stop: (stopOpts) => (instance ? instance.stop(stopOpts) : Promise.resolve()),
  };
}
