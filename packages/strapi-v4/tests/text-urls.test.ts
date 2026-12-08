import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makeNoisePng } from './helpers/images';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ARTICLE = 'api::article.article';

describe('in-text Usage migration (v4)', () => {
  let t: TestApp;
  let n = 0;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { convertOnUpload: false, delayBetweenFilesMs: 0 } });
  });
  afterAll(() => t.destroy());

  const png = async () => {
    const name = `txt-${++n}.png`;
    return (await t.upload(await makeNoisePng(400, 300), { filename: name, contentType: 'image/png' })).body[0];
  };
  const copyOf = async (o: { name: string }) =>
    (await t.strapi.db.query('plugin::upload.file').findMany({ where: { name: o.name.replace(/\.png$/, '.webp') } }))[0];

  async function runJob(body: unknown) {
    const started = await t.agent.post('/webpify/jobs').set(auth(t.adminToken)).send(body as object);
    expect(started.status).toBe(202);
    for (let i = 0; i < 300; i++) {
      const res = await t.agent.get(`/webpify/jobs/${started.body.data.id}`).set(auth(t.adminToken));
      if (['completed', 'cancelled'].includes(res.body.data.status)) return res.body.data;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('job did not finish');
  }
  const load = (id: number) =>
    t.strapi.entityService.findOne(ARTICLE, id, {
      populate: { hero: true, blocksList: true, sections: true },
    });
  const usageCount = (id: number): Promise<number> =>
    t.strapi.plugin('webpify').service('usage').count(id);

  it('rewrites main and format URLs in string, richtext, json, custom fields and component text; other files untouched', async () => {
    const o = await png();
    const other = await png();
    const thumb = o.formats.thumbnail.url;
    const article = await t.strapi.entityService.create(ARTICLE, {
      data: {
        title: `cover ${o.url}`,
        body: `<p><img src="${o.url}"> <img src="${thumb}"> <img src="${other.url}"></p>`,
        editor: `<figure><img src="${o.url}" data-thumb="${thumb}"></figure>`,
        meta: { nested: { html: `see ${o.url}` }, list: [thumb, other.url] },
        hero: { text: `hero ${o.url}`, richJson: { url: o.url, other: other.url } },
        blocksList: [{ text: `blk ${thumb}` }],
        sections: [{ __component: 'shared.image-block', text: `dz ${o.url}` }],
      },
    });

    const job = await runJob({ fileIds: [o.id] });
    expect(job.counts).toMatchObject({ done: 1, failed: 0 });

    const copy = await copyOf(o);
    const a = await load(article.id);
    expect(a.title).toBe(`cover ${copy.url}`);
    expect(a.body).toBe(`<p><img src="${copy.url}"> <img src="${copy.formats.thumbnail.url}"> <img src="${other.url}"></p>`);
    expect(a.editor).toBe(`<figure><img src="${copy.url}" data-thumb="${copy.formats.thumbnail.url}"></figure>`);
    expect(a.meta).toEqual({ nested: { html: `see ${copy.url}` }, list: [copy.formats.thumbnail.url, other.url] });
    expect(a.hero.text).toBe(`hero ${copy.url}`);
    expect(a.hero.richJson).toEqual({ url: copy.url, other: other.url });
    expect(a.blocksList[0].text).toBe(`blk ${copy.formats.thumbnail.url}`);
    expect(a.sections[0].text).toBe(`dz ${copy.url}`);
  });

  it('reports entries that only use the Original in text via afterMigrate and webpify.migrated', async () => {
    const o = await png();
    const article = await t.strapi.entityService.create(ARTICLE, {
      data: { title: 'only text', blocksList: [{ text: o.url }] },
    });
    const calls: any[] = [];
    const events: any[] = [];
    (globalThis as any).__webpifyAfterMigrate = (ctx: any) => calls.push(ctx);
    const onMigrated = (payload: any) => events.push(payload);
    t.strapi.eventHub.on('webpify.migrated', onMigrated);
    try {
      await runJob({ fileIds: [o.id] });
    } finally {
      delete (globalThis as any).__webpifyAfterMigrate;
      t.strapi.eventHub.off('webpify.migrated', onMigrated);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].entries).toEqual([{ uid: ARTICLE, id: article.id }]);
    expect(events).toHaveLength(1);
    expect(events[0].entries).toEqual([{ uid: ARTICLE, id: article.id }]);
  });

  it('scans tables in pages: rows beyond the first 500 are rewritten too', async () => {
    const o = await png();
    const rows = Array.from({ length: 1100 }, (_, i) => ({ title: `bulk ${i}`, body: i % 2 ? `x ${o.url}` : 'nothing' }));
    for (let i = 0; i < rows.length; i += 100) await t.strapi.db.connection('articles').insert(rows.slice(i, i + 100));
    await runJob({ fileIds: [o.id] });
    const copy = await copyOf(o);
    const left = await t.strapi.db.connection('articles').where('body', 'like', `%${o.url}%`).count({ c: '*' });
    expect(Number(left[0].c)).toBe(0);
    const moved = await t.strapi.db.connection('articles').where('body', 'like', `%${copy.url}%`).count({ c: '*' });
    expect(Number(moved[0].c)).toBe(550);
    expect(await usageCount(o.id)).toBe(0);
    expect(await usageCount(copy.id)).toBe(550);
  });

  it('rolls text changes back when the file fails', async () => {
    const o = await png();
    const article = await t.strapi.entityService.create(ARTICLE, { data: { title: 'rb', body: `t ${o.url}` } });
    const db = t.strapi.db;
    const realQuery = db.query.bind(db);
    db.query = (uid: string) =>
      uid === 'plugin::webpify.pair'
        ? { ...realQuery(uid), create: async () => { throw new Error('disk full'); } }
        : realQuery(uid);
    let job;
    try {
      job = await runJob({ fileIds: [o.id] });
    } finally {
      db.query = realQuery;
    }
    expect(job.counts).toMatchObject({ failed: 1, done: 0 });
    expect((await load(article.id)).body).toBe(`t ${o.url}`);
    expect(await usageCount(o.id)).toBe(1);
  });

  it('counts in-text usages (main, format, component, custom field) alongside media usages and drops to 0 after migration', async () => {
    const o = await png();
    const other = await png();
    const thumb = o.formats.thumbnail.url;
    await t.strapi.entityService.create(ARTICLE, {
      data: {
        title: 'usage-count',
        cover: o.id,
        body: `<p><img src="${o.url}"> <img src="${other.url}"></p>`,
        editor: `<img src="${thumb}">`,
        hero: { text: `hero ${thumb}`, richJson: { pic: o.url } },
      },
    });

    expect(await usageCount(o.id)).toBe(5);
    expect(await usageCount(other.id)).toBe(1);

    const job = await runJob({ fileIds: [o.id] });
    expect(job.counts).toMatchObject({ done: 1, failed: 0 });

    const copy = await copyOf(o);
    expect(await usageCount(o.id)).toBe(0);
    expect(await usageCount(copy.id)).toBe(5);
    expect(await usageCount(other.id)).toBe(1);
  });
});
