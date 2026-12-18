import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { imageInfo, makeJpeg, makePng, readIccExifFixture } from './helpers/images';

describe('upload-time conversion (defaults)', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await bootApp();
  });
  afterAll(async () => {
    await app?.destroy();
  });

  it('converts a png upload to a webp file record with webp formats, keeping name and meta', async () => {
    const folder = await app.admin.createFolder('Photos');
    const res = await app.admin.upload({
      buffer: await makePng(1200, 800),
      filename: 'holiday.png',
      contentType: 'image/png',
      fileInfo: { name: 'holiday.png', alternativeText: 'a beach', caption: 'summer', folder: folder.body.data.id },
    });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);

    const file = (await app.files()).find((f) => f.name === 'holiday.webp')!;
    expect(file).toBeDefined();
    expect(file.ext).toBe('.webp');
    expect(file.mime).toBe('image/webp');
    expect(file.alternativeText).toBe('a beach');
    expect(file.caption).toBe('summer');
    expect(file.folderPath).toBe(`/${folder.body.data.id}`);
    expect((await imageInfo(app.readUpload(file.url))).format).toBe('webp');

    for (const key of ['thumbnail', 'small', 'medium', 'large']) {
      const f = file.formats![key]!;
      expect(f, key).toBeDefined();
      expect(f.mime).toBe('image/webp');
      expect(f.ext).toBe('.webp');
      expect((await imageInfo(app.readUpload(f.url))).format).toBe('webp');
    }
  });

  it('converts a jpg upload to webp', async () => {
    await app.admin.upload({ buffer: await makeJpeg(300, 200), filename: 'photo.jpg', contentType: 'image/jpeg' });
    const file = (await app.files()).find((f) => f.name === 'photo.webp')!;
    expect(file.mime).toBe('image/webp');
    expect((await imageInfo(app.readUpload(file.url))).format).toBe('webp');
  });

  it('ignores malformed fileInfo.webpify.quality and falls back to default quality', async () => {
    for (const badQuality of [0, 101, Number.NaN, 'bad']) {
      const res = await app.admin.upload({
        buffer: await makePng(200, 200),
        filename: `malformed-${String(badQuality)}.png`,
        contentType: 'image/png',
        fileInfo: { webpify: { convert: true, quality: badQuality } },
      });
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      expect(res.body[0].mime).toBe('image/webp');
      expect(res.body[0].webpify).toEqual({ status: 'converted' });
    }
  });

  it('resizes uploaded images to fit maxWidth / maxHeight settings', async () => {
    const saved = await app.admin.put('/webpify/settings', { maxWidth: 100, maxHeight: 100 });
    expect(saved.status).toBe(200);
    try {
      const res = await app.admin.upload({
        buffer: await makePng(400, 200),
        filename: 'wide-upload.png',
        contentType: 'image/png',
      });
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      const file = (await app.files()).find((f) => f.name === 'wide-upload.webp')!;
      expect(file).toBeDefined();
      expect(file.width).toBe(100);
      expect(file.height).toBe(50);
      const info = await imageInfo(app.readUpload(file.url));
      expect(info.width).toBe(100);
      expect(info.height).toBe(50);
    } finally {
      await app.admin.delete('/webpify/settings');
    }
  });

  it('keeps ICC profile and drops EXIF/GPS on upload when metadata is keep-icc', async () => {
    const fixture = readIccExifFixture();
    const inputInfo = await imageInfo(fixture);
    expect(inputInfo.icc?.length).toBeGreaterThan(0);
    expect(inputInfo.exif?.length).toBeGreaterThan(0);

    const saved = await app.admin.put('/webpify/settings', { metadata: 'keep-icc' });
    expect(saved.status).toBe(200);
    try {
      const res = await app.admin.upload({
        buffer: fixture,
        filename: 'icc-upload.jpg',
        contentType: 'image/jpeg',
      });
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      const file = (await app.files()).find((f) => f.name === 'icc-upload.webp')!;
      expect(file).toBeDefined();
      const info = await imageInfo(app.readUpload(file.url));
      expect(info.format).toBe('webp');
      expect(info.icc).toBeInstanceOf(Buffer);
      expect(info.icc!.equals(inputInfo.icc!)).toBe(true);
      expect(info.exif).toBeUndefined();
    } finally {
      await app.admin.delete('/webpify/settings');
    }
  });

  it('encodes PNG uploads losslessly when lossless is on while leaving JPEG uploads lossy', async () => {
    const saved = await app.admin.put('/webpify/settings', { lossless: true, keepIfLarger: true });
    expect(saved.status).toBe(200);
    try {
      const pngRes = await app.admin.upload({
        buffer: await makePng(128, 128),
        filename: 'lossless-upload.png',
        contentType: 'image/png',
      });
      expect(pngRes.status, JSON.stringify(pngRes.body)).toBeLessThan(300);
      const pngFile = (await app.files()).find((f) => f.name === 'lossless-upload.webp')!;
      expect(pngFile).toBeDefined();
      expect(app.readUpload(pngFile.url).includes(Buffer.from('VP8L'))).toBe(true);

      const jpgRes = await app.admin.upload({
        buffer: await makeJpeg(128, 128),
        filename: 'lossy-jpeg.jpg',
        contentType: 'image/jpeg',
      });
      expect(jpgRes.status, JSON.stringify(jpgRes.body)).toBeLessThan(300);
      const jpgFile = (await app.files()).find((f) => f.name === 'lossy-jpeg.webp')!;
      expect(jpgFile).toBeDefined();
      expect(app.readUpload(jpgFile.url).includes(Buffer.from('VP8L'))).toBe(false);
    } finally {
      await app.admin.delete('/webpify/settings');
    }
  });

  it('applies per-upload fileInfo.webpify overrides for maxWidth/maxHeight, lossless, and metadata', async () => {
    const resizedRes = await app.admin.upload({
      buffer: await makePng(400, 200),
      filename: 'per-upload-resize.png',
      contentType: 'image/png',
      fileInfo: { webpify: { convert: true, maxWidth: 120, maxHeight: 120 } },
    });
    expect(resizedRes.status, JSON.stringify(resizedRes.body)).toBeLessThan(300);
    const resized = (await app.files()).find((f) => f.name === 'per-upload-resize.webp')!;
    expect(resized.width).toBe(120);
    expect(resized.height).toBe(60);

    const saved = await app.admin.put('/webpify/settings', { keepIfLarger: true });
    expect(saved.status).toBe(200);
    try {
      const losslessRes = await app.admin.upload({
        buffer: await makePng(128, 128),
        filename: 'per-upload-lossless.png',
        contentType: 'image/png',
        fileInfo: { webpify: { convert: true, lossless: true } },
      });
      expect(losslessRes.status, JSON.stringify(losslessRes.body)).toBeLessThan(300);
      const losslessFile = (await app.files()).find((f) => f.name === 'per-upload-lossless.webp')!;
      expect(app.readUpload(losslessFile.url).includes(Buffer.from('VP8L'))).toBe(true);
    } finally {
      await app.admin.delete('/webpify/settings');
    }

    const fixture = readIccExifFixture();
    const inputInfo = await imageInfo(fixture);
    const iccRes = await app.admin.upload({
      buffer: fixture,
      filename: 'per-upload-icc.jpg',
      contentType: 'image/jpeg',
      fileInfo: { webpify: { convert: true, metadata: 'keep-icc' } },
    });
    expect(iccRes.status, JSON.stringify(iccRes.body)).toBeLessThan(300);
    const iccFile = (await app.files()).find((f) => f.name === 'per-upload-icc.webp')!;
    const iccInfo = await imageInfo(app.readUpload(iccFile.url));
    expect(iccInfo.icc).toBeInstanceOf(Buffer);
    expect(iccInfo.icc!.equals(inputInfo.icc!)).toBe(true);
    expect(iccInfo.exif).toBeUndefined();
  });

  it('falls back to resolved settings when per-upload fields are invalid, while honouring explicit null maxWidth', async () => {
    const saved = await app.admin.put('/webpify/settings', { maxWidth: 100, metadata: 'keep-icc' });
    expect(saved.status).toBe(200);
    try {
      const invalidRes = await app.admin.upload({
        buffer: await makePng(400, 200),
        filename: 'per-upload-invalid.png',
        contentType: 'image/png',
        fileInfo: {
          webpify: {
            convert: true,
            maxWidth: -50,
            maxHeight: 'tall',
            lossless: 'yes',
            metadata: 'keep-all',
          },
        },
      });
      expect(invalidRes.status, JSON.stringify(invalidRes.body)).toBeLessThan(300);
      const fallbackFile = (await app.files()).find((f) => f.name === 'per-upload-invalid.webp')!;
      expect(fallbackFile.width).toBe(100);
      expect(fallbackFile.height).toBe(50);

      const clearedRes = await app.admin.upload({
        buffer: await makePng(400, 200),
        filename: 'per-upload-null-max.png',
        contentType: 'image/png',
        fileInfo: { webpify: { convert: true, maxWidth: null, maxHeight: null } },
      });
      expect(clearedRes.status, JSON.stringify(clearedRes.body)).toBeLessThan(300);
      const clearedFile = (await app.files()).find((f) => f.name === 'per-upload-null-max.webp')!;
      expect(clearedFile.width).toBe(400);
      expect(clearedFile.height).toBe(200);
    } finally {
      await app.admin.delete('/webpify/settings');
    }
  });
});
