import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makeGif, makeJpeg, makeNoisePng, makeTinyPng, sniffFormat } from './helpers/images';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ARTICLE = 'api::article.article';

describe('bulk conversion (Toplu dönüşüm)', () => {
  let t: TestApp;
  let n = 0;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { convertOnUpload: false, delayBetweenFilesMs: 0 } });
  });
  afterAll(() => t.destroy());

  const png = async (name = `img-${++n}.png`, folder?: number, buf?: Buffer) =>
    (
      await t.upload(buf ?? (await makeNoisePng(400, 300)), {
        filename: name,
        contentType: 'image/png',
        fileInfo: { folder, alternativeText: `alt ${name}`, caption: `cap ${name}` },
      })
    ).body[0];

  const candidates = async (query: Record<string, unknown> = {}, token = t.adminToken) =>
    t.agent.get('/webpify/candidates').query(query).set(auth(token));

  const startJob = (body: unknown, token = t.adminToken) =>
    t.agent.post('/webpify/jobs').set(auth(token)).send(body as object);

  async function runJob(body: unknown) {
    const started = await startJob(body);
    expect(started.status).toBe(202);
    const id = started.body.data.id;
    for (let i = 0; i < 300; i++) {
      const res = await t.agent.get(`/webpify/jobs/${id}`).set(auth(t.adminToken));
      if (['completed', 'cancelled'].includes(res.body.data.status)) return res.body.data;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('job did not finish');
  }

  const usedBy = async (id: number) => {
    const table = t.strapi.db.metadata.get('plugin::upload.file').attributes.related.joinTable.name;
    const rows = await t.strapi.db.connection(table).where('file_id', id);
    return rows.length as number;
  };

  const populate = {
    cover: true,
    gallery: true,
    hero: { populate: { image: true, images: true } },
    blocksList: { populate: { image: true, images: true } },
    sections: { populate: { image: true, images: true } },
  };
  const loadArticle = (id: number) => t.strapi.entityService.findOne(ARTICLE, id, { populate });
  const copyOf = async (name: string) =>
    (
      await t.strapi.db.query('plugin::upload.file').findMany({
        where: { name: name.replace(/\.png$/, '.webp') },
      })
    )[0];

  describe('candidate list', () => {
    it('hides excluded folders, non-images and files that already have a Pair; filters work', async () => {
      const photos = await t.createFolder('Photos');
      const skip = await t.createFolder('Skip');
      const skipSub = await t.createFolder('SkipSub', skip.id);
      const a = await png('root-a.png');
      const nullPath = await png('null-path.png');
      await t.strapi.db.connection('files').where('id', nullPath.id).update({ folder_path: null });
      const b = await png('photos-b.png', photos.id);
      await png('skip-c.png', skip.id);
      await png('skipsub-d.png', skipSub.id);
      const jpg = (await t.upload(await makeJpeg(), { filename: 'j.jpeg', contentType: 'image/jpeg' })).body[0];
      await t.upload(await makeGif(), { filename: 'g.gif', contentType: 'image/gif' });
      const saved = await t.agent
        .put('/webpify/settings')
        .set(auth(t.adminToken))
        .send({ excludedFolders: [skip.id] });
      expect(saved.status).toBe(200);

      const all = await candidates({ pageSize: 100 });
      expect(all.status).toBe(200);
      const names = all.body.data.map((f: any) => f.name);
      expect(names).toEqual(expect.arrayContaining(['root-a.png', 'null-path.png', 'photos-b.png', 'j.jpeg']));
      expect(names).not.toContain('skip-c.png');
      expect(names).not.toContain('skipsub-d.png');
      expect(names).not.toContain('g.gif');

      const inPhotos = await candidates({ folder: photos.id });
      expect(inPhotos.body.data.map((f: any) => f.id)).toEqual([b.id]);
      const onlyJpg = await candidates({ type: 'jpg', pageSize: 100 });
      expect(onlyJpg.body.data.map((f: any) => f.id)).toEqual([jpg.id]);
      const big = await candidates({ minSize: 1e9 });
      expect(big.body.data).toEqual([]);
      const page = await candidates({ pageSize: 1, page: 2 });
      expect(page.body.data).toHaveLength(1);
      expect(page.body.pagination).toMatchObject({ page: 2, pageSize: 1, total: all.body.pagination.total });

      // a file that gets a Pair leaves the list
      const job = await runJob({ fileIds: [a.id] });
      expect(job.counts.done).toBe(1);
      const after = await candidates({ pageSize: 100 });
      expect(after.body.data.map((f: any) => f.id)).not.toContain(a.id);
      await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
    });
  });

  describe('migrating usages', () => {
    it('creates the WebP copy next to the Original, keeps the Original, and moves every kind of usage', async () => {
      const folder = await t.createFolder('Mig');
      const o = await png('mig-orig.png', folder.id);
      const [g1, g2, g3] = [await png(), await png(), await png()];
      const article = await t.strapi.entityService.create(ARTICLE, {
        data: {
          title: 'x',
          cover: o.id,
          gallery: [g1.id, o.id, g2.id, g3.id],
          hero: { image: o.id, images: [g2.id, o.id] },
          blocksList: [{ images: [o.id, g1.id] }, { image: g3.id }, { image: o.id }],
          sections: [{ __component: 'shared.image-block', image: o.id }],
        },
      });
      expect(await usedBy(o.id)).toBe(7);

      const job = await runJob({ fileIds: [o.id] });
      expect(job.counts).toMatchObject({ total: 1, done: 1, failed: 0, skipped: 0 });

      const original = await t.findFile(o.id);
      expect(original.ext).toBe('.png');
      expect(await usedBy(o.id)).toBe(0);

      const copy = await copyOf('mig-orig.png');
      expect(copy).toBeTruthy();
      expect(copy.ext).toBe('.webp');
      expect(copy.mime).toBe('image/webp');
      expect(copy.folderPath).toBe(original.folderPath);
      expect(copy.alternativeText).toBe('alt mig-orig.png');
      expect(copy.caption).toBe('cap mig-orig.png');
      expect(await sniffFormat(t.readStored(copy.url))).toBe('webp');
      expect(copy.width).toBe(original.width);
      expect(copy.formats?.thumbnail?.ext).toBe('.webp');

      const a = await loadArticle(article.id);
      expect(a.cover.id).toBe(copy.id);
      expect(a.gallery.map((f: any) => f.id)).toEqual([g1.id, copy.id, g2.id, g3.id]);
      expect(a.hero.image.id).toBe(copy.id);
      expect(a.hero.images.map((f: any) => f.id)).toEqual([g2.id, copy.id]);
      expect(a.blocksList[0].images.map((f: any) => f.id)).toEqual([copy.id, g1.id]);
      expect(a.blocksList[1].image.id).toBe(g3.id);
      expect(a.blocksList[2].image.id).toBe(copy.id);
      expect(a.sections[0].image.id).toBe(copy.id);
    });

    it('skips a file whose WebP would be larger and leaves its usages alone', async () => {
      const o = await png('tiny.png', undefined, await makeTinyPng());
      const article = await t.strapi.entityService.create(ARTICLE, { data: { title: 't', cover: o.id } });
      const job = await runJob({ fileIds: [o.id] });
      expect(job.counts).toMatchObject({ skipped: 1, done: 0, failed: 0 });
      expect(job.items[0]).toMatchObject({ fileId: o.id, status: 'skipped', reason: 'larger' });
      expect((await loadArticle(article.id)).cover.id).toBe(o.id);
      expect(await usedBy(o.id)).toBe(1);
      expect(await copyOf('tiny.png')).toBeFalsy();
    });

    it('leaves no WebP copy and keeps usages on the Original when a step fails midway', async () => {
      const o = await png('boom.png');
      const article = await t.strapi.entityService.create(ARTICLE, { data: { title: 'b', cover: o.id } });
      const db = t.strapi.db;
      const realQuery = db.query.bind(db);
      db.query = (uid: string) =>
        uid === 'plugin::webpify.pair'
          ? {
              ...realQuery(uid),
              create: async () => {
                throw new Error('disk full');
              },
            }
          : realQuery(uid);
      let job;
      try {
        job = await runJob({ fileIds: [o.id] });
      } finally {
        db.query = realQuery;
      }
      expect(job.counts).toMatchObject({ failed: 1, done: 0 });
      expect(job.items[0].status).toBe('failed');
      expect(await copyOf('boom.png')).toBeFalsy();
      expect((await loadArticle(article.id)).cover.id).toBe(o.id);
      expect(await usedBy(o.id)).toBe(1);
      // the file is still a Candidate and can be retried
      expect((await candidates({ pageSize: 100 })).body.data.map((f: any) => f.id)).toContain(o.id);
    });

    it('runs the whole filtered selection with "all"', async () => {
      const folder = await t.createFolder('AllFolder');
      await png('all-1.png', folder.id);
      await png('all-2.png', folder.id);
      const job = await runJob({ all: true, filters: { folder: folder.id } });
      expect(job.counts).toMatchObject({ total: 2, done: 2 });
      expect((await candidates({ folder: folder.id })).body.data).toEqual([]);
    });
  });

  describe('afterMigrate hook and event', () => {
    it('reports the affected entries (uid + id), component usages resolved to their owner', async () => {
      const o = await png('hook.png');
      const article = await t.strapi.entityService.create(ARTICLE, {
        data: {
          title: 'h',
          cover: o.id,
          blocksList: [{ image: o.id }],
          sections: [{ __component: 'shared.image-block', image: o.id }],
        },
      });
      const hookCalls: any[] = [];
      const events: any[] = [];
      (globalThis as any).__webpifyAfterMigrate = (ctx: any) => hookCalls.push(ctx);
      const listener = (p: any) => events.push(p);
      t.strapi.eventHub.on('webpify.migrated', listener);
      try {
        await runJob({ fileIds: [o.id] });
      } finally {
        delete (globalThis as any).__webpifyAfterMigrate;
        t.strapi.eventHub.off('webpify.migrated', listener);
      }
      expect(hookCalls).toHaveLength(1);
      const call = hookCalls[0];
      expect(call.direction).toBe('forward');
      expect(call.pair).toMatchObject({ originalId: o.id });
      expect(call.pair.webpId).toBeTypeOf('number');
      expect(call.entries).toEqual([{ uid: ARTICLE, id: article.id }]);
      expect(events).toHaveLength(1);
      expect(events[0].entries).toEqual(call.entries);
    });
  });

  describe('permissions', () => {
    it('needs read to see candidates / jobs and convert to start one (403 otherwise)', async () => {
      const none = await t.createLimitedAdmin([], 'none@example.com');
      const reader = await t.createLimitedAdmin(['plugin::webpify.read'], 'reader@example.com');
      const o = await png();

      expect((await candidates({}, none)).status).toBe(403);
      expect((await candidates({}, reader)).status).toBe(200);
      expect((await startJob({ fileIds: [o.id] }, reader)).status).toBe(403);
      expect((await t.agent.get('/webpify/jobs/1').set(auth(none))).status).toBe(403);
      expect((await t.agent.post('/webpify/jobs').send({ fileIds: [o.id] })).status).toBe(401);
    });
  });
});
