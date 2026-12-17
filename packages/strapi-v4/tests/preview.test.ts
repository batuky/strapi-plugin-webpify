import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makeGif, makeJpeg, makePng, makeTinyPng } from './helpers/images';

const sharp = createRequire(import.meta.url)('sharp') as typeof import('sharp');
const URL_ = '/webpify/preview';

const decodeDataUrl = (dataUrl: string): Buffer => {
  const prefix = 'data:image/webp;base64,';
  expect(dataUrl.startsWith(prefix)).toBe(true);
  return Buffer.from(dataUrl.slice(prefix.length), 'base64');
};

describe('preview endpoint (v4)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await bootApp({
      webpifyConfig: {
        convertOnUpload: false,
        quality: 80,
        keepIfLarger: false,
        maxSyncMB: 0.05, // ~51 KB
        maxSyncMegapixels: 0.02, // 20,000 pixels
      },
    });
  });

  afterAll(async () => {
    await t?.destroy();
  });

  const postPreview = (token = t.adminToken) =>
    t.agent.post(URL_).set('Authorization', `Bearer ${token}`);

  const uploadsDir = () =>
    path.join(t.strapi.dirs?.static?.public ?? path.join(t.strapi.dirs.app.root, 'public'), 'uploads');
  const fileCount = () => t.strapi.db.query('plugin::upload.file').count();
  const pairCount = () => t.strapi.db.query('plugin::webpify.pair').count();

  it('converts an uploaded file in file mode and persists nothing', async () => {
    const input = await makePng(100, 80); // 8,000 px, well under limits
    const filesBefore = await fileCount();
    const diskBefore = fs.readdirSync(uploadsDir());
    const pairsBefore = await pairCount();

    const res = await postPreview()
      .attach('file', input, { filename: 'sample.png', contentType: 'image/png' })
      .field('quality', '70');

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data).toMatchObject({
      status: 'converted',
      mime: 'image/webp',
      originalBytes: input.length,
      width: 100,
      height: 80,
      mode: 'lossy',
      quality: 70,
      skipReason: null,
    });
    expect(data.outputBytes).toBeGreaterThan(0);
    expect(data.outputBytes).toBeLessThan(input.length);

    const decoded = decodeDataUrl(data.image);
    expect(decoded.length).toBe(data.outputBytes);
    const meta = await sharp(decoded).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(100);
    expect(meta.height).toBe(80);

    // Persists nothing: no media record, stored file, or Pair created.
    expect(await fileCount()).toBe(filesBefore);
    expect(fs.readdirSync(uploadsDir())).toEqual(diskBefore);
    expect(await pairCount()).toBe(pairsBefore);
  });

  it('converts an existing media file in id mode via the bulk Original-reading path and persists nothing', async () => {
    const input = await makeJpeg(100, 80);
    const uploaded = await t.upload(input, { filename: 'existing.jpg', contentType: 'image/jpeg' });
    expect(uploaded.status).toBe(200);
    const fileId = uploaded.body[0].id;
    const storedBytes = t.readStored(uploaded.body[0].url).length;

    const filesBefore = await fileCount();
    const diskBefore = fs.readdirSync(uploadsDir());
    const pairsBefore = await pairCount();

    const res = await postPreview().send({ fileId, quality: 60 });

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data).toMatchObject({
      status: 'converted',
      mime: 'image/webp',
      originalBytes: storedBytes,
      width: 100,
      height: 80,
      mode: 'lossy',
      quality: 60,
      skipReason: null,
    });
    const decoded = decodeDataUrl(data.image);
    expect((await sharp(decoded).metadata()).format).toBe('webp');

    expect(await fileCount()).toBe(filesBefore);
    expect(fs.readdirSync(uploadsDir())).toEqual(diskBefore);
    expect(await pairCount()).toBe(pairsBefore);
  });

  it('reads remote HTTP URL Originals in id mode the same way bulk conversion does', async () => {
    const remotePng = await makePng(90, 70);
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(remotePng);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const uploaded = await t.upload(await makePng(40, 40), {
        filename: 'remote.png',
        contentType: 'image/png',
      });
      const fileId = uploaded.body[0].id;
      await t.strapi.db.query('plugin::upload.file').update({
        where: { id: fileId },
        data: { url: `http://127.0.0.1:${port}/remote.png` },
      });

      const res = await postPreview().send({ fileId });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        status: 'converted',
        mime: 'image/webp',
        originalBytes: remotePng.length,
        width: 90,
        height: 70,
        skipReason: null,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('enforces plugin::upload.assets.create permission (403 without, 200 with)', async () => {
    const input = await makePng(64, 64);

    const readOnly = await t.createLimitedAdmin(['plugin::upload.read'], 'preview-ro@example.com');
    const denied = await postPreview(readOnly).attach('file', input, {
      filename: 'a.png',
      contentType: 'image/png',
    });
    expect(denied.status).toBe(403);

    const creator = await t.createLimitedAdmin(['plugin::upload.assets.create'], 'preview-creator@example.com');
    const allowed = await postPreview(creator).attach('file', input, {
      filename: 'a.png',
      contentType: 'image/png',
    });
    expect(allowed.status).toBe(200);
    expect(allowed.body.data.status).toBe('converted');
  });

  it('reports threshold (MB without decoding, and megapixels), unsupported, and larger', async () => {
    // 1. Over maxSyncMB (0.05 MB = ~52 KB): invalid image bytes prove sharp does not decode it.
    const oversized = Buffer.alloc(60 * 1024, 0x42);
    const overMb = await postPreview().attach('file', oversized, {
      filename: 'huge.png',
      contentType: 'image/png',
    });
    expect(overMb.status).toBe(200);
    expect(overMb.body.data).toMatchObject({
      status: 'skipped',
      image: null,
      mime: null,
      originalBytes: oversized.length,
      outputBytes: null,
      width: null,
      height: null,
      skipReason: 'threshold',
    });

    // 2. Over maxSyncMegapixels (0.02 MP = 20,000 px): 200x150 = 30,000 px.
    const bigDims = await makePng(200, 150);
    const overMp = await postPreview().attach('file', bigDims, {
      filename: 'wide.png',
      contentType: 'image/png',
    });
    expect(overMp.status).toBe(200);
    expect(overMp.body.data.status).toBe('skipped');
    expect(overMp.body.data.skipReason).toBe('threshold');

    // 3. Unsupported format (GIF).
    const gif = await makeGif();
    const unsup = await postPreview().attach('file', gif, {
      filename: 'anim.gif',
      contentType: 'image/gif',
    });
    expect(unsup.status).toBe(200);
    expect(unsup.body.data.status).toBe('skipped');
    expect(unsup.body.data.skipReason).toBe('unsupported');

    // 4. Larger output than input when keepIfLarger is false.
    const tiny = await makeTinyPng();
    const larger = await postPreview().attach('file', tiny, {
      filename: 'tiny.png',
      contentType: 'image/png',
    });
    expect(larger.status).toBe(200);
    expect(larger.body.data.status).toBe('skipped');
    expect(larger.body.data.skipReason).toBe('larger');
  });

  it('rejects invalid requests with 400 and unknown fileId with 404', async () => {
    expect((await postPreview().send({})).status).toBe(400);
    expect((await postPreview().send({ fileId: 'abc' })).status).toBe(400);
    expect((await postPreview().send({ fileId: 999999 })).status).toBe(404);

    const input = await makePng(64, 64);
    const both = await postPreview()
      .attach('file', input, { filename: 'a.png', contentType: 'image/png' })
      .field('fileId', '1');
    expect(both.status).toBe(400);

    const badQuality = await postPreview()
      .attach('file', input, { filename: 'a.png', contentType: 'image/png' })
      .field('quality', '200');
    expect(badQuality.status).toBe(400);
  });

  it('ignores client-supplied keepIfLarger and follows settings only', async () => {
    const tiny = await makeTinyPng();
    const res = await postPreview()
      .attach('file', tiny, { filename: 'tiny.png', contentType: 'image/png' })
      .field('keepIfLarger', 'true');

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('skipped');
    expect(res.body.data.skipReason).toBe('larger');
  });

  it('skips as threshold in id mode before reading when record size or HTTP Content-Length exceeds maxSyncMB', async () => {
    // 1. Media record size exceeds maxSyncMB (0.05 MB = ~52 KB): point URL at a missing file so reading would throw.
    const uploaded = await t.upload(await makePng(40, 40), {
      filename: 'huge-record.png',
      contentType: 'image/png',
    });
    const fileId = uploaded.body[0].id;
    await t.strapi.db.query('plugin::upload.file').update({
      where: { id: fileId },
      data: { size: 100, url: '/uploads/does-not-exist-huge.png' },
    });

    const recordRes = await postPreview().send({ fileId });
    expect(recordRes.status).toBe(200);
    expect(recordRes.body.data).toMatchObject({
      status: 'skipped',
      image: null,
      mime: null,
      originalBytes: 100_000,
      outputBytes: null,
      skipReason: 'threshold',
    });

    // 2. HTTP Content-Length exceeds maxSyncMB: server never finishes sending body, proving body is not buffered.
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(100 * 1024) });
      res.write(Buffer.alloc(16, 0x42));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      await t.strapi.db.query('plugin::upload.file').update({
        where: { id: fileId },
        data: { size: 1, url: `http://127.0.0.1:${port}/huge.png` },
      });

      const httpRes = await postPreview().send({ fileId });
      expect(httpRes.status).toBe(200);
      expect(httpRes.body.data).toMatchObject({
        status: 'skipped',
        image: null,
        mime: null,
        originalBytes: 100 * 1024,
        outputBytes: null,
        skipReason: 'threshold',
      });
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('honours lossless, metadata, and maxWidth/maxHeight Conversion options', async () => {
    const input = await makePng(120, 60);
    const res = await postPreview()
      .attach('file', input, { filename: 'resized.png', contentType: 'image/png' })
      .field('lossless', 'true')
      .field('metadata', 'keep-icc')
      .field('maxWidth', '60')
      .field('maxHeight', '60');

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'converted',
      mode: 'lossless',
      quality: null,
      width: 60,
      height: 30,
      skipReason: null,
    });
  });
});
