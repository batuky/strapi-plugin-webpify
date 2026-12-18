import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { imageInfo, makeGif, makeJpeg, makeNoisePng, makeTinyPng, readIccExifFixture, sniffFormat } from './helpers/images';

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
        where: { name: name.replace(/\.(png|jpe?g)$/i, '.webp') },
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

    it('skips Originals exceeding maxSyncMB with reason threshold while converting others in the same job', async () => {
      const over = await png('over-mb.png', undefined, await makeNoisePng(256, 256));
      const ok = await png('under-mb.png', undefined, await makeNoisePng(64, 64));
      const overBytes = t.readStored(over.url).length;
      const okBytes = t.readStored(ok.url).length;
      expect(overBytes).toBeGreaterThan(okBytes);
      const filesBefore = await t.strapi.db.query('plugin::upload.file').count();

      const prevMB = t.strapi.config.get('plugin.webpify.maxSyncMB');
      t.strapi.config.set('plugin.webpify.maxSyncMB', (okBytes + overBytes) / 2 / (1024 * 1024));
      try {
        const job = await runJob({ fileIds: [over.id, ok.id] });
        expect(job.counts).toMatchObject({ total: 2, done: 1, skipped: 1, failed: 0, pending: 0 });
        expect(job.items.find((i: any) => i.fileId === over.id)).toMatchObject({
          status: 'skipped',
          reason: 'threshold',
        });
        expect(job.items.find((i: any) => i.fileId === ok.id)).toMatchObject({ status: 'done' });
        expect(await t.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: over.id } })).toBeNull();
        expect(await copyOf('over-mb.png')).toBeFalsy();
        expect(await t.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: ok.id } })).toBeTruthy();
        expect(await copyOf('under-mb.png')).toBeTruthy();
        expect(await t.strapi.db.query('plugin::upload.file').count()).toBe(filesBefore + 1);
      } finally {
        t.strapi.config.set('plugin.webpify.maxSyncMB', prevMB);
      }
    });

    it('skips Originals exceeding maxSyncMegapixels with reason threshold while converting others in the same job', async () => {
      const over = await png('over-mp.png', undefined, await makeNoisePng(300, 300));
      const ok = await png('under-mp.png', undefined, await makeNoisePng(64, 64));
      const filesBefore = await t.strapi.db.query('plugin::upload.file').count();

      const prevMP = t.strapi.config.get('plugin.webpify.maxSyncMegapixels');
      t.strapi.config.set('plugin.webpify.maxSyncMegapixels', 0.05);
      try {
        const job = await runJob({ fileIds: [over.id, ok.id] });
        expect(job.counts).toMatchObject({ total: 2, done: 1, skipped: 1, failed: 0, pending: 0 });
        expect(job.items.find((i: any) => i.fileId === over.id)).toMatchObject({
          status: 'skipped',
          reason: 'threshold',
        });
        expect(job.items.find((i: any) => i.fileId === ok.id)).toMatchObject({ status: 'done' });
        expect(await t.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: over.id } })).toBeNull();
        expect(await copyOf('over-mp.png')).toBeFalsy();
        expect(await t.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: ok.id } })).toBeTruthy();
        expect(await copyOf('under-mp.png')).toBeTruthy();
        expect(await t.strapi.db.query('plugin::upload.file').count()).toBe(filesBefore + 1);
      } finally {
        t.strapi.config.set('plugin.webpify.maxSyncMegapixels', prevMP);
      }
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

  describe('core job module wiring', () => {
    it('creates a job for one image, waits for completed, asserts a Pair exists, and matches v5 view/control behaviour', async () => {
      const o = await png('smoke-one.png');
      const started = await startJob({ fileIds: [o.id] });
      expect(started.status).toBe(202);
      expect(started.body.data).toMatchObject({ id: expect.any(Number), counts: expect.any(Object), items: expect.any(Array) });
      expect(started.body.data).not.toHaveProperty('owner');

      const id = started.body.data.id;
      let finished: any;
      for (let i = 0; i < 300; i++) {
        const res = await t.agent.get(`/webpify/jobs/${id}`).set(auth(t.adminToken));
        if (['completed', 'cancelled'].includes(res.body.data.status)) {
          finished = res.body.data;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(finished).toBeTruthy();
      expect(finished.status).toBe('completed');
      expect(finished).not.toHaveProperty('owner');
      expect(finished.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0, pending: 0 });

      const pair = await t.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: o.id } });
      expect(pair).toBeTruthy();
      expect(pair.webpId).toBeTypeOf('number');

      // Control on a finished job returns 200 with the unchanged job view; unknown returns 404.
      const afterCancel = await t.agent.post(`/webpify/jobs/${id}/cancel`).set(auth(t.adminToken));
      expect(afterCancel.status).toBe(200);
      expect(afterCancel.body.data).toEqual(finished);
      const afterPause = await t.agent.post(`/webpify/jobs/${id}/pause`).set(auth(t.adminToken));
      expect(afterPause.status).toBe(200);
      expect(afterPause.body.data).toEqual(finished);
      expect((await t.agent.post('/webpify/jobs/999999/pause').set(auth(t.adminToken))).status).toBe(404);
    });

    it('records run-time skip reasons (not-candidate and missing) when files change after job creation', async () => {
      const skipFolder = await t.createFolder('SkipRuntime');
      const first = await png('rt-first.png');
      const excluded = await png('rt-excluded.png', skipFolder.id);
      const deleted = await png('rt-deleted.png');

      (globalThis as any).__webpifyAfterMigrate = async (report: any) => {
        if (report.pair.originalId === first.id) {
          await t.agent.put('/webpify/settings').set(auth(t.adminToken)).send({ excludedFolders: ['SkipRuntime'] });
          await t.strapi.plugin('upload').service('upload').remove(await t.findFile(deleted.id));
        }
      };

      try {
        const job = await runJob({ fileIds: [first.id, excluded.id, deleted.id] });
        expect(job.counts).toMatchObject({ total: 3, done: 1, skipped: 2, failed: 0, pending: 0 });
        expect(job.items.find((i: any) => i.fileId === first.id)).toMatchObject({ status: 'done' });
        expect(job.items.find((i: any) => i.fileId === excluded.id)).toMatchObject({
          status: 'skipped',
          reason: 'not-candidate',
        });
        expect(job.items.find((i: any) => i.fileId === deleted.id)).toMatchObject({
          status: 'skipped',
          reason: 'missing',
        });
      } finally {
        delete (globalThis as any).__webpifyAfterMigrate;
        await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
      }
    });

    it('skips as paired and cleans up the duplicate WebP copy when a competing Pair wins the unique-index race', async () => {
      const raced = await png('race-dup.png');
      const filesBefore = await t.strapi.db.query('plugin::upload.file').count();

      const uploadService = t.strapi.plugin('upload').service('upload');
      const origUpload = uploadService.upload.bind(uploadService);
      let injected = false;
      uploadService.upload = async (args: any) => {
        const created = await origUpload(args);
        if (!injected && args?.data?.fileInfo?.name === 'race-dup.webp') {
          injected = true;
          // Simulate another pod inserting the Pair after migrateFile's initial check and before its Pair insert.
          await t.strapi.db.query('plugin::webpify.pair').create({
            data: { originalId: raced.id, webpId: 999999, migratedUsageCount: 0 },
          });
        }
        return created;
      };

      try {
        const job = await runJob({ fileIds: [raced.id] });
        expect(injected).toBe(true);
        expect(job.counts).toMatchObject({ total: 1, done: 0, skipped: 1, failed: 0, pending: 0 });
        expect(job.items).toEqual([
          expect.objectContaining({ fileId: raced.id, status: 'skipped', reason: 'paired' }),
        ]);

        const pairs = await t.strapi.db.query('plugin::webpify.pair').findMany({ where: { originalId: raced.id } });
        expect(pairs).toHaveLength(1);
        expect(pairs[0].webpId).toBe(999999);
        expect(await t.strapi.db.query('plugin::upload.file').count()).toBe(filesBefore);
      } finally {
        uploadService.upload = origUpload;
      }
    });

    it('applies maxWidth / maxHeight to the WebP copy and leaves the Original unchanged', async () => {
      const orig = await png('wide-bulk.png', undefined, await makeNoisePng(400, 200));
      const saved = await t.agent
        .put('/webpify/settings')
        .set(auth(t.adminToken))
        .send({ maxWidth: 100, maxHeight: 100 });
      expect(saved.status).toBe(200);
      try {
        const job = await runJob({ fileIds: [orig.id] });
        expect(job.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0 });

        const copy = await copyOf('wide-bulk.png');
        expect(copy).toBeTruthy();
        expect(copy.width).toBe(100);
        expect(copy.height).toBe(50);
        const copyInfo = await imageInfo(t.readStored(copy.url));
        expect(copyInfo.width).toBe(100);
        expect(copyInfo.height).toBe(50);

        const refreshedOrig = await t.findFile(orig.id);
        expect(refreshedOrig.width).toBe(400);
        expect(refreshedOrig.height).toBe(200);
        const origInfo = await imageInfo(t.readStored(refreshedOrig.url));
        expect(origInfo.width).toBe(400);
        expect(origInfo.height).toBe(200);
      } finally {
        await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
      }
    });

    it('keeps ICC profile and drops EXIF/GPS in bulk conversion when metadata is keep-icc, leaving Original unchanged', async () => {
      const fixture = readIccExifFixture();
      const inputInfo = await imageInfo(fixture);
      const uploadService = t.strapi.plugin('upload').service('upload');
      const prevUploadSettings = await uploadService.getSettings();
      await uploadService.setSettings({ ...prevUploadSettings, sizeOptimization: false, autoOrientation: false });
      const res = await t.upload(fixture, { filename: 'icc-bulk.jpg', contentType: 'image/jpeg' });
      expect(res.status).toBe(200);
      const orig = res.body[0];
      await uploadService.setSettings(prevUploadSettings);
      const origBefore = await imageInfo(t.readStored(orig.url));
      expect(origBefore.icc?.equals(inputInfo.icc!)).toBe(true);
      expect(origBefore.exif?.length).toBeGreaterThan(0);

      const saved = await t.agent
        .put('/webpify/settings')
        .set(auth(t.adminToken))
        .send({ metadata: 'keep-icc' });
      expect(saved.status).toBe(200);
      try {
        const job = await runJob({ fileIds: [orig.id] });
        expect(job.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0 });

        const copy = await copyOf('icc-bulk.jpg');
        expect(copy).toBeTruthy();
        const copyInfo = await imageInfo(t.readStored(copy.url));
        expect(copyInfo.format).toBe('webp');
        expect(copyInfo.icc).toBeInstanceOf(Buffer);
        expect(copyInfo.icc!.equals(inputInfo.icc!)).toBe(true);
        expect(copyInfo.exif).toBeUndefined();

        const origInfo = await imageInfo(t.readStored(orig.url));
        expect(origInfo.icc?.equals(inputInfo.icc!)).toBe(true);
        expect(origInfo.exif?.length).toBeGreaterThan(0);
      } finally {
        await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
      }
    });

    it('honours lossless for PNG Originals in bulk conversion and keeps JPEG lossy', async () => {
      // Strapi's default upload sizeOptimization re-encodes image/webp as lossy quality 80 unless bypassed.
      const uploadSettings = await t.strapi.plugin('upload').service('upload').getSettings();
      expect(uploadSettings.sizeOptimization).toBe(true);

      const origPng = await png('lossless-bulk.png', undefined, await makeNoisePng(128, 128));
      const origJpg = (
        await t.upload(await makeJpeg(128, 128), {
          filename: 'lossy-bulk.jpg',
          contentType: 'image/jpeg',
        })
      ).body[0];
      const saved = await t.agent
        .put('/webpify/settings')
        .set(auth(t.adminToken))
        .send({ lossless: true, keepIfLarger: true });
      expect(saved.status).toBe(200);
      try {
        const job = await runJob({ fileIds: [origPng.id, origJpg.id] });
        expect(job.counts).toMatchObject({ total: 2, done: 2, skipped: 0, failed: 0 });

        const pngCopy = await copyOf('lossless-bulk.png');
        expect(pngCopy).toBeTruthy();
        expect(t.readStored(pngCopy.url).includes(Buffer.from('VP8L'))).toBe(true);

        const jpgCopy = await copyOf('lossy-bulk.jpg');
        expect(jpgCopy).toBeTruthy();
        expect(t.readStored(jpgCopy.url).includes(Buffer.from('VP8L'))).toBe(false);
      } finally {
        await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
      }
    });
  });

  describe('per-job Conversion options', () => {
    it('rejects invalid job options with 400', async () => {
      const f = await png('bad-opts.png', undefined, await makeNoisePng(64, 64));
      for (const options of [
        null,
        'fast',
        { quality: 0 },
        { quality: 101 },
        { lossless: 'yes' },
        { metadata: 'keep-all' },
        { maxWidth: -10 },
        { maxHeight: 0 },
        { effort: 2 },
        { unknownOption: true },
      ]) {
        const res = await startJob({ fileIds: [f.id], options });
        expect(res.status, `expected 400 for ${JSON.stringify(options)}`).toBe(400);
      }
    });

    it('honours job options over default settings and leaves Originals unchanged', async () => {
      const origPng = await png('job-opt.png', undefined, await makeNoisePng(400, 200));
      const fixture = readIccExifFixture();
      const inputInfo = await imageInfo(fixture);
      const uploadService = t.strapi.plugin('upload').service('upload');
      const prevUploadSettings = await uploadService.getSettings();
      await uploadService.setSettings({ ...prevUploadSettings, sizeOptimization: false, autoOrientation: false });
      const origJpg = (await t.upload(fixture, { filename: 'job-opt-icc.jpg', contentType: 'image/jpeg' })).body[0];
      await uploadService.setSettings(prevUploadSettings);

      const saved = await t.agent
        .put('/webpify/settings')
        .set(auth(t.adminToken))
        .send({ keepIfLarger: true });
      expect(saved.status).toBe(200);
      try {
        const job = await runJob({
          fileIds: [origPng.id, origJpg.id],
          options: { quality: 70, lossless: true, metadata: 'keep-icc', maxWidth: 100, maxHeight: 100 },
        });
        expect(job.counts).toMatchObject({ total: 2, done: 2, skipped: 0, failed: 0 });
        expect(job.params?.options).toEqual({
          quality: 70,
          lossless: true,
          metadata: 'keep-icc',
          maxWidth: 100,
          maxHeight: 100,
        });

        const pngCopy = await copyOf('job-opt.png');
        const pngCopyBuf = t.readStored(pngCopy.url);
        const pngCopyInfo = await imageInfo(pngCopyBuf);
        expect(pngCopyInfo.width).toBe(100);
        expect(pngCopyInfo.height).toBe(50);
        expect(pngCopyBuf.includes(Buffer.from('VP8L'))).toBe(true);

        const origPngInfo = await imageInfo(t.readStored(origPng.url));
        expect(origPngInfo.width).toBe(400);
        expect(origPngInfo.height).toBe(200);

        const jpgCopy = await copyOf('job-opt-icc.jpg');
        const jpgCopyBuf = t.readStored(jpgCopy.url);
        const jpgCopyInfo = await imageInfo(jpgCopyBuf);
        expect(jpgCopyInfo.icc?.equals(inputInfo.icc!)).toBe(true);
        expect(jpgCopyInfo.exif).toBeUndefined();
        expect(jpgCopyBuf.includes(Buffer.from('VP8L'))).toBe(false);
      } finally {
        await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
      }
    });

    it('keeps stored job options when settings change mid-job', async () => {
      const first = await png('mid-job-1.png', undefined, await makeNoisePng(400, 200));
      const second = await png('mid-job-2.png', undefined, await makeNoisePng(400, 200));
      const prevHook = t.strapi.config.get('plugin.webpify.afterMigrate');
      let changedMidJob = false;

      t.strapi.config.set('plugin.webpify.afterMigrate', async (report: any) => {
        if (report.pair.originalId === first.id) {
          const res = await t.agent
            .put('/webpify/settings')
            .set(auth(t.adminToken))
            .send({ maxWidth: 50, maxHeight: 50 });
          expect(res.status).toBe(200);
          changedMidJob = true;
        }
        if (typeof prevHook === 'function') await prevHook(report);
      });

      try {
        const job = await runJob({
          fileIds: [first.id, second.id],
          options: { maxWidth: 120, maxHeight: 120 },
        });
        expect(changedMidJob).toBe(true);
        expect(job.counts).toMatchObject({ total: 2, done: 2, skipped: 0, failed: 0 });

        const firstCopy = await imageInfo(t.readStored((await copyOf('mid-job-1.png')).url));
        const secondCopy = await imageInfo(t.readStored((await copyOf('mid-job-2.png')).url));
        expect(firstCopy.width).toBe(120);
        expect(firstCopy.height).toBe(60);
        expect(secondCopy.width).toBe(120);
        expect(secondCopy.height).toBe(60);
      } finally {
        t.strapi.config.set('plugin.webpify.afterMigrate', prevHook);
        await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
      }
    });

    it('uses current settings when a job has no stored options', async () => {
      const orig = await png('no-opts-job.png', undefined, await makeNoisePng(400, 200));
      const saved = await t.agent
        .put('/webpify/settings')
        .set(auth(t.adminToken))
        .send({ maxWidth: 160, maxHeight: 160 });
      expect(saved.status).toBe(200);
      try {
        const job = await runJob({ fileIds: [orig.id] });
        expect(job.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0 });
        const copyInfo = await imageInfo(t.readStored((await copyOf('no-opts-job.png')).url));
        expect(copyInfo.width).toBe(160);
        expect(copyInfo.height).toBe(80);
      } finally {
        await t.agent.delete('/webpify/settings').set(auth(t.adminToken));
      }
    });

    it('skips as threshold before reading when media record size exceeds maxSyncMB', async () => {
      const orig = await png('huge-precheck.png', undefined, await makeNoisePng(40, 40));
      // Default maxSyncMB is 25 MB; set record size to 30,000 KB (30 MB) and point URL at a missing path
      // so the item would fail if readOriginal tried to read from disk.
      await t.strapi.db.query('plugin::upload.file').update({
        where: { id: orig.id },
        data: { size: 30_000, url: '/uploads/does-not-exist-huge.png' },
      });

      const job = await runJob({ fileIds: [orig.id] });
      expect(job.counts).toMatchObject({ total: 1, done: 0, skipped: 1, failed: 0 });
      expect(job.items).toEqual([
        expect.objectContaining({ fileId: orig.id, status: 'skipped', reason: 'threshold' }),
      ]);
    });
  });
});
