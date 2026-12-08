import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makePng } from './helpers/images';

const upload = async (t: TestApp, name: string, fileInfo: Record<string, unknown> = {}) => {
  const res = await t.upload(await makePng(), { filename: name, contentType: 'image/png', fileInfo });
  expect(res.status).toBe(200);
  return t.findFile(res.body[0].id);
};

describe('convertOnUpload: false', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { convertOnUpload: false } });
  });
  afterAll(() => t.destroy());

  it('does not convert by default', async () => {
    expect((await upload(t, 'a.png')).ext).toBe('.png');
  });

  it('still converts when fileInfo.webpify.convert is true', async () => {
    expect((await upload(t, 'b.png', { webpify: { convert: true } })).ext).toBe('.webp');
  });

  it('lets a value saved in the plugin store override the config default', async () => {
    await t.strapi
      .store({ type: 'plugin', name: 'webpify' })
      .set({ key: 'settings', value: { convertOnUpload: true } });
    expect((await upload(t, 'c.png')).ext).toBe('.webp');
    await t.strapi.store({ type: 'plugin', name: 'webpify' }).delete({ key: 'settings' });
    expect((await upload(t, 'd.png')).ext).toBe('.png');
  });
});

describe('excluded folders', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { excludedFolders: ['Email templates'] } });
  });
  afterAll(() => t.destroy());

  it('does not convert by default in an excluded folder or its subfolders, but does elsewhere', async () => {
    const excluded = await t.createFolder('Email templates');
    const nested = await t.createFolder('Nested', excluded.id);
    const other = await t.createFolder('Blog');

    expect((await upload(t, 'e1.png', { folder: excluded.id })).ext).toBe('.png');
    expect((await upload(t, 'e2.png', { folder: nested.id })).ext).toBe('.png');
    expect((await upload(t, 'o1.png', { folder: other.id })).ext).toBe('.webp');
    expect((await upload(t, 'root.png')).ext).toBe('.webp');
  });

  it('converts in an excluded folder when fileInfo.webpify.convert is true', async () => {
    const folder = (await t.strapi.db.query('plugin::upload.folder').findOne({ where: { name: 'Email templates' } }))!;
    expect((await upload(t, 'e3.png', { folder: folder.id, webpify: { convert: true } })).ext).toBe('.webp');
  });
});

describe('thresholds', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { maxSyncMB: 0.001 } });
  });
  afterAll(() => t.destroy());

  it('uploads files over the size threshold in their own format', async () => {
    expect((await upload(t, 'big.png')).ext).toBe('.png');
    expect(t.logs.join('\n')).toContain('reason: threshold');
  });
});
