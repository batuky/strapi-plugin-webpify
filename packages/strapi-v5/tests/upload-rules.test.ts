import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { imageInfo, makeGif, makePng, makeSvg, makeTinyPng } from './helpers/images';

describe('per-file choice, skips and channels', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await bootApp({ webpify: { excludedFolders: ['Email templates'] } });
  });
  afterAll(async () => {
    await app?.destroy();
  });

  const byName = async (name: string) => (await app.files()).find((f) => f.name === name)!;

  it('keeps the own format when fileInfo.webpify.convert is false', async () => {
    await app.admin.upload({
      buffer: await makePng(200, 200),
      filename: 'keep.png',
      contentType: 'image/png',
      fileInfo: { name: 'keep.png', webpify: { convert: false } },
    });
    const file = await byName('keep.png');
    expect(file.mime).toBe('image/png');
    expect((await imageInfo(app.readUpload(file.url))).format).toBe('png');
  });

  it('does not convert by default in an excluded folder (including subfolders), unless asked', async () => {
    const parent = await app.admin.createFolder('Email templates');
    const child = await app.admin.createFolder('2026', parent.body.data.id);
    const png = await makePng(200, 200);
    await app.admin.upload({
      buffer: png,
      filename: 'mail.png',
      contentType: 'image/png',
      fileInfo: { name: 'mail.png', folder: child.body.data.id },
    });
    await app.admin.upload({
      buffer: png,
      filename: 'forced.png',
      contentType: 'image/png',
      fileInfo: { name: 'forced.png', folder: parent.body.data.id, webpify: { convert: true } },
    });
    expect((await byName('mail.png')).mime).toBe('image/png');
    expect((await byName('forced.webp')).mime).toBe('image/webp');
    expect(app.logs.some((l) => l.includes('mail.png') && l.includes('excluded-folder'))).toBe(true);
  });

  it('resolves excluded folders by pathId even when pathId differs from id', async () => {
    const folder = await app.strapi.db.query('plugin::upload.folder').findOne({ where: { name: 'Email templates' } });
    expect(folder).toBeTruthy();
    await app.strapi.db.query('plugin::upload.folder').update({
      where: { id: folder.id },
      data: { pathId: 999, path: '/999' },
    });
    const res = await app.admin.upload({
      buffer: await makePng(200, 200),
      filename: 'pathid-mismatch.png',
      contentType: 'image/png',
      fileInfo: { name: 'pathid-mismatch.png', folder: folder.id },
    });
    expect(res.status).toBeLessThan(300);
    expect((await byName('pathid-mismatch.png')).mime).toBe('image/png');
    expect(res.body[0].webpify).toEqual({ status: 'kept', reason: 'excluded-folder' });
  });

  it('uploads gif and svg in their own format', async () => {
    await app.admin.upload({ buffer: await makeGif(), filename: 'anim.gif', contentType: 'image/gif' });
    await app.admin.upload({ buffer: makeSvg(), filename: 'logo.svg', contentType: 'image/svg+xml' });
    expect((await byName('anim.gif')).mime).toBe('image/gif');
    expect((await byName('logo.svg')).mime).toBe('image/svg+xml');
  });

  it('keeps the original when the webp would be larger, and says why', async () => {
    const res = await app.admin.upload({
      buffer: await makeTinyPng(),
      filename: 'tiny.png',
      contentType: 'image/png',
    });
    expect((await byName('tiny.png')).mime).toBe('image/png');
    expect(app.logs.some((l) => l.includes('tiny.png') && l.includes('larger'))).toBe(true);
    expect(res.body[0].webpify).toEqual({ status: 'kept', reason: 'larger' });
  });

  it('never converts on Replace media, and says why', async () => {
    await app.admin.upload({
      buffer: await makePng(200, 200),
      filename: 'orig.png',
      contentType: 'image/png',
      fileInfo: { name: 'orig.png', webpify: { convert: false } },
    });
    const before = await byName('orig.png');
    const res = await app.admin.replace(before.id, {
      buffer: await makePng(300, 300),
      filename: 'new.png',
      contentType: 'image/png',
    });
    expect(res.status).toBeLessThan(300);
    const after = (await app.files()).find((f) => f.id === before.id)!;
    expect(after.mime).toBe('image/png');
    expect(after.ext).toBe('.png');
    expect((await imageInfo(app.readUpload(after.url))).format).toBe('png');
    expect(app.logs.some((l) => l.includes('(replace)'))).toBe(true);
  });

  it('converts REST /api/upload uploads by the config default', async () => {
    const api = await app.createApiClient();
    const res = await api.upload(
      { buffer: await makePng(200, 200), filename: 'rest.png', contentType: 'image/png' },
      { path: '/api/upload' },
    );
    expect(res.status).toBeLessThan(300);
    expect((await byName('rest.webp')).mime).toBe('image/webp');
  });

  it('converts programmatic service uploads by the config default', async () => {
    await app.serviceUpload({ buffer: await makePng(200, 200), filename: 'prog.png', contentType: 'image/png' });
    expect((await byName('prog.webp')).mime).toBe('image/webp');
  });
});
