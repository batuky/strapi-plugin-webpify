import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makeNoisePng } from './helpers/images';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const config = {
  convertOnUpload: false,
  delayBetweenFilesMs: 250,
  lockTtlMs: 1000,
  lockHeartbeatMs: 200,
  jobPollMs: 200,
};

describe('pod restart', () => {
  let t: TestApp | undefined;
  let dbDir: string | undefined;
  afterAll(async () => {
    await t?.destroy();
    if (dbDir) {
      try {
        fs.rmSync(dbDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it('continues where it stopped and never makes a second WebP copy', async () => {
    const first = await bootApp({ webpifyConfig: config });
    dbDir = path.dirname(first.databaseFile);
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) {
      const up = await first.upload(await makeNoisePng(120, 90), { filename: `rs-${i}.png`, contentType: 'image/png' });
      ids.push(up.body[0].id);
    }
    const res = await first.agent.post('/webpify/jobs').set(auth(first.adminToken)).send({ fileIds: ids });
    const id = res.body.data.id;
    const get = async (app: TestApp) => (await app.agent.get(`/webpify/jobs/${id}`).set(auth(app.adminToken))).body.data;
    for (let i = 0; i < 200 && (await get(first)).counts.done < 2; i++) await sleep(50);
    const before = (await get(first)).counts.done;
    expect(before).toBeGreaterThanOrEqual(2);
    expect(before).toBeLessThan(6);

    await first.destroy({ keepDb: true }); // process "dies" mid-job
    t = await bootApp({ webpifyConfig: config, databaseFile: first.databaseFile });

    let v = await get(t);
    for (let i = 0; i < 400 && v.status !== 'completed'; i++) {
      await sleep(50);
      v = await get(t);
    }
    expect(v.status).toBe('completed');
    expect(v.counts).toMatchObject({ done: 6, failed: 0, pending: 0 });
    const webps = await t.strapi.db
      .query('plugin::upload.file')
      .findMany({ where: { name: { $startsWith: 'rs-' }, ext: '.webp' } });
    expect(webps).toHaveLength(6);
    const pairs = await t.strapi.db.query('plugin::webpify.pair').findMany({ where: { originalId: { $in: ids } } });
    expect(pairs).toHaveLength(6);
  });
});
