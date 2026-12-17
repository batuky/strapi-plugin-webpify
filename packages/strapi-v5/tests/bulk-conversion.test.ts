import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type FileRecord, type TestApp } from './helpers/app';
import { imageInfo, makeJpeg, makePng, makeTinyPng, readIccExifFixture } from './helpers/images';

const ARTICLE = 'api::article.article';

describe('bulk conversion job', () => {
  let app: TestApp;
  let folderId: number;
  const byName = new Map<string, FileRecord>();
  const migrated: any[] = [];
  const hookCalls: any[] = [];

  const upload = async (filename: string, buffer: Buffer, contentType: string, fileInfo: object = {}) => {
    const res = await app.admin.upload({ buffer, filename, contentType, fileInfo });
    expect(res.status).toBe(201);
    return res.body[0] as FileRecord;
  };
  const docs = () => app.strapi.documents(ARTICLE);
  const populate = { cover: true, gallery: true, hero: { populate: { image: true } }, sections: { populate: '*' } };
  const view = async (documentId: string, status: 'draft' | 'published') =>
    docs().findOne({ documentId, status, populate });
  const webpOf = async (original: FileRecord) => {
    const pair = await app.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: original.id } });
    return pair ? ((await app.files()).find((f) => f.id === pair.webpId) ?? null) : null;
  };
  const usageRows = (fileId: number) => app.strapi.db.connection('files_related_mph').where({ file_id: fileId });

  const runJob = async (body: object, client = app.admin) => {
    const started = await client.post('/webpify/jobs', body);
    expect(started.status).toBe(202);
    const id = started.body.data.id;
    for (let i = 0; i < 200; i++) {
      const res = await app.admin.get(`/webpify/jobs/${id}`);
      if (res.body.data.status === 'completed') return res.body.data;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('job did not complete');
  };

  beforeAll(async () => {
    app = await bootApp({ webpify: { convertOnUpload: false, delayBetweenFilesMs: 0 } });
    folderId = (await app.admin.createFolder('Photos')).body.data.id;
    app.strapi.eventHub.on('webpify.migrated', (e: any) => migrated.push(e));
    app.strapi.config.set('plugin::webpify.afterMigrate', async (e: any) => void hookCalls.push(e));
    const png = await makePng(256, 256);
    byName.set(
      'a.png',
      await upload('a.png', png, 'image/png', { folder: folderId, alternativeText: 'alt A', caption: 'cap A' }),
    );
    byName.set('b.jpg', await upload('b.jpg', await makeJpeg(200, 200), 'image/jpeg'));
    byName.set('tiny.png', await upload('tiny.png', await makeTinyPng(), 'image/png'));
    byName.set('fail.png', await upload('fail.png', png, 'image/png'));
  });
  afterAll(async () => {
    await app?.destroy();
  });

  const a = () => byName.get('a.png')!;
  const b = () => byName.get('b.jpg')!;
  const tiny = () => byName.get('tiny.png')!;

  it('copies files to WebP, moves usages in draft and published rows, keeps order and originals', async () => {
    const created = await docs().create({
      data: {
        title: 'one',
        cover: a().id,
        gallery: [b().id, a().id, tiny().id],
        hero: { image: a().id },
        sections: [
          { __component: 'shared.image-block', image: b().id },
          { __component: 'shared.image-block', image: a().id },
        ],
      },
      status: 'draft',
    });
    await docs().publish({ documentId: created.documentId });
    expect(await usageRows(a().id)).not.toHaveLength(0);

    const job = await runJob({ fileIds: [a().id, b().id, tiny().id] });
    expect(job.counts).toMatchObject({ total: 3, done: 2, skipped: 1, failed: 0, pending: 0 });
    expect(job.items.find((i: any) => i.fileId === tiny().id)).toMatchObject({ status: 'skipped', reason: 'larger' });

    const wa = (await webpOf(a()))!;
    const wb = (await webpOf(b()))!;
    expect(wa).toMatchObject({
      name: 'a.webp',
      mime: 'image/webp',
      ext: '.webp',
      alternativeText: 'alt A',
      caption: 'cap A',
      folderPath: a().folderPath,
    });
    expect(wb.name).toBe('b.webp');
    expect(wa.hash).not.toBe(a().hash);
    expect(app.readUpload(wa.url).subarray(8, 12).toString()).toBe('WEBP');
    expect(wa.formats?.thumbnail?.ext).toBe('.webp');

    // Paired files no longer appear in the candidate list.
    const remainingCandidates = (await app.admin.get('/webpify/candidates?pageSize=100')).body.data.map(
      (f: any) => f.id,
    );
    expect(remainingCandidates).not.toContain(a().id);
    expect(remainingCandidates).not.toContain(b().id);
    expect(remainingCandidates).toContain(tiny().id);

    // Originals remain as records; no WebP copy for the skipped file.
    const files = await app.files();
    expect(files.map((f) => f.name)).toEqual(expect.arrayContaining(['a.png', 'b.jpg', 'tiny.png']));
    expect(await webpOf(tiny())).toBeNull();

    for (const status of ['draft', 'published'] as const) {
      const row = await view(created.documentId, status);
      expect(row.cover.id).toBe(wa.id);
      expect(row.gallery.map((f: any) => f.id)).toEqual([wb.id, wa.id, tiny().id]);
      expect(row.hero.image.id).toBe(wa.id);
      expect(row.sections.map((s: any) => s.image.id)).toEqual([wb.id, wa.id]);
    }
    expect(await usageRows(a().id)).toHaveLength(0);
    expect(await usageRows(b().id)).toHaveLength(0);
    expect(await usageRows(tiny().id)).toHaveLength(2); // draft + published row

    // Hook and event receive the affected entries (both rows) for each migrated file.
    const rows = await app.strapi.db.query(ARTICLE).findMany({ where: { documentId: created.documentId } });
    const ids = rows.map((r: any) => r.id).sort();
    for (const calls of [hookCalls, migrated]) {
      const call = calls.find((c) => c.pair.originalId === a().id);
      expect(call.direction).toBe('forward');
      expect(call.pair.webpId).toBe(wa.id);
      expect(call.entries.map((e: any) => e.id).sort()).toEqual(ids);
      expect(call.entries.every((e: any) => e.uid === ARTICLE && e.documentId === created.documentId)).toBe(true);
    }
  });

  it('removes the WebP copy and keeps usages on the Original when a file fails midway', async () => {
    const f = byName.get('fail.png')!;
    const created = await docs().create({ data: { title: 'two', cover: f.id }, status: 'draft' });
    const before = (await app.files()).length;
    const off = app.strapi.db.lifecycles.subscribe({
      models: ['plugin::webpify.pair'],
      beforeCreate(event: any) {
        if (event.params.data.originalId === f.id) throw new Error('boom');
      },
    });
    let job;
    try {
      job = await runJob({ fileIds: [f.id] });
    } finally {
      off();
    }
    expect(job.items[0]).toMatchObject({ fileId: f.id, status: 'failed' });
    expect(job.items[0].reason).toContain('boom');
    expect((await app.files()).length).toBe(before);
    expect((await docs().findOne({ documentId: created.documentId, populate: ['cover'] })).cover.id).toBe(f.id);
    expect(await webpOf(f)).toBeNull();
  });

  it('selects "all" candidates by filter and skips files that already have a Pair', async () => {
    const png = await upload('c.png', await makePng(256, 256), 'image/png');
    const job = await runJob({ all: true, filter: { mime: 'image/png' } });
    const touched = job.items.map((i: any) => i.fileId);
    expect(touched).toContain(png.id);
    expect(touched).not.toContain(a().id);
    expect(touched).not.toContain(b().id);
    expect(job.counts.failed).toBe(0);
    expect(await webpOf(png)).not.toBeNull();
  });

  it('needs the convert permission to start and read to follow a job', async () => {
    const readOnly = await app.createAdminClient([{ action: 'plugin::webpify.read' }]);
    expect((await readOnly.post('/webpify/jobs', { fileIds: [a().id] })).status).toBe(403);
    const convertOnly = await app.createAdminClient([{ action: 'plugin::webpify.convert' }]);
    const started = await convertOnly.post('/webpify/jobs', { fileIds: [] });
    expect(started.status).toBe(202);
    expect((await convertOnly.get(`/webpify/jobs/${started.body.data.id}`)).status).toBe(403);
    const reader = await app.createAdminClient([{ action: 'plugin::webpify.read' }]);
    expect((await reader.get(`/webpify/jobs/${started.body.data.id}`)).status).toBe(200);
    expect((await reader.get('/webpify/jobs')).status).toBe(200);
    expect((await convertOnly.get('/webpify/jobs')).status).toBe(403);

    // Control routes wire to the core module: finished job returns 200 view, unknown returns 404.
    const finished = await runJob({ fileIds: [] });
    const afterCancel = await app.admin.post(`/webpify/jobs/${finished.id}/cancel`);
    expect(afterCancel.status).toBe(200);
    expect(afterCancel.body.data.status).toBe('completed');
    expect((await app.admin.post('/webpify/jobs/999999/pause')).status).toBe(404);
  });

  it('sanitizes path traversal filenames during bulk conversion', async () => {
    const file = await upload('traversal-source.png', await makePng(256, 256), 'image/png');
    await app.strapi.db.query('plugin::upload.file').update({
      where: { id: file.id },
      data: { name: '../../traversal.png' },
    });
    const job = await runJob({ fileIds: [file.id] });
    expect(job.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0 });
    expect(await webpOf(file)).not.toBeNull();
  });

  it('skips Originals exceeding maxSyncMB with reason threshold while converting others in the same job', async () => {
    const over = await upload('over-mb.png', await makePng(256, 256), 'image/png');
    const ok = await upload('under-mb.png', await makePng(64, 64), 'image/png');
    const overBytes = app.readUpload(over.url).length;
    const okBytes = app.readUpload(ok.url).length;
    expect(overBytes).toBeGreaterThan(okBytes);
    const filesBefore = (await app.files()).length;

    const prevMB = app.strapi.config.get('plugin::webpify.maxSyncMB');
    app.strapi.config.set('plugin::webpify.maxSyncMB', (okBytes + overBytes) / 2 / (1024 * 1024));
    try {
      const job = await runJob({ fileIds: [over.id, ok.id] });
      expect(job.counts).toMatchObject({ total: 2, done: 1, skipped: 1, failed: 0, pending: 0 });
      expect(job.items.find((i: any) => i.fileId === over.id)).toMatchObject({
        status: 'skipped',
        reason: 'threshold',
      });
      expect(job.items.find((i: any) => i.fileId === ok.id)).toMatchObject({ status: 'done' });
      expect(await webpOf(over)).toBeNull();
      expect(await webpOf(ok)).not.toBeNull();
      expect((await app.files()).length).toBe(filesBefore + 1);
    } finally {
      app.strapi.config.set('plugin::webpify.maxSyncMB', prevMB);
    }
  });

  it('skips Originals exceeding maxSyncMegapixels with reason threshold while converting others in the same job', async () => {
    const over = await upload('over-mp.png', await makePng(300, 300), 'image/png');
    const ok = await upload('under-mp.png', await makePng(64, 64), 'image/png');
    const filesBefore = (await app.files()).length;

    const prevMP = app.strapi.config.get('plugin::webpify.maxSyncMegapixels');
    app.strapi.config.set('plugin::webpify.maxSyncMegapixels', 0.05);
    try {
      const job = await runJob({ fileIds: [over.id, ok.id] });
      expect(job.counts).toMatchObject({ total: 2, done: 1, skipped: 1, failed: 0, pending: 0 });
      expect(job.items.find((i: any) => i.fileId === over.id)).toMatchObject({
        status: 'skipped',
        reason: 'threshold',
      });
      expect(job.items.find((i: any) => i.fileId === ok.id)).toMatchObject({ status: 'done' });
      expect(await webpOf(over)).toBeNull();
      expect(await webpOf(ok)).not.toBeNull();
      expect((await app.files()).length).toBe(filesBefore + 1);
    } finally {
      app.strapi.config.set('plugin::webpify.maxSyncMegapixels', prevMP);
    }
  });

  it('records run-time skip reasons (not-candidate and missing) when files change after job creation', async () => {
    const skipFolderId = (await app.admin.createFolder('SkipMe')).body.data.id;
    const png = await makePng(256, 256);
    const first = await upload('rt-first.png', png, 'image/png');
    const excluded = await upload('rt-excluded.png', png, 'image/png', { folder: skipFolderId });
    const deleted = await upload('rt-deleted.png', png, 'image/png');

    const prevHook = app.strapi.config.get('plugin::webpify.afterMigrate');
    app.strapi.config.set('plugin::webpify.afterMigrate', async (payload: any) => {
      if (payload.pair.originalId === first.id) {
        await app.admin.put('/webpify/settings', { excludedFolders: ['SkipMe'] });
        await app.strapi.plugin('upload').service('upload').remove(deleted);
      }
      if (typeof prevHook === 'function') await prevHook(payload);
    });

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
      app.strapi.config.set('plugin::webpify.afterMigrate', prevHook);
      await app.admin.delete('/webpify/settings');
    }
  });

  it('skips as paired and cleans up the duplicate WebP copy when a competing Pair wins the unique-index race', async () => {
    const raced = await upload('race-dup.png', await makePng(256, 256), 'image/png');
    const filesBefore = (await app.files()).length;

    const uploadService = app.strapi.plugin('upload').service('upload');
    const origUpload = uploadService.upload.bind(uploadService);
    let injected = false;
    uploadService.upload = async (args: any) => {
      const created = await origUpload(args);
      if (!injected && args?.data?.fileInfo?.name === 'race-dup.webp') {
        injected = true;
        // Simulate another pod inserting the Pair after migrateFile's initial check and before its Pair insert.
        await app.strapi.db.query('plugin::webpify.pair').create({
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

      const pairs = await app.strapi.db.query('plugin::webpify.pair').findMany({ where: { originalId: raced.id } });
      expect(pairs).toHaveLength(1);
      expect(pairs[0].webpId).toBe(999999);
      // The duplicate WebP copy created by this pod was removed on rollback.
      expect((await app.files()).length).toBe(filesBefore);
    } finally {
      uploadService.upload = origUpload;
    }
  });

  describe('core job module wiring', () => {
    it('creates a job for one image, waits for completed, asserts a Pair exists, and returns unchanged view on control of finished job', async () => {
      const o = await upload('smoke-one.png', await makePng(256, 256), 'image/png');
      const started = await app.admin.post('/webpify/jobs', { fileIds: [o.id] });
      expect(started.status).toBe(202);
      expect(started.body.data).toMatchObject({
        id: expect.any(Number),
        counts: expect.any(Object),
        items: expect.any(Array),
      });

      const id = started.body.data.id;
      let finished: any;
      for (let i = 0; i < 200; i++) {
        const res = await app.admin.get(`/webpify/jobs/${id}`);
        if (['completed', 'cancelled'].includes(res.body.data.status)) {
          finished = res.body.data;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(finished).toBeTruthy();
      expect(finished.status).toBe('completed');
      expect(finished.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0, pending: 0 });

      const pair = await app.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: o.id } });
      expect(pair).toBeTruthy();
      expect(pair.webpId).toBeTypeOf('number');

      const afterCancel = await app.admin.post(`/webpify/jobs/${id}/cancel`);
      expect(afterCancel.status).toBe(200);
      expect(afterCancel.body.data).toEqual(finished);
      const afterPause = await app.admin.post(`/webpify/jobs/${id}/pause`);
      expect(afterPause.status).toBe(200);
      expect(afterPause.body.data).toEqual(finished);
      expect((await app.admin.post('/webpify/jobs/999999/pause')).status).toBe(404);
    });
  });

  it('applies maxWidth / maxHeight to the WebP copy and leaves the Original unchanged', async () => {
    const orig = await upload('wide-bulk.png', await makePng(400, 200), 'image/png');
    const saved = await app.admin.put('/webpify/settings', { maxWidth: 100, maxHeight: 100 });
    expect(saved.status).toBe(200);
    try {
      const job = await runJob({ fileIds: [orig.id] });
      expect(job.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0 });

      const copy = (await webpOf(orig))!;
      expect(copy).toBeTruthy();
      expect(copy.width).toBe(100);
      expect(copy.height).toBe(50);
      const copyInfo = await imageInfo(app.readUpload(copy.url));
      expect(copyInfo.width).toBe(100);
      expect(copyInfo.height).toBe(50);

      const refreshedOrig = (await app.files()).find((f) => f.id === orig.id)!;
      expect(refreshedOrig.width).toBe(400);
      expect(refreshedOrig.height).toBe(200);
      const origInfo = await imageInfo(app.readUpload(refreshedOrig.url));
      expect(origInfo.width).toBe(400);
      expect(origInfo.height).toBe(200);
    } finally {
      await app.admin.delete('/webpify/settings');
    }
  });

  it('keeps ICC profile and drops EXIF/GPS in bulk conversion when metadata is keep-icc, leaving Original unchanged', async () => {
    const fixture = readIccExifFixture();
    const inputInfo = await imageInfo(fixture);
    const uploadService = app.strapi.plugin('upload').service('upload');
    const prevUploadSettings = await uploadService.getSettings();
    await uploadService.setSettings({ ...prevUploadSettings, sizeOptimization: false, autoOrientation: false });
    const orig = await upload('icc-bulk.jpg', fixture, 'image/jpeg');
    await uploadService.setSettings(prevUploadSettings);
    // Sanity check: the stored Original has both ICC and EXIF before bulk conversion runs.
    const origBefore = await imageInfo(app.readUpload(orig.url));
    expect(origBefore.icc?.equals(inputInfo.icc!)).toBe(true);
    expect(origBefore.exif?.length).toBeGreaterThan(0);

    const saved = await app.admin.put('/webpify/settings', { metadata: 'keep-icc' });
    expect(saved.status).toBe(200);
    try {
      const job = await runJob({ fileIds: [orig.id] });
      expect(job.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0 });

      const copy = (await webpOf(orig))!;
      expect(copy).toBeTruthy();
      const copyInfo = await imageInfo(app.readUpload(copy.url));
      expect(copyInfo.format).toBe('webp');
      expect(copyInfo.icc).toBeInstanceOf(Buffer);
      expect(copyInfo.icc!.equals(inputInfo.icc!)).toBe(true);
      expect(copyInfo.exif).toBeUndefined();

      const origInfo = await imageInfo(app.readUpload(orig.url));
      expect(origInfo.icc?.equals(inputInfo.icc!)).toBe(true);
      expect(origInfo.exif?.length).toBeGreaterThan(0);
    } finally {
      await app.admin.delete('/webpify/settings');
    }
  });

  it('honours lossless for PNG Originals in bulk conversion and keeps JPEG lossy', async () => {
    // Strapi's default upload sizeOptimization re-encodes image/webp as lossy quality 80 unless bypassed.
    const uploadSettings = await app.strapi.plugin('upload').service('upload').getSettings();
    expect(uploadSettings.sizeOptimization).toBe(true);

    const origPng = await upload('lossless-bulk.png', await makePng(128, 128), 'image/png');
    const origJpg = await upload('lossy-bulk.jpg', await makeJpeg(128, 128), 'image/jpeg');
    const saved = await app.admin.put('/webpify/settings', { lossless: true, keepIfLarger: true });
    expect(saved.status).toBe(200);
    try {
      const job = await runJob({ fileIds: [origPng.id, origJpg.id] });
      expect(job.counts).toMatchObject({ total: 2, done: 2, skipped: 0, failed: 0 });

      const pngCopy = (await webpOf(origPng))!;
      expect(pngCopy).toBeTruthy();
      expect(app.readUpload(pngCopy.url).includes(Buffer.from('VP8L'))).toBe(true);

      const jpgCopy = (await webpOf(origJpg))!;
      expect(jpgCopy).toBeTruthy();
      expect(app.readUpload(jpgCopy.url).includes(Buffer.from('VP8L'))).toBe(false);
    } finally {
      await app.admin.delete('/webpify/settings');
    }
  });

  describe('per-job Conversion options', () => {
    it('rejects invalid job options with 400', async () => {
      const f = await upload('bad-opts.png', await makePng(64, 64), 'image/png');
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
        const res = await app.admin.post('/webpify/jobs', { fileIds: [f.id], options });
        expect(res.status, `expected 400 for ${JSON.stringify(options)}`).toBe(400);
      }
    });

    it('honours job options over default settings and leaves Originals unchanged', async () => {
      const origPng = await upload('job-opt.png', await makePng(400, 200), 'image/png');
      const fixture = readIccExifFixture();
      const inputInfo = await imageInfo(fixture);
      const uploadService = app.strapi.plugin('upload').service('upload');
      const prevUploadSettings = await uploadService.getSettings();
      await uploadService.setSettings({ ...prevUploadSettings, sizeOptimization: false, autoOrientation: false });
      const origJpg = await upload('job-opt-icc.jpg', fixture, 'image/jpeg');
      await uploadService.setSettings(prevUploadSettings);

      // Keep global settings at defaults (no maxWidth, lossless: false, metadata: strip),
      // except keepIfLarger: true so lossless PNG is not skipped as larger.
      const saved = await app.admin.put('/webpify/settings', { keepIfLarger: true });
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

        const pngCopy = (await webpOf(origPng))!;
        const pngCopyBuf = app.readUpload(pngCopy.url);
        const pngCopyInfo = await imageInfo(pngCopyBuf);
        expect(pngCopyInfo.width).toBe(100);
        expect(pngCopyInfo.height).toBe(50);
        expect(pngCopyBuf.includes(Buffer.from('VP8L'))).toBe(true);

        // Original PNG is untouched.
        const origPngInfo = await imageInfo(app.readUpload(origPng.url));
        expect(origPngInfo.width).toBe(400);
        expect(origPngInfo.height).toBe(200);

        // JPEG copy keeps ICC, drops EXIF, and stays lossy.
        const jpgCopy = (await webpOf(origJpg))!;
        const jpgCopyBuf = app.readUpload(jpgCopy.url);
        const jpgCopyInfo = await imageInfo(jpgCopyBuf);
        expect(jpgCopyInfo.icc?.equals(inputInfo.icc!)).toBe(true);
        expect(jpgCopyInfo.exif).toBeUndefined();
        expect(jpgCopyBuf.includes(Buffer.from('VP8L'))).toBe(false);
      } finally {
        await app.admin.delete('/webpify/settings');
      }
    });

    it('keeps stored job options when settings change mid-job', async () => {
      const first = await upload('mid-job-1.png', await makePng(400, 200), 'image/png');
      const second = await upload('mid-job-2.png', await makePng(400, 200), 'image/png');
      const prevHook = app.strapi.config.get('plugin::webpify.afterMigrate');
      let changedMidJob = false;

      app.strapi.config.set('plugin::webpify.afterMigrate', async (payload: any) => {
        if (payload.pair.originalId === first.id) {
          const res = await app.admin.put('/webpify/settings', { maxWidth: 50, maxHeight: 50 });
          expect(res.status).toBe(200);
          changedMidJob = true;
        }
        if (typeof prevHook === 'function') await prevHook(payload);
      });

      try {
        const job = await runJob({
          fileIds: [first.id, second.id],
          options: { maxWidth: 120, maxHeight: 120 },
        });
        expect(changedMidJob).toBe(true);
        expect(job.counts).toMatchObject({ total: 2, done: 2, skipped: 0, failed: 0 });

        const firstCopy = await imageInfo(app.readUpload((await webpOf(first))!.url));
        const secondCopy = await imageInfo(app.readUpload((await webpOf(second))!.url));
        expect(firstCopy.width).toBe(120);
        expect(firstCopy.height).toBe(60);
        expect(secondCopy.width).toBe(120);
        expect(secondCopy.height).toBe(60);
      } finally {
        app.strapi.config.set('plugin::webpify.afterMigrate', prevHook);
        await app.admin.delete('/webpify/settings');
      }
    });

    it('uses current settings when a job has no stored options', async () => {
      const orig = await upload('no-opts-job.png', await makePng(400, 200), 'image/png');
      const saved = await app.admin.put('/webpify/settings', { maxWidth: 160, maxHeight: 160 });
      expect(saved.status).toBe(200);
      try {
        const job = await runJob({ fileIds: [orig.id] });
        expect(job.counts).toMatchObject({ total: 1, done: 1, skipped: 0, failed: 0 });
        const copyInfo = await imageInfo(app.readUpload((await webpOf(orig))!.url));
        expect(copyInfo.width).toBe(160);
        expect(copyInfo.height).toBe(80);
      } finally {
        await app.admin.delete('/webpify/settings');
      }
    });

    it('skips as threshold before reading when media record size exceeds maxSyncMB', async () => {
      const orig = await upload('huge-precheck.png', await makePng(40, 40), 'image/png');
      // Default maxSyncMB is 25 MB; set record size to 30,000 KB (30 MB) and point URL at a missing path
      // so the item would fail if readOriginal tried to read from disk.
      await app.strapi.db.query('plugin::upload.file').update({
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
