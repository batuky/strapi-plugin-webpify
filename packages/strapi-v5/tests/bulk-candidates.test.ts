import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makeGif, makeJpeg, makePng } from './helpers/images';

const names = (res: any) => res.body.data.map((f: any) => f.name).sort();

describe('bulk conversion candidates', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await bootApp({ webpify: { convertOnUpload: false, excludedFolders: ['Private'] } });
    const photos = (await app.admin.createFolder('Photos')).body.data;
    const priv = (await app.admin.createFolder('Private')).body.data;
    const nested = (await app.admin.createFolder('Inner', priv.id)).body.data;
    const up = async (filename: string, buffer: Buffer, contentType: string, folder?: number) =>
      app.admin.upload({ buffer, filename, contentType, fileInfo: folder ? { folder } : undefined });
    await up('root.png', await makePng(64, 64), 'image/png');
    await up('big.jpg', await makeJpeg(256, 256), 'image/jpeg');
    await up('shot.jpeg', await makeJpeg(48, 48), 'image/jpeg', photos.id);
    await up('secret.png', await makePng(64, 64), 'image/png', priv.id);
    await up('deep.png', await makePng(64, 64), 'image/png', nested.id);
    await up('anim.gif', await makeGif(), 'image/gif');
    await up('already.webp', await (await import('sharp')).default(await makePng()).webp().toBuffer(), 'image/webp');
  });
  afterAll(async () => {
    await app?.destroy();
  });

  it('lists png/jpg/jpeg outside excluded folders only', async () => {
    const res = await app.admin.get('/webpify/candidates');
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(['big.jpg', 'root.png', 'shot.jpeg']);
    expect(res.body.meta.pagination.total).toBe(3);
  });

  it('filters by folder, type and size, and paginates', async () => {
    const files = await app.files();
    const photos = (await app.strapi.db.query('plugin::upload.folder').findOne({ where: { name: 'Photos' } })).id;
    expect(names(await app.admin.get(`/webpify/candidates?folder=${photos}`))).toEqual(['shot.jpeg']);
    expect(names(await app.admin.get('/webpify/candidates?mime=image/png'))).toEqual(['root.png']);
    const big = files.find((f) => f.name === 'big.jpg')!;
    expect(names(await app.admin.get(`/webpify/candidates?minSize=${big.size - 0.01}`))).toEqual(['big.jpg']);
    expect(names(await app.admin.get(`/webpify/candidates?maxSize=${big.size - 0.01}`))).toEqual(['root.png', 'shot.jpeg']);
    const page2 = await app.admin.get('/webpify/candidates?page=2&pageSize=2');
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.meta.pagination).toMatchObject({ page: 2, pageSize: 2, total: 3, pageCount: 2 });
  });

  it('requires the read permission', async () => {
    const none = await app.createAdminClient([{ action: 'plugin::webpify.settings' }]);
    expect((await none.get('/webpify/candidates')).status).toBe(403);
    const read = await app.createAdminClient([{ action: 'plugin::webpify.read' }]);
    expect((await read.get('/webpify/candidates')).status).toBe(200);
  });

  it('includes image/jpg candidates and matches them under jpg/jpeg mime filter', async () => {
    const uploaded = await app.admin.upload({
      buffer: await makeJpeg(64, 64),
      filename: 'legacy-mime.jpg',
      contentType: 'image/jpeg',
    });
    const id = uploaded.body[0].id;
    await app.strapi.db.query('plugin::upload.file').update({ where: { id }, data: { mime: 'image/jpg' } });
    try {
      const all = await app.admin.get('/webpify/candidates?pageSize=100');
      expect(names(all)).toContain('legacy-mime.jpg');
      const filtered = await app.admin.get('/webpify/candidates?mime=jpg&pageSize=100');
      expect(names(filtered)).toContain('legacy-mime.jpg');
    } finally {
      await app.strapi.db.query('plugin::upload.file').delete({ where: { id } });
    }
  });
});
