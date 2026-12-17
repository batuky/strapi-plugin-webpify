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
  uninstall?.();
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
  win.history.replaceState(null, '', '/');
});

describe('remembered choice', () => {
  const openModal = async (routes?: Record<string, unknown>) => {
    install(routes);
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const dialog = renderPendingModal(win.document, [a]);
    await flush();
    return { a, dialog };
  };

  it('applies the last strip state and quality the next time the modal opens', async () => {
    const first = await openModal();
    first.dialog.querySelector<HTMLElement>('[data-webpify-toggle]')!.click();
    const range = first.dialog.querySelector<HTMLInputElement>('[data-webpify-quality]')!;
    range.value = '55';
    range.dispatchEvent(new win.Event('input', { bubbles: true }));

    const second = await openModal();
    uploadRequest(win, second.a.file);

    expect(sentFileInfo(sent[0]).webpify).toEqual({
      convert: false,
      quality: 55,
      lossless: false,
      metadata: 'strip',
      maxWidth: null,
      maxHeight: null,
    });
    expect(second.dialog.querySelector('[data-webpify-toggle]')!.getAttribute('aria-checked')).toBe('false');
  });

  it('persists and restores lossless, metadata, maxWidth and maxHeight when "remember my choice" is on', async () => {
    const first = await openModal();
    const lossless = first.dialog.querySelector<HTMLInputElement>('[data-webpify-lossless]')!;
    lossless.checked = true;
    lossless.dispatchEvent(new win.Event('change', { bubbles: true }));
    const metadata = first.dialog.querySelector<HTMLSelectElement>('[data-webpify-metadata]')!;
    metadata.value = 'keep-icc';
    metadata.dispatchEvent(new win.Event('change', { bubbles: true }));
    const maxWidth = first.dialog.querySelector<HTMLInputElement>('[data-webpify-max-width]')!;
    maxWidth.value = '1600';
    maxWidth.dispatchEvent(new win.Event('input', { bubbles: true }));
    const maxHeight = first.dialog.querySelector<HTMLInputElement>('[data-webpify-max-height]')!;
    maxHeight.value = '900';
    maxHeight.dispatchEvent(new win.Event('input', { bubbles: true }));

    const second = await openModal();
    expect(second.dialog.querySelector<HTMLInputElement>('[data-webpify-lossless]')!.checked).toBe(true);
    expect(second.dialog.querySelector<HTMLSelectElement>('[data-webpify-metadata]')!.value).toBe('keep-icc');
    expect(second.dialog.querySelector<HTMLInputElement>('[data-webpify-max-width]')!.value).toBe('1600');
    expect(second.dialog.querySelector<HTMLInputElement>('[data-webpify-max-height]')!.value).toBe('900');

    uploadRequest(win, second.a.file);
    expect(sentFileInfo(sent[0]).webpify).toEqual({
      convert: true,
      quality: 80,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1600,
      maxHeight: 900,
    });
  });

  it('falls back to the configured default once "remember my choice" is switched off', async () => {
    const first = await openModal();
    const remember = first.dialog.querySelector<HTMLInputElement>('[data-webpify-remember]')!;
    remember.checked = false;
    remember.dispatchEvent(new win.Event('change', { bubbles: true }));
    first.dialog.querySelector<HTMLElement>('[data-webpify-toggle]')!.click();

    const second = await openModal();
    uploadRequest(win, second.a.file);

    expect(sentFileInfo(sent[0]).webpify).toEqual({
      convert: true,
      quality: 80,
      lossless: false,
      metadata: 'strip',
      maxWidth: null,
      maxHeight: null,
    });
  });
});

