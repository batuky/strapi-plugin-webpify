import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makeNoisePng, makeWebp } from './helpers/images';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ARTICLE = 'api::article.article';

describe('pairs view, delete, revert and re-migrate (v4)', () => {
  let t: TestApp;
  let n = 0;

  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { convertOnUpload: false, delayBetweenFilesMs: 0 } });
  });
  afterAll(() => t.destroy());

  const uploadPng = async (name = `pair-${++n}.png`) =>
    (await t.upload(await makeNoisePng(400, 300), { filename: name, contentType: 'image/png' })).body[0];

  const uploadWebp = async (name: string) =>
    (await t.upload(await makeWebp(400, 300), { filename: name, contentType: 'image/webp' })).body[0];

  async function runJob(fileIds: number[]) {
    const started = await t.agent.post('/webpify/jobs').set(auth(t.adminToken)).send({ fileIds });
    expect(started.status).toBe(202);
    for (let i = 0; i < 300; i++) {
      const res = await t.agent.get(`/webpify/jobs/${started.body.data.id}`).set(auth(t.adminToken));
      if (['completed', 'cancelled'].includes(res.body.data.status)) return res.body.data;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('job did not finish');
  }

  const getPairs = (query: Record<string, unknown> = {}, token = t.adminToken) =>
    t.agent.get('/webpify/pairs').query(query).set(auth(token));

  const deletePairFiles = (fileIds: number[], token = t.adminToken) =>
    t.agent.post('/webpify/pairs/delete').set(auth(token)).send({ fileIds });

  const revertPair = (pairId: number, token = t.adminToken) =>
    t.agent.post(`/webpify/pairs/${pairId}/revert`).set(auth(token)).send({});

  const remigratePair = (pairId: number, token = t.adminToken) =>
    t.agent.post(`/webpify/pairs/${pairId}/remigrate`).set(auth(token)).send({});

  const loadArticle = (id: number) =>
    t.strapi.entityService.findOne(ARTICLE, id, {
      populate: { cover: true, hero: { populate: { image: true } } },
    });

  describe('listing pairs', () => {
    it('lists only plugin-recorded Pairs with sizes, media+text usages and optional deleteWarning; excludes manual same-name files', async () => {
      // Manually uploaded same-name files: NOT a Pair.
      await uploadPng('manual-hero.png');
      await uploadWebp('manual-hero.webp');

      // Plugin-converted Pair.
      const orig = await uploadPng('hero.png');
      await t.strapi.entityService.create(ARTICLE, {
        data: {
          title: 'Pair usage test',
          cover: orig.id,
          body: `<p><img src="${orig.url}"></p>`,
        },
      });
      const job = await runJob([orig.id]);
      expect(job.counts.done).toBe(1);

      const res = await getPairs({ pageSize: 50 });
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      const pair = res.body.data[0];
      expect(pair.originalId).toBe(orig.id);
      expect(pair.webpId).toBe(pair.webp.id);
      expect(pair.jobId).toBe(job.id);
      expect(pair.originalBytes).toBeGreaterThan(0);
      expect(pair.webpBytes).toBeGreaterThan(0);
      expect(pair.webpBytes).toBeLessThan(pair.originalBytes);
      expect(pair.migratedUsageCount).toBe(2);
      expect(pair.original.name).toBe('hero.png');
      expect(pair.webp.name).toBe('hero.webp');
      expect(pair.original.size).toBeTypeOf('number');
      expect(pair.webp.size).toBeTypeOf('number');
      expect(pair.original.usages).toEqual({ media: 0, text: 0, total: 0 });
      expect(pair.webp.usages).toEqual({ media: 1, text: 1, total: 2 });
      expect(pair.stillInUse).toBe(false);
      expect(pair.deleteWarning).toBeNull();

      // With deleteWarning hook configured
      (globalThis as any).__webpifyDeleteWarning = (p: any) =>
        `Frontend build required before deleting ${p.original?.name}`;
      try {
        const withWarn = await getPairs({ pageSize: 50 });
        expect(withWarn.status).toBe(200);
        expect(withWarn.body.data[0].deleteWarning).toBe('Frontend build required before deleting hero.png');
      } finally {
        delete (globalThis as any).__webpifyDeleteWarning;
      }
    });
  });

  describe('deleting files', () => {
    it('refuses with 409 when a file (WebP copy or Original) still has usages, deletes when usage is 0 and cleans up Pair', async () => {
      const orig = await uploadPng('del-test.png');
      const article = await t.strapi.entityService.create(ARTICLE, {
        data: { title: 'Del test', cover: orig.id },
      });
      await runJob([orig.id]);

      const pairsBefore = (await getPairs({ pageSize: 50 })).body.data;
      const pair = pairsBefore.find((p: any) => p.originalId === orig.id);
      expect(pair).toBeTruthy();

      // WebP copy is in use (media usage = 1) -> must be refused with 409
      const refuseWebp = await deletePairFiles([pair.webpId]);
      expect(refuseWebp.status).toBe(409);
      expect(await t.findFile(pair.webpId)).toBeTruthy();

      // Add a text usage on Original -> deleting Original must also be refused with 409
      await t.strapi.entityService.update(ARTICLE, article.id, {
        data: { body: `<img src="${orig.url}">` },
      });
      const refuseOrig = await deletePairFiles([orig.id]);
      expect(refuseOrig.status).toBe(409);
      expect(await t.findFile(orig.id)).toBeTruthy();

      // Remove the text usage from Original -> Original now has 0 usages -> delete succeeds
      await t.strapi.entityService.update(ARTICLE, article.id, { data: { body: '' } });
      const okOrig = await deletePairFiles([orig.id]);
      expect(okOrig.status).toBe(200);
      expect(okOrig.body.data.deleted).toEqual([orig.id]);
      expect(await t.findFile(orig.id)).toBeNull();
      // WebP copy remains intact, Pair record is cleaned up
      expect(await t.findFile(pair.webpId)).toBeTruthy();
      const pairsAfter = (await getPairs({ pageSize: 50 })).body.data;
      expect(pairsAfter.find((p: any) => p.id === pair.id)).toBeUndefined();
    });

    it('does not block Strapi Media Library delete even when a file is in use or part of a Pair', async () => {
      const orig = await uploadPng('ml-delete.png');
      await t.strapi.entityService.create(ARTICLE, { data: { title: 'ML delete', cover: orig.id } });
      await runJob([orig.id]);

      const pair = (await getPairs({ pageSize: 50 })).body.data.find((p: any) => p.originalId === orig.id);
      expect(pair).toBeTruthy();

      // Strapi's own upload delete endpoint must succeed even for the in-use WebP copy
      const res = await t.agent.delete(`/upload/files/${pair.webpId}`).set(auth(t.adminToken));
      expect(res.status).toBe(200);
      expect(await t.findFile(pair.webpId)).toBeNull();
    });
  });

  describe('revert (Geri al)', () => {
    it('moves media and text usages back to Original, deletes WebP copy, removes Pair, and fires afterMigrate + webpify.migrated with direction revert', async () => {
      const orig = await uploadPng('revert-me.png');
      const thumb = orig.formats.thumbnail.url;
      const article = await t.strapi.entityService.create(ARTICLE, {
        data: {
          title: 'Revert article',
          cover: orig.id,
          body: `<p><img src="${orig.url}"> <img src="${thumb}"></p>`,
          hero: { image: orig.id, text: `hero ${orig.url}` },
        },
      });
      await runJob([orig.id]);

      const pair = (await getPairs({ pageSize: 50 })).body.data.find((p: any) => p.originalId === orig.id);
      expect(pair).toBeTruthy();

      const hookCalls: any[] = [];
      const events: any[] = [];
      (globalThis as any).__webpifyAfterMigrate = (ctx: any) => hookCalls.push(ctx);
      const onMigrated = (payload: any) => events.push(payload);
      t.strapi.eventHub.on('webpify.migrated', onMigrated);
      let res;
      try {
        res = await revertPair(pair.id);
      } finally {
        delete (globalThis as any).__webpifyAfterMigrate;
        t.strapi.eventHub.off('webpify.migrated', onMigrated);
      }

      expect(res.status).toBe(200);
      expect(res.body.data.direction).toBe('revert');

      // Media and text usages point back to Original
      const updated = await loadArticle(article.id);
      expect(updated.cover.id).toBe(orig.id);
      expect(updated.hero.image.id).toBe(orig.id);
      expect(updated.body).toBe(`<p><img src="${orig.url}"> <img src="${thumb}"></p>`);
      expect(updated.hero.text).toBe(`hero ${orig.url}`);

      // WebP copy deleted, Original kept, Pair removed
      expect(await t.findFile(pair.webpId)).toBeNull();
      expect(await t.findFile(orig.id)).toBeTruthy();
      const pairsAfter = (await getPairs({ pageSize: 50 })).body.data;
      expect(pairsAfter.find((p: any) => p.id === pair.id)).toBeUndefined();

      // afterMigrate + webpify.migrated called with direction: 'revert'
      expect(hookCalls).toHaveLength(1);
      expect(hookCalls[0]).toMatchObject({
        direction: 'revert',
        pair: { id: pair.id, originalId: orig.id, webpId: pair.webpId },
        entries: [{ uid: ARTICLE, id: article.id }],
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toEqual(hookCalls[0]);
    });
  });

  describe('still in use & re-migrate (Tekrar taşı)', () => {
    it('flags Original as stillInUse when usages reappear and re-migrates them to the WebP copy', async () => {
      const orig = await uploadPng('remig.png');
      await runJob([orig.id]);

      const pairBefore = (await getPairs({ pageSize: 50 })).body.data.find((p: any) => p.originalId === orig.id);
      expect(pairBefore.stillInUse).toBe(false);

      // Someone edits an article and references Original again (media + text)
      const article = await t.strapi.entityService.create(ARTICLE, {
        data: {
          title: 'Reused original',
          cover: orig.id,
          body: `<img src="${orig.url}">`,
        },
      });

      const pairInUse = (await getPairs({ pageSize: 50 })).body.data.find((p: any) => p.id === pairBefore.id);
      expect(pairInUse.stillInUse).toBe(true);
      expect(pairInUse.original.usages).toEqual({ media: 1, text: 1, total: 2 });

      const hookCalls: any[] = [];
      const events: any[] = [];
      (globalThis as any).__webpifyAfterMigrate = (ctx: any) => hookCalls.push(ctx);
      const onMigrated = (payload: any) => events.push(payload);
      t.strapi.eventHub.on('webpify.migrated', onMigrated);
      let res;
      try {
        res = await remigratePair(pairBefore.id);
      } finally {
        delete (globalThis as any).__webpifyAfterMigrate;
        t.strapi.eventHub.off('webpify.migrated', onMigrated);
      }

      expect(res.status).toBe(200);
      expect(res.body.data.direction).toBe('forward');

      const updated = await loadArticle(article.id);
      expect(updated.cover.id).toBe(pairBefore.webpId);
      expect(updated.body).toBe(`<img src="${pairBefore.webp.url}">`);

      const pairAfter = (await getPairs({ pageSize: 50 })).body.data.find((p: any) => p.id === pairBefore.id);
      expect(pairAfter.stillInUse).toBe(false);
      expect(pairAfter.original.usages).toEqual({ media: 0, text: 0, total: 0 });
      expect(pairAfter.webp.usages).toEqual({ media: 1, text: 1, total: 2 });

      expect(hookCalls).toHaveLength(1);
      expect(hookCalls[0]).toMatchObject({
        direction: 'forward',
        pair: { id: pairBefore.id, originalId: orig.id, webpId: pairBefore.webpId },
        entries: [{ uid: ARTICLE, id: article.id }],
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toEqual(hookCalls[0]);
    });
  });

  describe('permissions', () => {
    it('registers read, convert, delete and settings permission actions', async () => {
      const res = await t.agent.get('/admin/permissions').set(auth(t.adminToken));
      expect(res.status).toBe(200);
      const body = JSON.stringify(res.body);
      for (const action of ['read', 'convert', 'delete', 'settings']) {
        expect(body).toContain(`plugin::webpify.${action}`);
      }
    });

    it('requires read for listing, convert for revert/re-migrate, and delete for deleting pair files', async () => {
      const none = await t.createLimitedAdmin([], 'pairs-none@example.com');
      const reader = await t.createLimitedAdmin(['plugin::webpify.read'], 'pairs-reader@example.com');
      const converter = await t.createLimitedAdmin(['plugin::webpify.convert'], 'pairs-converter@example.com');
      const origA = await uploadPng('rbac-pair-a.png');
      const origB = await uploadPng('rbac-pair-b.png');
      await runJob([origA.id, origB.id]);
      const allPairs = (await getPairs({ pageSize: 50 })).body.data;
      const pairA = allPairs.find((p: any) => p.originalId === origA.id);
      const pairB = allPairs.find((p: any) => p.originalId === origB.id);

      expect((await t.agent.get('/webpify/pairs')).status).toBe(401);
      expect((await getPairs({}, none)).status).toBe(403);
      expect((await getPairs({}, reader)).status).toBe(200);

      expect((await deletePairFiles([origA.id], reader)).status).toBe(403);
      expect((await revertPair(pairA.id, reader)).status).toBe(403);
      expect((await remigratePair(pairA.id, reader)).status).toBe(403);

      // Role with convert but not delete: 403 on delete, allowed to re-migrate and revert.
      expect((await deletePairFiles([origA.id], converter)).status).toBe(403);
      expect(await t.findFile(origA.id)).toBeTruthy();
      expect((await remigratePair(pairA.id, converter)).status).toBe(200);
      expect((await revertPair(pairA.id, converter)).status).toBe(200);

      // Super Admin can delete pair files.
      expect((await deletePairFiles([origB.id], t.adminToken)).status).toBe(200);
      expect(await t.findFile(origB.id)).toBeNull();
    });
  });

  it('rejects inserting a second Pair for the same Original at the database level', async () => {
    const orig = await uploadPng('dup-orig.png');
    await runJob([orig.id]);

    await expect(
      t.strapi.db.query('plugin::webpify.pair').create({
        data: { originalId: orig.id, webpId: orig.id + 9999 },
      }),
    ).rejects.toThrow();
  });
});
