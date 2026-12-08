import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makePng } from './helpers/images';

describe('config: convertOnUpload false', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await bootApp({ webpify: { convertOnUpload: false } });
  });
  afterAll(async () => {
    await app?.destroy();
  });

  it('does not convert by default but still converts when asked per file', async () => {
    const png = await makePng(200, 200);
    await app.admin.upload({ buffer: png, filename: 'plain.png', contentType: 'image/png' });
    await app.admin.upload({
      buffer: png,
      filename: 'asked.png',
      contentType: 'image/png',
      fileInfo: { name: 'asked.png', webpify: { convert: true } },
    });
    const files = await app.files();
    expect(files.find((f) => f.name === 'plain.png')!.mime).toBe('image/png');
    expect(files.find((f) => f.name === 'asked.webp')!.mime).toBe('image/webp');
  });
});
