import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, type TestApp } from './helpers/app';
import { makePng } from './helpers/images';

describe('config: size threshold', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await bootApp({ webpify: { maxSyncMB: 0.001 } });
  });
  afterAll(async () => {
    await app?.destroy();
  });

  it('keeps files over the threshold in their own format', async () => {
    await app.admin.upload({ buffer: await makePng(300, 300), filename: 'big.png', contentType: 'image/png' });
    expect((await app.files()).find((f) => f.name === 'big.png')!.mime).toBe('image/png');
    expect(app.logs.some((l) => l.includes('big.png') && l.includes('threshold'))).toBe(true);
  });
});