describe('excluded folders and configured default', () => {
  const folderRoutes = (excludedFolders: Array<number | string>) => ({
    '/webpify/upload-defaults': uploadDefaultsResponse({ excludedFolders }),
    '/upload/folders/5': { data: { id: 5, name: 'Email templates', path: '/2/5' } },
  });

  it.each([
    ['its id', [5]],
    ['an ancestor id', [2]],
    ['its name', ['Email templates']],
  ])('starts off when the folder is excluded by %s, and can be switched on', async (_label, excluded) => {
    win.history.replaceState(null, '', '/plugins/upload?folder=5');
    install(folderRoutes(excluded as Array<number | string>));
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const dialog = renderPendingModal(win.document, [a]);
    await flush();

    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[0]).webpify.convert).toBe(false);

    dialog.querySelector<HTMLElement>('[data-webpify-toggle]')!.click();
    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[1]).webpify.convert).toBe(true);
  });

  it('starts on in a folder that is not excluded', async () => {
    win.history.replaceState(null, '', '/plugins/upload?folder=5');
    install(folderRoutes([99]));
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    renderPendingModal(win.document, [a]);
    await flush();

    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[0]).webpify.convert).toBe(true);
  });

  it('follows convertOnUpload=false from the settings', async () => {
    install({ '/webpify/upload-defaults': uploadDefaultsResponse({ convertOnUpload: false }) });
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    renderPendingModal(win.document, [a]);
    await flush();

    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[0]).webpify.convert).toBe(false);
  });
});

describe('graceful degradation', () => {
  it('leaves the request untouched when no modal is on screen', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    await flush();

    const form = uploadRequest(win, a.file);
    expect(sent[0]!.body).toBe(form);
    expect(sentFileInfo(sent[0]).webpify).toBeUndefined();
  });

  it("leaves the request untouched when Strapi's markup has no cards we recognise", async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    win.document.body.innerHTML = `<div role="dialog"><section><div class="card"><img src="${a.blobUrl}"></div></section></div>`;
    await flush();

    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[0]).webpify).toBeUndefined();
    expect(win.document.querySelector('[data-webpify-strip]')).toBeNull();
  });

  it('keeps the strip working when a badge is missing', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const dialog = renderPendingModal(win.document, [a]);
    await flush();
    dialog.querySelector('[data-webpify-badge]')!.remove();
    dialog.querySelector<HTMLElement>('[data-webpify-toggle]')!.click();

    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[0]).webpify.convert).toBe(false);
  });

  it('leaves the choice to the server while the settings are still loading', async () => {
    let release!: (v: unknown) => void;
    const api = { get: () => new Promise((r) => (release = r)) };
    uninstall = installUploadModal({ win, api, getLocale: () => 'en' });
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    renderPendingModal(win.document, [a]);
    await flush();

    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[0]).webpify).toBeUndefined();
    release(uploadDefaultsResponse());
  });

  it('leaves fileInfo untouched and hides the strip and badges when the settings call fails (e.g. no permission)', async () => {
    install({ '/webpify/upload-defaults': new Error('403') });
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    renderPendingModal(win.document, [a]);
    await flush();

    uploadRequest(win, a.file);
    expect(sentFileInfo(sent[0]).webpify).toBeUndefined();
    expect(win.document.querySelector('[data-webpify-strip]')).toBeNull();
    expect(win.document.querySelector('[data-webpify-badge]')).toBeNull();
  });

  it('never throws or blocks the upload on a malformed fileInfo', async () => {
    install();
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    renderPendingModal(win.document, [a]);
    await flush();

    const form = new win.FormData();
    form.append('files', a.file);
    form.append('fileInfo', '{not json');
    const xhr = new win.XMLHttpRequest();
    xhr.open('POST', 'http://localhost:1337/upload');
    expect(() => xhr.send(form as any)).not.toThrow();
    expect(sent).toHaveLength(1);
    expect(form.get('fileInfo')).toBe('{not json');
  });

  it('restores the original XHR and URL functions on uninstall', () => {
    const before = [win.XMLHttpRequest.prototype.send, win.XMLHttpRequest.prototype.open, win.URL.createObjectURL];
    install();
    expect(win.XMLHttpRequest.prototype.send).not.toBe(before[0]);
    uninstall();
    expect([win.XMLHttpRequest.prototype.send, win.XMLHttpRequest.prototype.open, win.URL.createObjectURL]).toEqual(before);
  });
});

describe('localisation', () => {
  it('renders the strip and badges in Turkish', async () => {
    install(undefined, { getLocale: () => 'tr' });
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const dialog = renderPendingModal(win.document, [a]);
    await flush();

    expect(dialog.querySelector('[data-webpify-toggle]')!.textContent).toContain("WebP'ye çevir");
    dialog.querySelector<HTMLElement>('[data-webpify-badge]')!.click();
    expect(dialog.querySelector('[data-webpify-badge]')!.textContent).toBe('ORİJİNAL');
  });
});
