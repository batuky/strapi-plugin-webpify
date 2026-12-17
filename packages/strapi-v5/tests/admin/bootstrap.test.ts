// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getMock = vi.fn();
vi.mock('@strapi/strapi/admin', () => ({
  getFetchClient: () => ({ get: getMock }),
}));

import admin from '../../admin/src/index';

const tick = () => new Promise((r) => setTimeout(r, 0));
const png = (name: string) => new File([new Uint8Array(10)], name, { type: 'image/png' });

function createStrapiApp(initialComponents: Record<string, unknown> = {}) {
  return {
    addMenuLink: vi.fn(),
    addSettingsLink: vi.fn(),
    registerPlugin: vi.fn(),
    library: { components: { ...initialComponents } },
  };
}

function createBootstrapArg() {
  return {
    addSettingsLink: vi.fn(),
    addSettingsLinks: vi.fn(),
    getPlugin: vi.fn(),
    registerHook: vi.fn(),
  };
}

describe('v5 admin bootstrap (Media Library detection)', () => {
  const realOpen = XMLHttpRequest.prototype.open;
  const realSend = XMLHttpRequest.prototype.send;
  const realCreateObjectURL = URL.createObjectURL;
  let sent: Array<{ url: string; body: unknown }> = [];
  let observeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sent = [];
    document.body.innerHTML = '';
    localStorage.clear();
    getMock.mockReset();
    getMock.mockResolvedValue({
      data: {
        data: {
          convertOnUpload: true,
          quality: 80,
          lossless: false,
          metadata: 'strip',
          maxWidth: null,
          maxHeight: null,
          excludedFolders: [],
        },
      },
    });
    XMLHttpRequest.prototype.open = function (this: any, _m: string, url: string) {
      this.__url = url;
    } as any;
    XMLHttpRequest.prototype.send = function (this: any, body: any) {
      sent.push({ url: this.__url, body });
    } as any;
    (URL as any).createObjectURL = (f: File) => `blob:${f.name}`;
    observeSpy = vi.spyOn(MutationObserver.prototype, 'observe');
  });

  afterEach(() => {
    // Re-bootstrap with new Media Library registered so any attached handle from a legacy test is disposed.
    const cleanupApp = createStrapiApp({ 'future-global::upload-progress': () => null });
    admin.register(cleanupApp as any);
    (admin.bootstrap as any)(createBootstrapArg());
    observeSpy.mockRestore();
    XMLHttpRequest.prototype.open = realOpen;
    XMLHttpRequest.prototype.send = realSend;
    URL.createObjectURL = realCreateObjectURL;
  });

  it('does not attach the upload-modal observer or capture files when the new Media Library is registered', async () => {
    const app = createStrapiApp();
    admin.register(app as any);
    // Simulate @strapi/upload registering the new Media Library components (even after webpify.register).
    app.library.components['future-global::upload-progress'] = () => null;
    app.library.components['media-library-file-drop-zone'] = () => null;
    app.library.components['media-library'] = () => null;

    const sendBefore = XMLHttpRequest.prototype.send;
    const createBefore = URL.createObjectURL;

    (admin.bootstrap as any)(createBootstrapArg());
    await tick();

    expect(observeSpy).not.toHaveBeenCalled();
    expect(XMLHttpRequest.prototype.send).toBe(sendBefore);
    expect(URL.createObjectURL).toBe(createBefore);
    expect(getMock).not.toHaveBeenCalled();

    // Picking a file and opening a modal-like dialog captures nothing and leaves requests untouched.
    const file = png('photo.png');
    document.body.innerHTML = `<div role="dialog" aria-modal="true"><div id="body"><input type="file" /><article><div role="button"><h2>photo.png</h2></div></article></div></div>`;
    const input = document.querySelector('input')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await tick();

    expect(document.querySelector('[data-webpify]')).toBeNull();

    const fd = new FormData();
    fd.append('files', file);
    fd.append('fileInfo', JSON.stringify({ name: file.name, folder: null }));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/upload/files');
    xhr.send(fd);

    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(fd.get('fileInfo')))).toEqual({ name: 'photo.png', folder: null });
  });

  it('skips attaching when only media-library-file-drop-zone is registered', async () => {
    const app = createStrapiApp({ 'media-library-file-drop-zone': () => null, 'media-library': () => null });
    admin.register(app as any);
    (admin.bootstrap as any)(createBootstrapArg());
    await tick();

    expect(observeSpy).not.toHaveBeenCalled();
    expect(getMock).not.toHaveBeenCalled();
  });

  it('attaches the upload-modal observer and enriches uploads when the legacy Media Library is active', async () => {
    const app = createStrapiApp({ 'media-library': () => null });
    admin.register(app as any);

    const sendBefore = XMLHttpRequest.prototype.send;
    (admin.bootstrap as any)(createBootstrapArg());
    await tick();

    expect(observeSpy).toHaveBeenCalledTimes(1);
    expect(XMLHttpRequest.prototype.send).not.toBe(sendBefore);
    expect(getMock).toHaveBeenCalledWith('/webpify/upload-defaults');

    const file = png('legacy.png');
    document.body.innerHTML = `<div role="dialog" aria-modal="true"><div id="body"><input type="file" /></div></div>`;
    const input = document.querySelector('input')!;
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const blobUrl = URL.createObjectURL(file);
    document
      .getElementById('body')!
      .insertAdjacentHTML(
        'beforeend',
        `<article><div role="button"><div><img src="${blobUrl}"></div><h2><span>${file.name}</span></h2></div></article>`,
      );
    await tick();

    expect(document.querySelector('[data-webpify="strip"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-webpify="badge"]')).toHaveLength(1);

    const fd = new FormData();
    fd.append('files', file);
    fd.append('fileInfo', JSON.stringify({ name: file.name, folder: null }));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/upload');
    xhr.send(fd);

    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(fd.get('fileInfo')))).toEqual({
      name: 'legacy.png',
      folder: null,
      webpify: {
        convert: true,
        quality: 80,
        lossless: false,
        metadata: 'strip',
        maxWidth: null,
        maxHeight: null,
      },
    });
  });
});
