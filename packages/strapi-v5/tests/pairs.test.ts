import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type FileRecord, type TestApp } from './helpers/app';
import { makePng } from './helpers/images';

const ARTICLE = 'api::article.article';

describe('pairs view, delete, revert, and re-migrate', () => {
  let app: TestApp;

  const upload = async (filename: string, buffer: Buffer, contentType: string, fileInfo: object = {}) => {
    const res = await app.admin.upload({ buffer, filename, contentType, fileInfo });
    expect(res.status).toBe(201);
    return res.body[0] as FileRecord;
  };

  const runJob = async (body: object) => {
    const started = await app.admin.post('/webpify/jobs', body);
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
  });

  afterAll(async () => {
    await app?.destroy();
  });

  it('lists only plugin-recorded pairs with sizes, usage counts (media + text), and optional deleteWarning', async () => {
    const png = await makePng(256, 256);
    const webpBuf = await sharp(png).webp().toBuffer();

    // Manually uploaded same-name files must NOT appear as a Pair.
    await upload('manual.png', png, 'image/png');
    await upload('manual.webp', webpBuf, 'image/webp');

    // Plugin-converted file used in both media field and richtext.
    const hero = await upload('hero.png', png, 'image/png');
    await app.strapi.documents(ARTICLE).create({
      data: {
        title: 'hero-article',
        cover: hero.id,
        body: `Check out ![hero](${hero.url})`,
      },
      status: 'draft',
    });

    const job = await runJob({ fileIds: [hero.id] });

    // Without deleteWarning hook -> deleteWarning is null.
    const res = await app.admin.get('/webpify/pairs');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    const pair = res.body.data[0];
    expect(pair.originalId).toBe(hero.id);
    expect(pair.webpId).toBe(pair.webp.id);
    expect(pair.jobId).toBe(job.id);
    expect(pair.originalBytes).toBe((await app.readUpload(hero.url)).length);
    expect(pair.webpBytes).toBeGreaterThan(0);
    expect(pair.webpBytes).toBeLessThan(pair.originalBytes);
    expect(pair.migratedUsageCount).toBe(2);
    expect(pair.original).toMatchObject({
      id: hero.id,
      name: 'hero.png',
      mime: 'image/png',
      usageCount: 0,
    });
    expect(pair.original.size).toBeGreaterThan(0);
    expect(pair.webp).toMatchObject({
      name: 'hero.webp',
      mime: 'image/webp',
      usageCount: 2, // 1 media + 1 text
    });
    expect(pair.webp.size).toBeGreaterThan(0);
    expect(pair.originalStillInUse).toBe(false);
    expect(pair.deleteWarning).toBeNull();

    // With deleteWarning hook -> exposes returned warning string.
    app.strapi.config.set(
      'plugin::webpify.deleteWarning',
      (p: any) => `Rebuild frontend before deleting ${p.original.name}`,
    );
    const withWarn = await app.admin.get('/webpify/pairs');
    expect(withWarn.status).toBe(200);
    expect(withWarn.body.data[0].deleteWarning).toBe('Rebuild frontend before deleting hero.png');

    // Hook returning null/empty -> deleteWarning is null.
    app.strapi.config.set('plugin::webpify.deleteWarning', () => '   ');
    const emptyWarn = await app.admin.get('/webpify/pairs');
    expect(emptyWarn.body.data[0].deleteWarning).toBeNull();

    app.strapi.config.set('plugin::webpify.deleteWarning', undefined);
  });

  it('refuses deleting an in-use file with 409, deletes unused files and cleans up the Pair, and leaves Strapi Media Library delete untouched', async () => {
    const png = await makePng(256, 256);
    const delA = await upload('del-a.png', png, 'image/png');
    const delB = await upload('del-b.png', png, 'image/png');

    await app.strapi.documents(ARTICLE).create({
      data: { title: 'del-article', cover: delA.id, body: `inline ${delB.url}` },
      status: 'draft',
    });

    await runJob({ fileIds: [delA.id, delB.id] });

    const pairs = (await app.admin.get('/webpify/pairs?pageSize=100')).body.data;
    const pairA = pairs.find((p: any) => p.original.id === delA.id);
    const pairB = pairs.find((p: any) => p.original.id === delB.id);
    expect(pairA).toBeTruthy();
    expect(pairB).toBeTruthy();

    // WebP copy of delA has media usage > 0 -> 409 via single-file delete and batch delete.
    const refuseWebp = await app.admin.delete(`/webpify/pairs/${pairA.id}/files/webp`);
    expect(refuseWebp.status).toBe(409);

    // WebP copy of delB has text usage > 0 -> 409 via batch delete (even when paired with unused original).
    const refuseBatch = await app.admin.post('/webpify/pairs/delete', {
      fileIds: [pairA.original.id, pairB.webp.id],
    });
    expect(refuseBatch.status).toBe(409);
    // Atomic refusal: pairA.original was NOT deleted.
    expect((await app.files()).some((f) => f.id === pairA.original.id)).toBe(true);

    // Unused Original of delA (usage === 0) -> deleted and Pair removed.
    const okOrig = await app.admin.delete(`/webpify/pairs/${pairA.id}/files/original`);
    expect(okOrig.status).toBe(200);
    expect((await app.files()).some((f) => f.id === pairA.original.id)).toBe(false);
    expect((await app.files()).some((f) => f.id === pairA.webp.id)).toBe(true);
    const remainingIds = (await app.admin.get('/webpify/pairs?pageSize=100')).body.data.map((p: any) => p.id);
    expect(remainingIds).not.toContain(pairA.id);

    // Batch delete unused Original of delB -> 200, file and Pair removed.
    const okBatch = await app.admin.post('/webpify/pairs/delete', { fileIds: [pairB.original.id] });
    expect(okBatch.status).toBe(200);
    expect((await app.files()).some((f) => f.id === pairB.original.id)).toBe(false);

    // Strapi's own Media Library delete flow is NOT blocked even when the file is in use.
    const strapiDelete = await app.admin.delete(`/upload/files/${pairA.webp.id}`);
    expect(strapiDelete.status).toBe(200);
    expect((await app.files()).some((f) => f.id === pairA.webp.id)).toBe(false);
  });

  it('reverts a Pair: moves media and text usages (draft + published) back to Original, deletes WebP copy, removes Pair, and fires afterMigrate + event', async () => {
    const png = await makePng(256, 256);
    const rev = await upload('rev.png', png, 'image/png');
    const docs = app.strapi.documents(ARTICLE);
    const created = await docs.create({
      data: { title: 'rev-article', cover: rev.id, body: `Look at ![rev](${rev.url})` },
      status: 'draft',
    });
    await docs.publish({ documentId: created.documentId });

    await runJob({ fileIds: [rev.id] });

    const pairsBefore = (await app.admin.get('/webpify/pairs?pageSize=100')).body.data;
    const pair = pairsBefore.find((p: any) => p.original.id === rev.id);
    expect(pair).toBeTruthy();

    const hookCalls: any[] = [];
    const events: any[] = [];
    app.strapi.config.set('plugin::webpify.afterMigrate', async (e: any) => void hookCalls.push(e));
    const offEvent = app.strapi.eventHub.on('webpify.migrated', (e: any) => events.push(e));

    try {
      const res = await app.admin.post(`/webpify/pairs/${pair.id}/revert`);
      expect(res.status).toBe(200);
    } finally {
      app.strapi.config.set('plugin::webpify.afterMigrate', undefined);
      if (typeof offEvent === 'function') offEvent();
    }

    // Media and text usages in BOTH draft and published rows point back to Original.
    for (const status of ['draft', 'published'] as const) {
      const row = await docs.findOne({ documentId: created.documentId, status, populate: ['cover'] });
      expect(row.cover.id).toBe(rev.id);
      expect(row.body).toContain(rev.url);
      expect(row.body).not.toContain(pair.webp.url);
    }

    // WebP copy is deleted; Original still exists; Pair is removed.
    const allFiles = await app.files();
    expect(allFiles.some((f) => f.id === pair.webp.id)).toBe(false);
    expect(allFiles.some((f) => f.id === rev.id)).toBe(true);
    const pairsAfter = (await app.admin.get('/webpify/pairs?pageSize=100')).body.data;
    expect(pairsAfter.some((p: any) => p.id === pair.id)).toBe(false);

    // afterMigrate hook and webpify.migrated event received direction: 'revert' and affected entries.
    const rows = await app.strapi.db.query(ARTICLE).findMany({ where: { documentId: created.documentId } });
    const expectedIds = rows.map((r: any) => r.id).sort();
    for (const list of [hookCalls, events]) {
      const call = list.find((c) => c.pair.originalId === rev.id && c.direction === 'revert');
      expect(call).toBeTruthy();
      expect(call.pair).toMatchObject({ id: pair.id, originalId: rev.id, webpId: pair.webp.id });
      expect(call.entries.map((e: any) => e.id).sort()).toEqual(expectedIds);
    }
  });

  it('flags an Original as still in use when new usages appear and re-migrates them to the WebP copy', async () => {
    const png = await makePng(256, 256);
    const rem = await upload('rem.png', png, 'image/png');
    await runJob({ fileIds: [rem.id] });

    const docs = app.strapi.documents(ARTICLE);
    const created = await docs.create({
      data: { title: 'late-use', cover: rem.id, body: `late ![rem](${rem.url})` },
      status: 'draft',
    });
    await docs.publish({ documentId: created.documentId });

    const before = (await app.admin.get('/webpify/pairs?pageSize=100')).body.data.find(
      (p: any) => p.original.id === rem.id,
    );
    expect(before.originalStillInUse).toBe(true);
    expect(before.original.usageCount).toBe(4); // (1 media + 1 text) * (draft + published)

    const hookCalls: any[] = [];
    const events: any[] = [];
    app.strapi.config.set('plugin::webpify.afterMigrate', async (e: any) => void hookCalls.push(e));
    const offEvent = app.strapi.eventHub.on('webpify.migrated', (e: any) => events.push(e));

    try {
      const res = await app.admin.post(`/webpify/pairs/${before.id}/remigrate`);
      expect(res.status).toBe(200);
    } finally {
      app.strapi.config.set('plugin::webpify.afterMigrate', undefined);
      if (typeof offEvent === 'function') offEvent();
    }

    for (const status of ['draft', 'published'] as const) {
      const row = await docs.findOne({ documentId: created.documentId, status, populate: ['cover'] });
      expect(row.cover.id).toBe(before.webp.id);
      expect(row.body).toContain(before.webp.url);
      expect(row.body).not.toContain(rem.url);
    }

    const after = (await app.admin.get('/webpify/pairs?pageSize=100')).body.data.find(
      (p: any) => p.original.id === rem.id,
    );
    expect(after.originalStillInUse).toBe(false);
    expect(after.original.usageCount).toBe(0);
    expect(after.webp.usageCount).toBe(4);

    for (const list of [hookCalls, events]) {
      const call = list.find((c) => c.pair.originalId === rem.id && c.direction === 'forward');
      expect(call).toBeTruthy();
      expect(call.pair).toMatchObject({ id: before.id, originalId: rem.id, webpId: before.webp.id });
      expect(call.entries.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('enforces read for listing, convert for revert/re-migrate, and delete for pair file deletion', async () => {
    const perms = await app.admin.get('/admin/permissions');
    expect(perms.status).toBe(200);
    const permBody = JSON.stringify(perms.body);
    for (const action of ['read', 'convert', 'delete', 'settings']) {
      expect(permBody).toContain(`plugin::webpify.${action}`);
    }

    const readOnly = await app.createAdminClient([{ action: 'plugin::webpify.read' }]);
    const convertOnly = await app.createAdminClient([{ action: 'plugin::webpify.convert' }]);

    expect((await readOnly.get('/webpify/pairs')).status).toBe(200);
    expect((await convertOnly.get('/webpify/pairs')).status).toBe(403);

    const png = await makePng(128, 128);
    const rbacA = await upload('rbac-a.png', png, 'image/png');
    const rbacB = await upload('rbac-b.png', png, 'image/png');
    await runJob({ fileIds: [rbacA.id, rbacB.id] });

    const pairs = (await app.admin.get('/webpify/pairs?pageSize=100')).body.data;
    const pairA = pairs.find((p: any) => p.original.id === rbacA.id);
    const pairB = pairs.find((p: any) => p.original.id === rbacB.id);
    expect(pairA).toBeTruthy();
    expect(pairB).toBeTruthy();

    expect((await readOnly.delete(`/webpify/pairs/${pairA.id}/files/original`)).status).toBe(403);
    expect((await readOnly.post('/webpify/pairs/delete', { fileIds: [pairA.original.id] })).status).toBe(403);
    expect((await readOnly.post(`/webpify/pairs/${pairA.id}/revert`)).status).toBe(403);
    expect((await readOnly.post(`/webpify/pairs/${pairA.id}/remigrate`)).status).toBe(403);

    // Role with convert but not delete: 403 on both delete routes, allowed to re-migrate and revert.
    expect((await convertOnly.delete(`/webpify/pairs/${pairA.id}/files/original`)).status).toBe(403);
    expect((await convertOnly.post('/webpify/pairs/delete', { fileIds: [pairA.original.id] })).status).toBe(403);
    expect((await app.files()).some((f) => f.id === pairA.original.id)).toBe(true);
    expect((await convertOnly.post(`/webpify/pairs/${pairA.id}/remigrate`)).status).toBe(200);
    expect((await convertOnly.post(`/webpify/pairs/${pairA.id}/revert`)).status).toBe(200);

    // Super Admin can delete.
    expect((await app.admin.delete(`/webpify/pairs/${pairB.id}/files/original`)).status).toBe(200);
    expect((await app.files()).some((f) => f.id === pairB.original.id)).toBe(false);
  });

  it('rejects inserting a second Pair for the same Original at the database level', async () => {
    const png = await makePng(128, 128);
    const orig = await upload('dup-orig.png', png, 'image/png');
    await runJob({ fileIds: [orig.id] });

    await expect(
      app.strapi.db.query('plugin::webpify.pair').create({
        data: { originalId: orig.id, webpId: orig.id + 9999 },
      }),
    ).rejects.toThrow();
  });
});
