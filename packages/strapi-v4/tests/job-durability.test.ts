import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, bootRemotePod, type RemotePod, type TestApp } from './helpers/app';
import { makeNoisePng } from './helpers/images';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FINAL = ['completed', 'cancelled'];

const fast = {
  convertOnUpload: false,
  delayBetweenFilesMs: 250,
  heapPollMs: 100,
  lockTtlMs: 1500,
  lockHeartbeatMs: 250,
  jobPollMs: 250,
};

async function until<T>(fn: () => Promise<T | false | undefined>, what: string, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const view = async (t: Pick<TestApp, 'agent' | 'adminToken'>, id: number) =>
  (await t.agent.get(`/webpify/jobs/${id}`).set(auth(t.adminToken))).body.data;
const act = (t: Pick<TestApp, 'agent' | 'adminToken'>, id: number, action: 'pause' | 'resume' | 'cancel') =>
  t.agent.post(`/webpify/jobs/${id}/${action}`).set(auth(t.adminToken));
const finished = (t: Pick<TestApp, 'agent' | 'adminToken'>, id: number, what = 'job to finish') =>
  until(async () => {
    const v = await view(t, id);
    return FINAL.includes(v.status) && v;
  }, what);
const uploadPngs = async (t: Pick<TestApp, 'upload'>, n: number, prefix: string) => {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const res = await t.upload(await makeNoisePng(120, 90), { filename: `${prefix}-${i}.png`, contentType: 'image/png' });
    ids.push(res.body[0].id);
  }
  return ids;
};
const start = async (t: Pick<TestApp, 'agent' | 'adminToken'>, fileIds: number[]) => {
  const res = await t.agent.post('/webpify/jobs').set(auth(t.adminToken)).send({ fileIds });
  expect(res.status).toBe(202);
  return res.body.data.id as number;
};
const copies = async (t: TestApp, prefix: string) =>
  (await t.strapi.db.query('plugin::upload.file').findMany({ where: { name: { $startsWith: prefix }, ext: '.webp' } }))
    .length as number;

describe('job controls: pause / resume / cancel', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: fast });
  });
  afterAll(() => t.destroy());

  it('pauses, resumes and cancels a running job from the API', async () => {
    const id = await start(t, await uploadPngs(t, 6, 'ctl'));
    await until(async () => (await view(t, id)).counts.done >= 1, 'first file');

    expect((await act(t, id, 'pause')).status).toBe(200);
    const paused = await until(async () => {
      const v = await view(t, id);
      return v.status === 'paused' && v;
    }, 'paused');
    expect(paused.pauseReason).toBe('user');
    await sleep(900);
    expect((await view(t, id)).counts.done).toBe(paused.counts.done);

    expect((await act(t, id, 'resume')).status).toBe(200);
    const done = await finished(t, id, 'completion');
    expect(done.status).toBe('completed');
    expect(done.counts).toMatchObject({ done: 6, pending: 0 });

    const second = await start(t, await uploadPngs(t, 6, 'ctl2'));
    await until(async () => (await view(t, second)).counts.done >= 1, 'first file of second job');
    expect((await act(t, second, 'cancel')).status).toBe(200);
    const cancelled = await finished(t, second, 'cancelled');
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.counts.pending).toBeGreaterThan(0);

    expect((await act(t, 999999, 'pause')).status).toBe(404);
    expect((await act(t, second, 'pause')).status).toBe(409);

    const listed = await t.agent.get('/webpify/jobs').set(auth(t.adminToken));
    expect(listed.status).toBe(200);
    expect(listed.body.data[0].id).toBe(second);

    const reader = await t.createLimitedAdmin(['plugin::webpify.read'], 'durability-reader@example.com');
    expect((await t.agent.get('/webpify/jobs').set(auth(reader))).status).toBe(200);
    expect((await t.agent.post(`/webpify/jobs/${second}/pause`).set(auth(reader))).status).toBe(403);
  });

  it('shows why a file was skipped or failed', async () => {
    const ids = await uploadPngs(t, 3, 'why');
    // Remove stored file for ids[2] on disk so conversion fails with a reason.
    const file2 = await t.findFile(ids[2]!);
    const publicDir = t.strapi.dirs?.static?.public ?? path.join(t.strapi.dirs.app.root, 'public');
    fs.unlinkSync(path.join(publicDir, file2.url));

    const id = await start(t, ids);
    // Delete ids[1] from DB while ids[0] is being processed / delayed.
    await t.strapi.entityService.delete('plugin::upload.file', ids[1]);
    const v = await finished(t, id);
    expect(v.items.find((i: any) => i.fileId === ids[0])).toMatchObject({ status: 'done' });
    expect(v.items.find((i: any) => i.fileId === ids[1])).toMatchObject({ status: 'skipped', reason: 'missing' });
    const failed = v.items.find((i: any) => i.fileId === ids[2]);
    expect(failed.status).toBe('failed');
    expect(failed.reason).toBeTruthy();
  });
});

describe('heap guard', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { ...fast, heapPauseRatio: 0.7, heapResumeRatio: 0.5 } });
  });
  afterEach(() => {
    delete (globalThis as any).__webpifyMemory;
  });
  afterAll(() => t.destroy());

  it('pauses above the pause ratio and resumes once memory drops below the resume ratio', async () => {
    const id = await start(t, await uploadPngs(t, 5, 'heap'));
    await until(async () => (await view(t, id)).counts.done >= 1, 'first file');

    (globalThis as any).__webpifyMemory = () => ({ used: 80, limit: 100 });
    const paused = await until(async () => {
      const v = await view(t, id);
      return v.status === 'paused' && v;
    }, 'heap pause');
    expect(paused.pauseReason).toBe('heap');

    // between the two ratios it stays paused (hysteresis)
    (globalThis as any).__webpifyMemory = () => ({ used: 60, limit: 100 });
    await sleep(600);
    const still = await view(t, id);
    expect(still.status).toBe('paused');
    expect(still.counts.done).toBe(paused.counts.done);

    (globalThis as any).__webpifyMemory = () => ({ used: 30, limit: 100 });
    const done = await finished(t, id, 'resume after heap drop');
    expect(done.counts.done).toBe(5);
  });
});

describe('two pods on one database', () => {
  let b: TestApp;
  let a: RemotePod;
  beforeAll(async () => {
    b = await bootApp({ webpifyConfig: fast });
    a = await bootRemotePod({ webpifyConfig: fast, databaseFile: b.databaseFile });
  }, 60000);
  afterAll(async () => {
    await a?.kill();
    await b?.destroy();
  });

  it('runs a job on exactly one pod, and the other takes over after the owner dies', async () => {
    const id = await start(a, await uploadPngs(a, 8, 'pods'));
    const first = await until(async () => {
      const v = await view(a, id);
      return v.counts.done >= 1 && v;
    }, 'first file');
    expect(first.owner).toBeTruthy();
    await sleep(700); // pod B polls several times meanwhile
    expect((await view(a, id)).owner).toBe(first.owner);

    // the owner pod dies (SIGKILL) without releasing anything
    await a.kill();
    const adopted = await until(async () => {
      const v = await view(b, id);
      return v.owner && v.owner !== first.owner && v;
    }, 'takeover after heartbeat timeout');
    expect(adopted.owner).not.toBe(first.owner);

    const done = await finished(b, id, 'completion on pod B');
    expect(done.counts).toMatchObject({ done: 8, failed: 0, pending: 0 });
    expect(await copies(b, 'pods-')).toBe(8);
  });
});
