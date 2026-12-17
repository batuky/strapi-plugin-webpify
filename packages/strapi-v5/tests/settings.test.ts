import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makePng } from './helpers/images';

const URL_ = '/webpify/settings';

describe('settings page API', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await bootApp({ webpify: { quality: 60, maxSyncMB: 5, keepIfLarger: false } });
  });
  afterAll(async () => {
    await app?.destroy();
  });

  const png = async (name: string) => ({ buffer: await makePng(256, 256), filename: name, contentType: 'image/png' });
  const lastFile = async () => (await app.files()).at(-1)!;

  it('registers the plugin permission actions', async () => {
    const res = await app.admin.get('/admin/permissions');
    const ids = JSON.stringify(res.body);
    for (const a of ['read', 'convert', 'delete', 'settings']) expect(ids).toContain(`plugin::webpify.${a}`);
  });

  it('opens with the config values and hides ops limits', async () => {
    const res = await app.admin.get(URL_);
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toEqual({
      convertOnUpload: true,
      quality: 60,
      lossless: false,
      excludedFolders: [],
      keepIfLarger: false,
      metadata: 'strip',
      maxWidth: null,
      maxHeight: null,
    });
    expect(res.body.data.defaults.quality).toBe(60);
    expect(res.body.data.overridden).toEqual([]);
    expect(JSON.stringify(res.body)).not.toMatch(/maxSync|heapPause|concurrency|delayBetween|effort/);
  });

  it('role without the settings permission gets 403', async () => {
    const limited = await app.createAdminClient([{ action: 'plugin::webpify.read' }]);
    expect((await limited.get(URL_)).status).toBe(403);
    expect((await limited.put(URL_, { quality: 10 })).status).toBe(403);
    expect((await limited.delete(URL_)).status).toBe(403);
    const allowed = await app.createAdminClient([{ action: 'plugin::webpify.settings' }]);
    expect((await allowed.get(URL_)).status).toBe(200);
  });

  it('allows upload-defaults with plugin::upload.read (and no webpify.settings) without exposing ops limits', async () => {
    const editor = await app.createAdminClient([{ action: 'plugin::upload.read' }]);
    expect((await editor.get(URL_)).status).toBe(403);
    const res = await editor.get('/webpify/upload-defaults');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      convertOnUpload: true,
      quality: 60,
      lossless: false,
      metadata: 'strip',
      maxWidth: null,
      maxHeight: null,
      excludedFolders: [],
    });
    expect(Object.keys(res.body.data).sort()).toEqual([
      'convertOnUpload',
      'excludedFolders',
      'lossless',
      'maxHeight',
      'maxWidth',
      'metadata',
      'quality',
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/maxSync|keepIfLarger|heapPause|concurrency|effort/);

    const denied = await app.createAdminClient([{ action: 'plugin::webpify.read' }]);
    expect((await denied.get('/webpify/upload-defaults')).status).toBe(403);
  });

  it('saved values override config for later uploads, and reset brings config back', async () => {
    await app.admin.upload(await png('before.png'));
    const sizeAtConfigQuality = (await lastFile()).size;

    const saved = await app.admin.put(URL_, { quality: 20 });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings.quality).toBe(20);
    expect(saved.body.data.overridden).toEqual(['quality']);
    expect((await app.admin.get(URL_)).body.data.settings.quality).toBe(20);

    await app.admin.upload(await png('low.png'));
    const low = await lastFile();
    expect(low.mime).toBe('image/webp');
    expect(low.size).toBeLessThan(sizeAtConfigQuality);

    await app.admin.put(URL_, { convertOnUpload: false });
    await app.admin.upload(await png('off.png'));
    expect((await lastFile()).mime).toBe('image/png');

    const reset = await app.admin.delete(URL_);
    expect(reset.status).toBe(200);
    expect(reset.body.data.settings).toMatchObject({ quality: 60, convertOnUpload: true });
    expect(reset.body.data.overridden).toEqual([]);
    await app.admin.upload(await png('after.png'));
    const after = await lastFile();
    expect(after.mime).toBe('image/webp');
    expect(after.size).toBe(sizeAtConfigQuality);
  });

  it('rejects invalid values and ops keys without changing anything', async () => {
    for (const body of [
      { quality: 0 },
      { quality: 101 },
      { quality: 'high' },
      { convertOnUpload: 'yes' },
      { lossless: 'yes' },
      { lossless: 1 },
      { excludedFolders: 'a' },
      { keepIfLarger: 1 },
      { maxWidth: 0 },
      { maxWidth: -100 },
      { maxWidth: 100.5 },
      { maxWidth: '800' },
      { maxHeight: 0 },
      { maxHeight: -1 },
      { maxHeight: 50.25 },
      { maxHeight: true },
      { metadata: 'all' },
      { metadata: 'keep-exif' },
      { metadata: '' },
      { metadata: null },
      { metadata: true },
      { effort: 4 },
      { maxSyncMB: 1 },
      { heapPauseRatio: 0.8 },
      { lockTtlMs: 5000 },
    ]) {
      expect((await app.admin.put(URL_, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await app.admin.get(URL_)).body.data.overridden).toEqual([]);
  });

  it('stores, clears, and resets maxWidth and maxHeight', async () => {
    const saved = await app.admin.put(URL_, { maxWidth: 1920, maxHeight: 1080 });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings).toMatchObject({ maxWidth: 1920, maxHeight: 1080 });
    expect(saved.body.data.overridden).toEqual(expect.arrayContaining(['maxWidth', 'maxHeight']));

    const cleared = await app.admin.put(URL_, { maxWidth: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.settings).toMatchObject({ maxWidth: null, maxHeight: 1080 });

    const reset = await app.admin.delete(URL_);
    expect(reset.status).toBe(200);
    expect(reset.body.data.settings).toMatchObject({ maxWidth: null, maxHeight: null });
    expect(reset.body.data.overridden).toEqual([]);
  });

  it('stores and resets metadata mode', async () => {
    const saved = await app.admin.put(URL_, { metadata: 'keep-icc' });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings.metadata).toBe('keep-icc');
    expect(saved.body.data.overridden).toEqual(['metadata']);

    const reset = await app.admin.delete(URL_);
    expect(reset.status).toBe(200);
    expect(reset.body.data.settings.metadata).toBe('strip');
    expect(reset.body.data.overridden).toEqual([]);
  });

  it('stores and resets lossless', async () => {
    const saved = await app.admin.put(URL_, { lossless: true });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings.lossless).toBe(true);
    expect(saved.body.data.overridden).toContain('lossless');

    const reset = await app.admin.delete(URL_);
    expect(reset.status).toBe(200);
    expect(reset.body.data.settings.lossless).toBe(false);
    expect(reset.body.data.overridden).toEqual([]);
  });

  it('handles concurrent authenticated requests through the test helper without connection resets', async () => {
    expect(app.strapi.server.httpServer.listening).toBe(true);
    const responses = await Promise.all([
      ...Array.from({ length: 10 }, () => app.admin.get(URL_)),
      ...Array.from({ length: 10 }, (_, i) => new Promise((r) => setTimeout(r, i * 2)).then(() => app.admin.get(URL_))),
    ]);
    expect(responses.map((r) => r.status)).toEqual(Array(20).fill(200));
  });
});

describe('config validation', () => {
  it('refuses to boot with an invalid webpify config', async () => {
    await expect(bootApp({ webpify: { quality: 500 } })).rejects.toThrow(/quality/i);
    await expect(bootApp({ webpify: { lossless: 'yes' } })).rejects.toThrow(/lossless/i);
    await expect(bootApp({ webpify: { effort: -1 } })).rejects.toThrow(/effort/i);
    await expect(bootApp({ webpify: { effort: 7 } })).rejects.toThrow(/effort/i);
    await expect(bootApp({ webpify: { effort: 2.5 } })).rejects.toThrow(/effort/i);
    await expect(bootApp({ webpify: { maxWidth: 0 } })).rejects.toThrow(/maxWidth/i);
    await expect(bootApp({ webpify: { maxHeight: 1.5 } })).rejects.toThrow(/maxHeight/i);
    await expect(bootApp({ webpify: { metadata: 'all' } })).rejects.toThrow(/metadata/i);
    await expect(bootApp({ webpify: { heapPauseRatio: 0.5, heapResumeRatio: 0.6 } })).rejects.toThrow(/heapResumeRatio/i);
  });
});
