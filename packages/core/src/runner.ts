export type JobStatus = 'queued' | 'running' | 'paused' | 'completed' | 'cancelled';
export type PauseReason = 'user' | 'heap';
export type ItemStatus = 'pending' | 'done' | 'skipped' | 'failed';

export interface JobItem {
  id: string;
  status: ItemStatus;
  reason?: string;
}

export interface JobState {
  status: JobStatus;
  pauseReason?: PauseReason;
}

/** Persistence seam: the version adapters back this with the database. */
export interface JobStore {
  loadItems(jobId: string): Promise<JobItem[]>;
  saveItem(jobId: string, item: JobItem): Promise<void>;
  saveJob(jobId: string, state: JobState): Promise<void>;
  loadJob?(jobId: string): Promise<JobState | null>;
}

/** Cross-instance lock seam. Heartbeat/renewal is the adapter's concern. */
export interface JobLock {
  acquire(): Promise<boolean>;
  release(): Promise<void>;
}

export interface Clock {
  sleep(ms: number): Promise<void>;
}

export interface MemoryProbe {
  /** `limit` comes from v8 `heap_size_limit`. */
  read(): { used: number; limit: number };
}

export type ItemOutcome = { status: 'done' } | { status: 'skipped'; reason: string };

export interface RunnerOptions {
  jobId: string;
  store: JobStore;
  lock: JobLock;
  clock: Clock;
  memory: MemoryProbe;
  /** Per-file step; throwing marks the item failed. Strapi-specific work plugs in here. */
  processItem(item: JobItem): Promise<ItemOutcome>;
  concurrency?: number;
  delayBetweenFilesMs?: number;
  heapPauseRatio?: number;
  heapResumeRatio?: number;
  /** How long to wait between memory checks while heap-paused. */
  heapPollMs?: number;
}

export interface JobRunner {
  /** Runs until completed or cancelled; resolves 'queued' if the lock was not obtained. */
  run(): Promise<JobStatus>;
  pause(): void;
  resume(): void;
  cancel(): void;
  abort(): void;
  status(): JobStatus;
}

export function createJobRunner(opts: RunnerOptions): JobRunner {
  const {
    jobId,
    store,
    lock,
    clock,
    memory,
    processItem,
    concurrency = 1,
    delayBetweenFilesMs = 200,
    heapPauseRatio = 0.7,
    heapResumeRatio = 0.5,
    heapPollMs = 1000,
  } = opts;

  let status: JobStatus = 'queued';
  let cancelled = false;
  let aborted = false;
  let userPaused = false;
  let waiters = new Set<() => void>();

  const notify = () => {
    const current = waiters;
    waiters = new Set();
    current.forEach((w) => w());
  };
  const waitForSignal = () => new Promise<void>((resolve) => waiters.add(resolve));

  const syncExternalState = async (): Promise<void> => {
    if (aborted || cancelled || !store.loadJob) return;
    const remote = await store.loadJob(jobId);
    if (!remote) return;
    if (remote.status === 'cancelled') {
      cancelled = true;
      aborted = true;
      notify();
    } else if (!userPaused && remote.status === 'paused' && remote.pauseReason === 'user') {
      aborted = true;
      notify();
    }
  };

  const ratio = () => {
    const { used, limit } = memory.read();
    return used / limit;
  };

  const setState = async (next: JobStatus, pauseReason?: PauseReason) => {
    if (status === next && next !== 'paused') return;
    status = next;
    await store.saveJob(jobId, pauseReason ? { status: next, pauseReason } : { status: next });
  };

  // Shared so concurrent workers make one paused/running transition.
  let heapGate: Promise<void> | null = null;
  const awaitClearance = async (): Promise<void> => {
    while (!cancelled && !aborted) {
      await syncExternalState();
      if (cancelled || aborted) return;
      if (userPaused) {
        if (status !== 'paused') await setState('paused', 'user');
        if (userPaused && !cancelled && !aborted) await waitForSignal();
        continue;
      }
      if (ratio() >= heapPauseRatio) {
        if (!heapGate) {
          heapGate = (async () => {
            await setState('paused', 'heap');
            do {
              await clock.sleep(heapPollMs);
              await syncExternalState();
            } while (!cancelled && !aborted && !userPaused && ratio() >= heapResumeRatio);
          })().finally(() => {
            heapGate = null;
          });
        }
        await heapGate;
        continue;
      }
      if (status === 'paused') await setState('running');
      return;
    }
  };

  async function run(): Promise<JobStatus> {
    if (!(await lock.acquire())) return 'queued';
    try {
      await syncExternalState();
      if (aborted) return status;
      const pending = (await store.loadItems(jobId)).filter((i) => i.status === 'pending');
      await setState('running');
      let next = 0;
      const worker = async () => {
        while (true) {
          await awaitClearance();
          if (cancelled || aborted || next >= pending.length) return;
          const item = pending[next++]!;
          let settled: JobItem;
          try {
            const outcome = await processItem(item);
            settled =
              outcome.status === 'skipped'
                ? { id: item.id, status: 'skipped', reason: outcome.reason }
                : { id: item.id, status: 'done' };
          } catch (err) {
            settled = {
              id: item.id,
              status: 'failed',
              reason: err instanceof Error ? err.message : String(err),
            };
          }
          await store.saveItem(jobId, settled);
          if (!cancelled && !aborted) await clock.sleep(delayBetweenFilesMs);
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
      if (!aborted) {
        await setState(cancelled ? 'cancelled' : 'completed');
      }
      return status;
    } finally {
      await lock.release();
    }
  }

  return {
    run,
    status: () => status,
    pause() {
      userPaused = true;
    },
    resume() {
      userPaused = false;
      notify();
    },
    cancel() {
      cancelled = true;
      notify();
    },
    abort() {
      aborted = true;
      notify();
    },
  };
}
