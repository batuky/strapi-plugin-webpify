import { describe, expect, it } from 'vitest';
import {
  createJobRunner,
  type JobItem,
  type JobStatus,
  type JobStore,
  type RunnerOptions,
} from '../src/index';

function fakeStore(ids: string[], preset: Partial<Record<string, JobItem>> = {}) {
  const items = new Map<string, JobItem>(
    ids.map((id) => [id, preset[id] ?? { id, status: 'pending' }]),
  );
  const jobStates: Array<{ status: JobStatus; pauseReason?: string }> = [];
  const store: JobStore = {
    async loadItems() {
      return [...items.values()].map((i) => ({ ...i }));
    },
    async saveItem(_job, item) {
      items.set(item.id, { ...item });
    },
    async saveJob(_job, state) {
      jobStates.push(state);
    },
  };
  return { store, items, jobStates };
}

function fakeClock() {
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      async sleep(ms: number) {
        sleeps.push(ms);
      },
    },
  };
}

const okLock = { acquire: async () => true, release: async () => {} };
const lowMem = { read: () => ({ used: 10, limit: 100 }) };

function setup(ids: string[], over: Partial<RunnerOptions> = {}, preset = {}) {
  const s = fakeStore(ids, preset);
  const c = fakeClock();
  const processed: string[] = [];
  const runner = createJobRunner({
    jobId: 'j1',
    store: s.store,
    lock: okLock,
    clock: c.clock,
    memory: lowMem,
    processItem: async (item) => {
      processed.push(item.id);
      return { status: 'done' };
    },
    ...over,
  });
  return { ...s, ...c, processed, runner };
}

describe('job runner', () => {
  it('processes items in order, waiting between files, and completes', async () => {
    const t = setup(['a', 'b', 'c']);
    const result = await t.runner.run();
    expect(result).toBe('completed');
    expect(t.processed).toEqual(['a', 'b', 'c']);
    expect(t.sleeps).toEqual([200, 200, 200]);
    expect([...t.items.values()].map((i) => i.status)).toEqual(['done', 'done', 'done']);
    expect(t.jobStates.map((s) => s.status)).toEqual(['running', 'completed']);
  });

  it('marks a throwing item failed with reason and continues', async () => {
    const t = setup(['a', 'b'], {
      processItem: async (item) => {
        if (item.id === 'a') throw new Error('boom');
        return { status: 'done' };
      },
    });
    expect(await t.runner.run()).toBe('completed');
    expect(t.items.get('a')).toMatchObject({ status: 'failed', reason: 'boom' });
    expect(t.items.get('b')?.status).toBe('done');
  });

  it('records skipped items with their reason', async () => {
    const t = setup(['a'], {
      processItem: async () => ({ status: 'skipped', reason: 'already-webp' }),
    });
    await t.runner.run();
    expect(t.items.get('a')).toMatchObject({ status: 'skipped', reason: 'already-webp' });
  });

  it('does not reprocess items that are already settled (idempotent restart)', async () => {
    const t = setup(
      ['a', 'b', 'c'],
      {},
      {
        a: { id: 'a', status: 'done' },
        b: { id: 'b', status: 'failed', reason: 'x' },
      },
    );
    await t.runner.run();
    expect(t.processed).toEqual(['c']);
  });

  it('does not run when the lock cannot be acquired', async () => {
    const t = setup(['a'], { lock: { acquire: async () => false, release: async () => {} } });
    expect(await t.runner.run()).toBe('queued');
    expect(t.processed).toEqual([]);
    expect(t.jobStates).toEqual([]);
  });

  it('releases the lock after finishing', async () => {
    let released = 0;
    const t = setup(['a'], {
      lock: { acquire: async () => true, release: async () => void released++ },
    });
    await t.runner.run();
    expect(released).toBe(1);
  });

  it('honours concurrency', async () => {
    let active = 0;
    let peak = 0;
    const t = setup(['a', 'b', 'c', 'd'], {
      concurrency: 2,
      processItem: async () => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        await Promise.resolve();
        active--;
        return { status: 'done' };
      },
    });
    await t.runner.run();
    expect(peak).toBe(2);
  });

  it('pauses on heap pressure and resumes below the resume ratio', async () => {
    // reads: item a clearance 60 ok; item b clearance 80 pauses; polls 75, 60 stay paused; 40 resumes
    const readings = [60, 80, 75, 60, 40, 40, 40, 40];
    let i = 0;
    const t = setup(['a', 'b'], {
      memory: { read: () => ({ used: readings[Math.min(i++, readings.length - 1)]!, limit: 100 }) },
    });
    expect(await t.runner.run()).toBe('completed');
    expect(t.processed).toEqual(['a', 'b']);
    expect(t.jobStates.map((s) => s.status)).toEqual([
      'running',
      'paused',
      'running',
      'completed',
    ]);
    expect(t.jobStates[1]?.pauseReason).toBe('heap');
  });

  it('pause and resume commands hold and release processing', async () => {
    let t!: ReturnType<typeof setup>;
    t = setup(['a', 'b'], {
      processItem: async (item) => {
        t.processed.push(item.id);
        if (item.id === 'a') t.runner.pause();
        return { status: 'done' };
      },
    });
    const done = t.runner.run();
    await new Promise((r) => setTimeout(r, 10));
    expect(t.processed).toEqual(['a']);
    expect(t.runner.status()).toBe('paused');
    t.runner.resume();
    expect(await done).toBe('completed');
    expect(t.processed).toEqual(['a', 'b']);
    expect(t.jobStates.find((s) => s.status === 'paused')?.pauseReason).toBe('user');
  });

  it('cancel stops remaining items from being processed', async () => {
    let t!: ReturnType<typeof setup>;
    t = setup(['a', 'b', 'c'], {
      processItem: async (item) => {
        t.processed.push(item.id);
        t.runner.cancel();
        return { status: 'done' };
      },
    });
    expect(await t.runner.run()).toBe('cancelled');
    expect(t.processed).toEqual(['a']);
    expect(t.items.get('b')?.status).toBe('pending');
  });

  it('cancel while paused ends the run', async () => {
    let t!: ReturnType<typeof setup>;
    t = setup(['a', 'b'], {
      processItem: async (item) => {
        t.processed.push(item.id);
        t.runner.pause();
        return { status: 'done' };
      },
    });
    const done = t.runner.run();
    await new Promise((r) => setTimeout(r, 10));
    t.runner.cancel();
    expect(await done).toBe('cancelled');
    expect(t.processed).toEqual(['a']);
  });
});
