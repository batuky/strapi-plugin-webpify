import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import {
  imageInfo,
  makeGif,
  makeJpeg,
  makePng,
  makeSvg,
  makeTinyPng,
  readIccExifFixture,
  sniffFormat,
} from './helpers/images';

let t: TestApp;
beforeAll(async () => {
  t = await bootApp();
});
afterAll(() => t.destroy());

describe('upload-time conversion (defaults: convertOnUpload on)', () => {
  it('turns a PNG upload into a WebP file record and WebP formats, keeping name/alt/caption/folder', async () => {
    const folder = await t.createFolder('Blog');
    const res = await t.upload(
      await makePng(),
      {
        filename: 'hero.png',
        contentType: 'image/png',
        fileInfo: { alternativeText: 'A hero', caption: 'Caption', folder: folder.id },
      },
    );
    expect(res.status).toBe(200);
    expect(res.body[0].webpify).toEqual({ converted: true });
    const file = await t.findFile(res.body[0].id);

    expect(file.ext).toBe('.webp');
    expect(file.mime).toBe('image/webp');
    expect(file.name).toBe('hero.webp');
    expect(file.url).toMatch(/\.webp$/);
    expect(file.alternativeText).toBe('A hero');
    expect(file.caption).toBe('Caption');
    expect(file.folderPath).toBe(folder.path);
    expect(await sniffFormat(t.readStored(file.url))).toBe('webp');

    expect(Object.keys(file.formats ?? {}).sort()).toEqual(['large', 'medium', 'small', 'thumbnail']);
    for (const format of Object.values(file.formats!)) {
      expect(format.ext).toBe('.webp');
      expect(format.mime).toBe('image/webp');
      expect(await sniffFormat(t.readStored(format.url))).toBe('webp');
    }
  });

  it('turns a JPEG upload into WebP', async () => {
    const res = await t.upload(await makeJpeg(), { filename: 'photo.jpg', contentType: 'image/jpeg' });
    const file = await t.findFile(res.body[0].id);
    expect(file.name).toBe('photo.webp');
    expect(file.mime).toBe('image/webp');
  });

  it('keeps the file in its own format when fileInfo.webpify.convert is false', async () => {
    const res = await t.upload(await makePng(), {
      filename: 'logo.png',
      contentType: 'image/png',
      fileInfo: { webpify: { convert: false } },
    });
    const file = await t.findFile(res.body[0].id);
    expect(file.ext).toBe('.png');
    expect(file.mime).toBe('image/png');
    expect(file.name).toBe('logo.png');
    expect(await sniffFormat(t.readStored(file.url))).toBe('png');
    expect(res.body[0].webpify).toEqual({ converted: false, reason: 'disabled-by-request' });
    expect(t.logs.join('\n')).toContain('disabled-by-request');
  });

  it('uploads GIF and SVG files in their own format', async () => {
    const gif = await t.upload(await makeGif(), { filename: 'a.gif', contentType: 'image/gif' });
    const svg = await t.upload(makeSvg(), { filename: 'b.svg', contentType: 'image/svg+xml' });
    expect((await t.findFile(gif.body[0].id)).ext).toBe('.gif');
    expect((await t.findFile(svg.body[0].id)).ext).toBe('.svg');
  });

  it('keeps the original when the WebP would be larger', async () => {
    const res = await t.upload(await makeTinyPng(), { filename: 'dot.png', contentType: 'image/png' });
    const file = await t.findFile(res.body[0].id);
    expect(file.ext).toBe('.png');
    expect(res.body[0].webpify).toEqual({ converted: false, reason: 'larger' });
    expect(t.logs.join('\n')).toContain('reason: larger');
  });

  it('applies the default to REST and programmatic uploads', async () => {
    const rest = await t.restUpload(await makePng(), { filename: 'rest.png', contentType: 'image/png' });
    expect(rest.status).toBe(200);
    expect((await t.findFile(rest.body[0].id)).ext).toBe('.webp');

    const [programmatic] = await t.serviceUpload(await makePng(), {
      filename: 'prog.png',
      contentType: 'image/png',
    });
    expect(programmatic!.ext).toBe('.webp');
  });

  it('does not convert on Replace media: the file keeps its format and the reason is logged', async () => {
    const created = await t.upload(await makePng(), {
      filename: 'orig.png',
      contentType: 'image/png',
      fileInfo: { webpify: { convert: false } },
    });
    const id = created.body[0].id;
    const replaced = await t.replace(id, await makePng(800, 600), {
      filename: 'new.png',
      contentType: 'image/png',
    });
    expect(replaced.status).toBe(200);
    const file = await t.findFile(id);
    expect(file.ext).toBe('.png');
    expect(file.mime).toBe('image/png');
    expect(await sniffFormat(t.readStored(file.url))).toBe('png');
    expect(replaced.body.webpify).toEqual({ converted: false, reason: 'replace' });
    expect(t.logs.join('\n')).toContain('reason: replace');
  });

  it('ignores malformed fileInfo.webpify.quality and falls back to default quality', async () => {
    for (const badQuality of [0, 101, Number.NaN, 'bad']) {
      const res = await t.upload(await makePng(), {
        filename: `malformed-${String(badQuality)}.png`,
        contentType: 'image/png',
        fileInfo: { webpify: { convert: true, quality: badQuality } },
      });
      expect(res.status).toBe(200);
      expect(res.body[0].webpify).toEqual({ converted: true });
      const file = await t.findFile(res.body[0].id);
      expect(file.mime).toBe('image/webp');
    }
  });

  it('resizes uploaded images to fit maxWidth / maxHeight settings', async () => {
    const saved = await t.agent
      .put('/webpify/settings')
      .set({ Authorization: `Bearer ${t.adminToken}` })
      .send({ maxWidth: 100, maxHeight: 100 });
    expect(saved.status).toBe(200);
    try {
      const res = await t.upload(await makePng(400, 200), {
        filename: 'wide-upload.png',
        contentType: 'image/png',
      });
      expect(res.status).toBe(200);
      const file = await t.findFile(res.body[0].id);
      expect(file.mime).toBe('image/webp');
      expect(file.width).toBe(100);
      expect(file.height).toBe(50);
      const info = await imageInfo(t.readStored(file.url));
      expect(info.width).toBe(100);
      expect(info.height).toBe(50);
    } finally {
      await t.agent.delete('/webpify/settings').set({ Authorization: `Bearer ${t.adminToken}` });
    }
  });

  it('keeps ICC profile and drops EXIF/GPS on upload when metadata is keep-icc', async () => {
    const fixture = readIccExifFixture();
    const inputInfo = await imageInfo(fixture);
    expect(inputInfo.icc?.length).toBeGreaterThan(0);
    expect(inputInfo.exif?.length).toBeGreaterThan(0);

    const saved = await t.agent
      .put('/webpify/settings')
      .set({ Authorization: `Bearer ${t.adminToken}` })
      .send({ metadata: 'keep-icc' });
    expect(saved.status).toBe(200);
    try {
      const res = await t.upload(fixture, {
        filename: 'icc-upload.jpg',
        contentType: 'image/jpeg',
      });
      expect(res.status).toBe(200);
      const file = await t.findFile(res.body[0].id);
      expect(file.mime).toBe('image/webp');
      const info = await imageInfo(t.readStored(file.url));
      expect(info.format).toBe('webp');
      expect(info.icc).toBeInstanceOf(Buffer);
      expect(info.icc!.equals(inputInfo.icc!)).toBe(true);
      expect(info.exif).toBeUndefined();
    } finally {
      await t.agent.delete('/webpify/settings').set({ Authorization: `Bearer ${t.adminToken}` });
    }
  });

  it('encodes PNG uploads losslessly when lossless is on while leaving JPEG uploads lossy', async () => {
    const saved = await t.agent
      .put('/webpify/settings')
      .set({ Authorization: `Bearer ${t.adminToken}` })
      .send({ lossless: true, keepIfLarger: true });
    expect(saved.status).toBe(200);
    try {
      const pngRes = await t.upload(await makePng(128, 128), {
        filename: 'lossless-upload.png',
        contentType: 'image/png',
      });
      expect(pngRes.status).toBe(200);
      const pngFile = await t.findFile(pngRes.body[0].id);
      expect(pngFile.mime).toBe('image/webp');
      expect(t.readStored(pngFile.url).includes(Buffer.from('VP8L'))).toBe(true);

      const jpgRes = await t.upload(await makeJpeg(128, 128), {
        filename: 'lossy-jpeg.jpg',
        contentType: 'image/jpeg',
      });
      expect(jpgRes.status).toBe(200);
      const jpgFile = await t.findFile(jpgRes.body[0].id);
      expect(jpgFile.mime).toBe('image/webp');
      expect(t.readStored(jpgFile.url).includes(Buffer.from('VP8L'))).toBe(false);
    } finally {
      await t.agent.delete('/webpify/settings').set({ Authorization: `Bearer ${t.adminToken}` });
    }
  });
});
