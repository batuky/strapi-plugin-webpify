import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type FileRecord, type TestApp } from './helpers/app';
import { makeJpeg, makePng } from './helpers/images';

const ARTICLE = 'api::article.article';

describe('bulk conversion: text URL migration', () => {
  let app: TestApp;
  const migrated: any[] = [];
  const hookCalls: any[] = [];

  const upload = async (filename: string, buffer: Buffer, contentType: string) => {
    const res = await app.admin.upload({ buffer, filename, contentType });
    expect(res.status).toBe(201);
    return res.body[0] as FileRecord;
  };

  const docs = () => app.strapi.documents(ARTICLE);
  const populate = { hero: true, sections: { populate: '*' } };
  const view = (documentId: string, status: 'draft' | 'published') =>
    docs().findOne({ documentId, status, populate });

  const webpOf = async (original: FileRecord) => {
    const pair = await app.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: original.id } });
    return pair ? ((await app.files()).find((f) => f.id === pair.webpId) ?? null) : null;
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
    app.strapi.eventHub.on('webpify.migrated', (e: any) => migrated.push(e));
    app.strapi.config.set('plugin::webpify.afterMigrate', async (e: any) => void hookCalls.push(e));
  });

  afterAll(async () => {
    await app?.destroy();
  });

  it('rewrites main and format URLs in richtext, blocks, text, string, json, custom fields and components across draft and published rows without touching unrelated files', async () => {
    const target = await upload('hero.png', await makePng(600, 600), 'image/png');
    const other = await upload('keep.jpg', await makeJpeg(256, 256), 'image/jpeg');
    const thumbUrl = target.formats?.thumbnail?.url;
    expect(thumbUrl).toBeTruthy();

    const created = await docs().create({
      data: {
        title: `Cover ${target.url}`,
        summary: `Thumb ${thumbUrl} and other ${other.url}`,
        editor: `<p><img src="${target.url}" data-thumb="${thumbUrl}" /><img src="${other.url}" /></p>`,
        body: `![hero](${target.url}) ![thumb](${thumbUrl}) ![other](${other.url})`,
        content: [
          {
            type: 'image',
            image: {
              ...target,
              alternativeText: target.alternativeText ?? '',
              caption: target.caption ?? '',
            },
            children: [{ type: 'text', text: '' }],
          },
          {
            type: 'paragraph',
            children: [{ type: 'text', text: `See ${other.url}` }],
          },
        ],
        meta: { banner: target.url, nested: [{ thumb: thumbUrl, untouched: other.url }] },
        hero: { caption: `Hero caption: ${target.url} and ${other.url}` },
        sections: [{ __component: 'shared.text-block', text: `DZ text: ${thumbUrl} and ${other.url}` }],
      },
      status: 'draft',
    });
    await docs().publish({ documentId: created.documentId });

    // Edit draft after publish so draft and published rows have distinct content both containing the URL.
    await docs().update({
      documentId: created.documentId,
      status: 'draft',
      data: {
        body: `Draft only ![hero](${target.url}) and ${other.url}`,
      },
    });

    const job = await runJob({ fileIds: [target.id] });
    expect(job.counts).toMatchObject({ total: 1, done: 1, failed: 0 });

    const webp = (await webpOf(target))!;
    expect(webp).not.toBeNull();
    const webpThumb = webp.formats?.thumbnail?.url ?? webp.url;

    const draft = await view(created.documentId, 'draft');
    const pub = await view(created.documentId, 'published');

    for (const row of [draft, pub]) {
      expect(row.title).toBe(`Cover ${webp.url}`);
      expect(row.summary).toBe(`Thumb ${webpThumb} and other ${other.url}`);
      expect(row.editor).toBe(`<p><img src="${webp.url}" data-thumb="${webpThumb}" /><img src="${other.url}" /></p>`);
      expect(row.content[0].image.url).toBe(webp.url);
      expect(row.content[0].image.formats.thumbnail.url).toBe(webpThumb);
      expect(row.content[1].children[0].text).toBe(`See ${other.url}`);
      expect(row.meta).toEqual({ banner: webp.url, nested: [{ thumb: webpThumb, untouched: other.url }] });
      expect(row.hero.caption).toBe(`Hero caption: ${webp.url} and ${other.url}`);
      expect(row.sections[0].text).toBe(`DZ text: ${webpThumb} and ${other.url}`);
    }
    expect(draft.body).toBe(`Draft only ![hero](${webp.url}) and ${other.url}`);
    expect(pub.body).toBe(`![hero](${webp.url}) ![thumb](${webpThumb}) ![other](${other.url})`);

    // Affected entries (both draft and published rows) reported to afterMigrate and webpify.migrated.
    const rows = await app.strapi.db.query(ARTICLE).findMany({ where: { documentId: created.documentId } });
    const expectedIds = rows.map((r: any) => r.id).sort((a: number, b: number) => a - b);
    for (const calls of [hookCalls, migrated]) {
      const call = calls.find((c) => c.pair.originalId === target.id);
      expect(call).toBeDefined();
      expect(call.entries.map((e: any) => e.id).sort((a: number, b: number) => a - b)).toEqual(expectedIds);
      expect(call.entries.every((e: any) => e.uid === ARTICLE && e.documentId === created.documentId)).toBe(true);
    }
  });

  it('includes text usages in usage count and drops Original usage count to 0 after migration', async () => {
    const file = await upload('counted.png', await makePng(256, 256), 'image/png');
    const usageService = app.strapi.plugin('webpify').service('usage');

    expect(await usageService.count(file.id)).toBe(0);

    const created = await docs().create({
      data: {
        title: 'Usage count article',
        body: `Inline ${file.url}`,
        sections: [{ __component: 'shared.text-block', text: `Component ${file.url}` }],
      },
      status: 'draft',
    });
    await docs().publish({ documentId: created.documentId });

    // 2 rows (draft + published) x 2 fields (article.body + text-block.text) = 4 text usages
    const beforeCount = await usageService.count(file.id);
    expect(beforeCount).toBe(4);

    const job = await runJob({ fileIds: [file.id] });
    expect(job.counts).toMatchObject({ total: 1, done: 1, failed: 0 });

    const webp = (await webpOf(file))!;
    expect(await usageService.count(file.id)).toBe(0);
    expect(await usageService.count(webp.id)).toBe(4);

    const pair = await app.strapi.db.query('plugin::webpify.pair').findOne({ where: { originalId: file.id } });
    expect(pair.migratedUsageCount).toBe(4);
  });

  it('reports the owning article entry when a file is referenced only in a component text field', async () => {
    const file = await upload('comp-only.png', await makePng(256, 256), 'image/png');
    const created = await docs().create({
      data: {
        title: 'Component only',
        sections: [{ __component: 'shared.text-block', text: `Only in component: ${file.url}` }],
      },
      status: 'draft',
    });

    const job = await runJob({ fileIds: [file.id] });
    expect(job.counts).toMatchObject({ total: 1, done: 1, failed: 0 });

    const webp = (await webpOf(file))!;
    const draft = await view(created.documentId, 'draft');
    expect(draft.sections[0].text).toBe(`Only in component: ${webp.url}`);

    const call = hookCalls.find((c) => c.pair.originalId === file.id);
    expect(call).toBeDefined();
    expect(call.entries).toHaveLength(1);
    expect(call.entries[0]).toMatchObject({ uid: ARTICLE, documentId: created.documentId });
  });

  it('rolls back text URL changes when per-file migration fails midway', async () => {
    const file = await upload('rollback.png', await makePng(256, 256), 'image/png');
    const created = await docs().create({
      data: {
        title: `Title ${file.url}`,
        body: `Body ${file.url}`,
        editor: `<img src="${file.url}" />`,
        hero: { caption: `Caption ${file.url}` },
      },
      status: 'draft',
    });
    await docs().publish({ documentId: created.documentId });

    const filesBefore = (await app.files()).length;
    const off = app.strapi.db.lifecycles.subscribe({
      models: ['plugin::webpify.pair'],
      beforeCreate(event: any) {
        if (event.params.data.originalId === file.id) throw new Error('simulated pair failure');
      },
    });
    let job;
    try {
      job = await runJob({ fileIds: [file.id] });
    } finally {
      off();
    }

    expect(job.items[0]).toMatchObject({ fileId: file.id, status: 'failed' });
    expect(job.items[0].reason).toContain('simulated pair failure');
    expect((await app.files()).length).toBe(filesBefore);
    expect(await webpOf(file)).toBeNull();

    for (const status of ['draft', 'published'] as const) {
      const row = await view(created.documentId, status);
      expect(row.title).toBe(`Title ${file.url}`);
      expect(row.body).toBe(`Body ${file.url}`);
      expect(row.editor).toBe(`<img src="${file.url}" />`);
      expect(row.hero.caption).toBe(`Caption ${file.url}`);
    }
    expect(await app.strapi.plugin('webpify').service('usage').count(file.id)).toBeGreaterThan(0);
  });

  it('paginates tables in 500-row pages and rewrites rows past the first page', async () => {
    const file = await upload('paged.png', await makePng(256, 256), 'image/png');

    // Insert 520 article rows directly in DB to span multiple 500-row pages.
    const knex = app.strapi.db.connection;
    const batch: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 520; i++) {
      batch.push({
        document_id: `paged-doc-${i}`,
        title: `Paged ${i}`,
        body: i === 0 || i === 515 ? `Row ${i} uses ${file.url}` : `Row ${i} plain`,
        locale: 'en',
      });
    }
    for (let i = 0; i < batch.length; i += 100) {
      await knex('articles').insert(batch.slice(i, i + 100));
    }

    expect(await app.strapi.plugin('webpify').service('usage').count(file.id)).toBe(2);

    const job = await runJob({ fileIds: [file.id] });
    expect(job.counts).toMatchObject({ total: 1, done: 1, failed: 0 });

    const webp = (await webpOf(file))!;
    const first = await knex('articles').where({ document_id: 'paged-doc-0' }).first();
    const late = await knex('articles').where({ document_id: 'paged-doc-515' }).first();
    const plain = await knex('articles').where({ document_id: 'paged-doc-250' }).first();

    expect(first.body).toBe(`Row 0 uses ${webp.url}`);
    expect(late.body).toBe(`Row 515 uses ${webp.url}`);
    expect(plain.body).toBe('Row 250 plain');
    expect(await app.strapi.plugin('webpify').service('usage').count(file.id)).toBe(0);
  });
});
