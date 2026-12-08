// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installUploadModal } from '../../admin/src/upload-modal';
import {
  fakeApi,
  flush,
  makeFile,
  pickFile,
  recordXhr,
  renderPendingModal,
  sentFileInfo,
  stubObjectUrls,
  uploadDefaultsResponse,
  uploadRequest,
} from './helpers';

const win = window as Window & typeof globalThis;

let uninstall: () => void;
let sent: ReturnType<typeof recordXhr>;

const install = (routes: Record<string, unknown> = { '/webpify/upload-defaults': uploadDefaultsResponse() }, extra: object = {}) => {
  uninstall = installUploadModal({ win, api: fakeApi(routes), getLocale: () => 'en', ...extra });
};

beforeEach(() => {
  win.localStorage.clear();
  stubObjectUrls(win);
  sent = recordXhr(win);
});
afterEach(() => {
  uninstall?.();
  win.document.body.innerHTML = '';
});

describe('upload modal strip: request carries the choice', () => {
  it('adds fileInfo.webpify { convert: true, quality } for an image when the strip is on by default', async () => {
    install();
    const png = pickFile(win, makeFile('hero.png', 4000, 'image/png'));
    renderPendingModal(win.document, [png]);
    await flush();

    uploadRequest(win, png.file);

    expect(sentFileInfo(sent[0])).toMatchObject({ name: 'hero.png', webpify: { convert: true, quality: 80 } });
  });

  it('shows the strip at the top of the modal body with an n/total counter', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const b = pickFile(win, makeFile('b.jpg', 4000, 'image/jpeg'));
    const dialog = renderPendingModal(win.document, [a, b]);
    await flush();

    const strip = dialog.querySelector('[data-webpify-strip]')!;
    expect(strip).not.toBeNull();
    expect(strip.nextElementSibling?.tagName).toBe('DIV'); // first child of the column, before the header row
    expect(strip.parentElement?.firstElementChild).toBe(strip);
    expect(strip.querySelector('[data-webpify-count]')!.textContent).toContain('2/2');
  });

  it('keeps every file in its own format when the strip toggle is switched off', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const b = pickFile(win, makeFile('b.jpg', 4000, 'image/jpeg'));
    const dialog = renderPendingModal(win.document, [a, b]);
    await flush();

    dialog.querySelector<HTMLElement>('[data-webpify-toggle]')!.click();
    uploadRequest(win, a.file);
    uploadRequest(win, b.file);

    expect(sentFileInfo(sent[0]).webpify.convert).toBe(false);
    expect(sentFileInfo(sent[1]).webpify.convert).toBe(false);
    expect(dialog.querySelector('[data-webpify-count]')!.textContent).toContain('0/2');
  });

  it('a badge flipped to ORIGINAL keeps that file as is while the others become WebP', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const b = pickFile(win, makeFile('b.jpg', 4000, 'image/jpeg'));
    const dialog = renderPendingModal(win.document, [a, b]);
    await flush();

    const badges = dialog.querySelectorAll<HTMLElement>('[data-webpify-badge]');
    expect(Array.from(badges).map((x) => x.textContent)).toEqual(['WEBP', 'WEBP']);
    badges[0]!.click();
    expect(badges[0]!.textContent).toBe('ORIGINAL');
    expect(dialog.querySelector('[data-webpify-count]')!.textContent).toContain('1/2');

    uploadRequest(win, a.file);
    uploadRequest(win, b.file);
    expect(sentFileInfo(sent[0]).webpify.convert).toBe(false);
    expect(sentFileInfo(sent[1]).webpify.convert).toBe(true);
  });

  it('does not rename the card nor badge files Strapi shows but we cannot match', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const dialog = renderPendingModal(win.document, [a, { file: makeFile('ghost.png', 1, 'image/png'), blobUrl: 'blob:unknown' }]);
    await flush();

    const cards = dialog.querySelectorAll<HTMLElement>('article [role="button"]');
    expect(cards[0]!.querySelector('[data-webpify-badge]')).not.toBeNull();
    expect(cards[1]!.querySelector('[data-webpify-badge]')).toBeNull();
    expect(cards[0]!.querySelector('h2')!.textContent).toBe('a.png');
  });

  it('sends the quality picked in the gear popover', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const dialog = renderPendingModal(win.document, [a]);
    await flush();

    dialog.querySelector<HTMLElement>('[data-webpify-gear]')!.click();
    const range = dialog.querySelector<HTMLInputElement>('[data-webpify-quality]')!;
    range.value = '60';
    range.dispatchEvent(new win.Event('input', { bubbles: true }));
    uploadRequest(win, a.file);

    expect(sentFileInfo(sent[0]).webpify).toEqual({ convert: true, quality: 60 });
  });

  it('leaves non-convertible files and metadata-only / replace requests alone', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const gif = pickFile(win, makeFile('anim.gif', 4000, 'image/gif'));
    renderPendingModal(win.document, [a, gif]);
    await flush();

    uploadRequest(win, gif.file);
    expect(sentFileInfo(sent[0]).webpify).toBeUndefined();

    const meta = new win.FormData();
    meta.append('fileInfo', JSON.stringify({ name: 'a.png' }));
    const xhr = new win.XMLHttpRequest();
    xhr.open('POST', 'http://localhost:1337/upload?id=7');
    xhr.send(meta as any);
    expect(sentFileInfo(sent[1]).webpify).toBeUndefined();
  });

  it('is idempotent when Strapi resends the same FormData (401 retry)', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    renderPendingModal(win.document, [a]);
    await flush();

    const form = uploadRequest(win, a.file);
    const again = new win.XMLHttpRequest();
    again.open('POST', 'http://localhost:1337/upload');
    again.send(form as any);

    expect(sent[1]!.body).toBe(form);
    expect(form.getAll('fileInfo')).toHaveLength(1);
    expect(sentFileInfo(sent[1]).webpify.convert).toBe(true);
  });
});
