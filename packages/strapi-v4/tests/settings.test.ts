import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makePng } from './helpers/images';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('settings API', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp({ webpifyConfig: { convertOnUpload: false, quality: 60, maxSyncMB: 7 } });
  });
  afterAll(() => t.destroy());

  const get = (token = t.adminToken) => t.agent.get('/webpify/settings').set(auth(token));
  const put = (body: unknown, token = t.adminToken) =>
    t.agent.put('/webpify/settings').set(auth(token)).send(body as object);
  const reset = (token = t.adminToken) => t.agent.delete('/webpify/settings').set(auth(token));
  const uploadExt = async (name: string) => {
    const res = await t.upload(await makePng(), { filename: name, contentType: 'image/png' });
    return (await t.findFile(res.body[0].id)).ext;
  };

  it('opens with the config values and never exposes ops limits', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toEqual({
      convertOnUpload: false,
      quality: 60,
      lossless: false,
      excludedFolders: [],
      keepIfLarger: false,
      metadata: 'strip',
      maxWidth: null,
      maxHeight: null,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/maxSync|effort/);
  });

  it('saved values override config for later uploads, and reset restores config', async () => {
    expect(await uploadExt('before.png')).toBe('.png');

    const saved = await put({ convertOnUpload: true, quality: 90 });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings).toMatchObject({ convertOnUpload: true, quality: 90 });
    expect((await get()).body.data.settings).toMatchObject({ convertOnUpload: true, quality: 90 });
    expect(await uploadExt('after.png')).toBe('.webp');

    const restored = await reset();
    expect(restored.status).toBe(200);
    expect(restored.body.data.settings).toMatchObject({ convertOnUpload: false, quality: 60 });
    expect(await uploadExt('restored.png')).toBe('.png');
  });

  it('rejects invalid values with 400 and keeps the previous settings', async () => {
    const bad = [
      { quality: 0 },
      { quality: 101 },
      { quality: 'high' },
      { convertOnUpload: 'yes' },
      { lossless: 'yes' },
      { lossless: 1 },
      { excludedFolders: 'x' },
      { excludedFolders: [{}] },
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
      { effort: -1 },
      { effort: 7 },
      { effort: 1.5 },
    ];
    for (const body of bad) expect((await put(body)).status).toBe(400);
    expect((await get()).body.data.settings.quality).toBe(60);
  });

  it('stores, clears, and resets maxWidth and maxHeight', async () => {
    const saved = await put({ maxWidth: 1920, maxHeight: 1080 });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings).toMatchObject({ maxWidth: 1920, maxHeight: 1080 });
    expect(saved.body.data.overridden).toBe(true);

    const cleared = await put({ maxWidth: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.settings).toMatchObject({ maxWidth: null, maxHeight: 1080 });

    const restored = await reset();
    expect(restored.status).toBe(200);
    expect(restored.body.data.settings).toMatchObject({ maxWidth: null, maxHeight: null });
    expect(restored.body.data.overridden).toBe(false);
  });

  it('stores and resets metadata mode', async () => {
    const saved = await put({ metadata: 'keep-icc' });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings.metadata).toBe('keep-icc');
    expect(saved.body.data.overridden).toBe(true);

    const restored = await reset();
    expect(restored.status).toBe(200);
    expect(restored.body.data.settings.metadata).toBe('strip');
    expect(restored.body.data.overridden).toBe(false);
  });

  it('stores and resets lossless', async () => {
    const saved = await put({ lossless: true });
    expect(saved.status).toBe(200);
    expect(saved.body.data.settings.lossless).toBe(true);
    expect(saved.body.data.overridden).toBe(true);

    const restored = await reset();
    expect(restored.status).toBe(200);
    expect(restored.body.data.settings.lossless).toBe(false);
    expect(restored.body.data.overridden).toBe(false);
  });

  it('ignores ops limits sent by the client', async () => {
    const res = await put({ quality: 70, maxSyncMB: 999, effort: 6 });
    expect(res.status).toBe(200);
    const stored = await t.strapi.store({ type: 'plugin', name: 'webpify' }).get({ key: 'settings' });
    expect(stored).not.toHaveProperty('maxSyncMB');
    expect(stored).not.toHaveProperty('effort');
    await reset();
  });

  it('is forbidden without the settings permission and allowed with it', async () => {
    const denied = await t.createLimitedAdmin([], 'nosettings@example.com');
    expect((await get(denied)).status).toBe(403);
    expect((await put({ quality: 50 }, denied)).status).toBe(403);
    expect((await reset(denied)).status).toBe(403);
    expect((await t.agent.get('/webpify/settings')).status).toBe(401);

    const allowed = await t.createLimitedAdmin(['plugin::webpify.settings'], 'settings@example.com');
    expect((await get(allowed)).status).toBe(200);
  });

  it('allows upload-defaults with plugin::upload.read (and no webpify.settings) without exposing ops limits', async () => {
    const editor = await t.createLimitedAdmin(['plugin::upload.read'], 'editor@example.com');
    expect((await get(editor)).status).toBe(403);
    const res = await t.agent.get('/webpify/upload-defaults').set(auth(editor));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      convertOnUpload: false,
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
    expect(JSON.stringify(res.body)).not.toMatch(/maxSync|keepIfLarger|concurrency|effort/);

    const denied = await t.createLimitedAdmin([], 'noupload@example.com');
    expect((await t.agent.get('/webpify/upload-defaults').set(auth(denied))).status).toBe(403);
  });

  it('uses unified lock defaults (30s / 10s / 15s) and removes jobPollMs', () => {
    const cfg = t.strapi.config.get('plugin.webpify');
    expect(cfg).toMatchObject({
      lockTtlMs: 30_000,
      lockHeartbeatMs: 10_000,
      lockRetryMs: 15_000,
    });
    expect(cfg).not.toHaveProperty('jobPollMs');
  });

  it('handles concurrent authenticated requests through the test helper without connection resets', async () => {
    expect(t.strapi.server.httpServer.listening).toBe(true);
    const responses = await Promise.all([
      ...Array.from({ length: 10 }, () => get()),
      ...Array.from({ length: 10 }, (_, i) => new Promise((r) => setTimeout(r, i * 2)).then(() => get())),
    ]);
    expect(responses.map((r) => r.status)).toEqual(Array(20).fill(200));
  });
});

describe('config validation', () => {
  it('refuses to boot with invalid config values', async () => {
    await expect(bootApp({ webpifyConfig: { quality: 500 } })).rejects.toThrow(/quality/);
    await expect(bootApp({ webpifyConfig: { lossless: 'yes' } })).rejects.toThrow(/lossless/);
    await expect(bootApp({ webpifyConfig: { effort: -1 } })).rejects.toThrow(/effort/);
    await expect(bootApp({ webpifyConfig: { effort: 7 } })).rejects.toThrow(/effort/);
    await expect(bootApp({ webpifyConfig: { effort: 2.5 } })).rejects.toThrow(/effort/);
    await expect(bootApp({ webpifyConfig: { maxWidth: 0 } })).rejects.toThrow(/maxWidth/);
    await expect(bootApp({ webpifyConfig: { maxHeight: 1.5 } })).rejects.toThrow(/maxHeight/);
    await expect(bootApp({ webpifyConfig: { metadata: 'all' } })).rejects.toThrow(/metadata/);
    await expect(bootApp({ webpifyConfig: { lockRetryMs: 0 } })).rejects.toThrow(/lockRetryMs/);
  });
});
