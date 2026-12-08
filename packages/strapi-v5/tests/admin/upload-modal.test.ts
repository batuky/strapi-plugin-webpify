// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachUploadModal, type UploadModalHandle } from '../../admin/src/upload-modal/attach';

const DEFAULTS = { convertOnUpload: true, quality: 80, excludedFolders: [] as string[] };

/** Records every XHR body that reaches the "network" (the wrapper sits in front of this). */
let sent: Array<{ url: string; body: any }> = [];
let handle: UploadModalHandle | undefined;
const realOpen = XMLHttpRequest.prototype.open;
const realSend = XMLHttpRequest.prototype.send;

const tick = () => new Promise((r) => setTimeout(r, 0));
const png = (name: string, size = 10) => new File([new Uint8Array(size)], name, { type: 'image/png' });
const jpg = (name: string) => new File([new Uint8Array(5)], name, { type: 'image/jpeg' });
const gif = (name: string) => new File([new Uint8Array(5)], name, { type: 'image/gif' });

let blobCounter = 0;
beforeEach(() => {
  sent = [];
  document.body.innerHTML = '';
  localStorage.clear();
  window.history.replaceState({}, '', '/');
  XMLHttpRequest.prototype.open = function (this: any, _m: string, url: string) {
    this.__url = url;
  } as any;
  XMLHttpRequest.prototype.send = function (this: any, body: any) {
    sent.push({ url: this.__url, body });
  } as any;
  (URL as any).createObjectURL = (f: File) => `blob:${f.name}-${blobCounter++}`;
});
afterEach(() => {
  handle?.dispose();
  handle = undefined;
  XMLHttpRequest.prototype.open = realOpen;
  XMLHttpRequest.prototype.send = realSend;
});

async function attach(defaults = DEFAULTS) {
  handle = attachUploadModal({ locale: 'en', loadDefaults: async () => defaults });
  await tick();
}

/** Legacy v5 upload modal, pending step (shape from Strapi's own components). */
async function openLegacyModal(files: File[]) {
  document.body.innerHTML = `<div role="dialog" aria-modal="true"><div id="body"><input type="file" multiple /></div></div>`;
  const input = document.querySelector('input')!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  const urls = files.map((f) => URL.createObjectURL(f));
  const body = document.getElementById('body')!;
  body.insertAdjacentHTML(
    'beforeend',
    `<article>${files
      .map(
        (f, i) =>
          `<div role="button"><div><img src="${urls[i]}"></div><h2><span>${f.name}</span></h2><span>${f.name.split('.').pop()}</span></div>`,
      )
      .join('')}</article>`,
  );
  await tick();
}

function upload(files: File[], url = '/upload') {
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f));
  files.forEach((f) => fd.append('fileInfo', JSON.stringify({ name: f.name, folder: null })));
  const xhr = new XMLHttpRequest();
  xhr.open('POST', url);
  xhr.send(fd);
  return fd;
}
const infos = (fd: FormData) => fd.getAll('fileInfo').map((v) => JSON.parse(String(v)));
const strip = () => document.querySelector<HTMLElement>('[data-webpify="strip"]')!;
const stripToggle = () => document.querySelector<HTMLButtonElement>('[data-webpify="toggle"]')!;
const badges = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-webpify="badge"]'));

describe('upload modal (v5 legacy)', () => {
  it('adds the default webpify choice to each upload request', async () => {
    const files = [png('a.png'), jpg('b.jpg')];
    await attach();
    await openLegacyModal(files);
    const fd = upload([files[0]!]);
    expect(infos(fd)).toEqual([{ name: 'a.png', folder: null, webpify: { convert: true, quality: 80 } }]);
  });

  it('turning the strip toggle off keeps every file in its own format', async () => {
    const files = [png('a.png'), jpg('b.jpg')];
    await attach();
    await openLegacyModal(files);
    stripToggle().click();
    const fd = upload(files);
    expect(infos(fd).map((i) => i.webpify)).toEqual([{ convert: false }, { convert: false }]);
  });

  it('a card badge flips one file to ORIGINAL and leaves the others on WebP', async () => {
    const files = [png('a.png'), jpg('b.jpg')];
    await attach();
    await openLegacyModal(files);
    expect(badges().map((b) => b.textContent)).toEqual(['WEBP', 'WEBP']);
    badges()[1]!.click();
    expect(badges().map((b) => b.textContent)).toEqual(['WEBP', 'ORIGINAL']);
    expect(strip().textContent).toContain('1/2');
    const fd = upload(files);
    expect(infos(fd).map((i) => i.webpify)).toEqual([{ convert: true, quality: 80 }, { convert: false }]);
  });

  it('reflects the quality picked in the gear popover', async () => {
    const files = [png('a.png')];
    await attach();
    await openLegacyModal(files);
    document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!.click();
    const q = document.querySelector<HTMLInputElement>('[data-webpify="quality"]')!;
    q.value = '55';
    q.dispatchEvent(new Event('input', { bubbles: true }));
    expect(infos(upload(files))[0].webpify).toEqual({ convert: true, quality: 55 });
  });

  it('"remember my choice" applies to the next modal opening', async () => {
    const files = [png('a.png')];
    await attach();
    await openLegacyModal(files);
    document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!.click();
    document.querySelector<HTMLInputElement>('[data-webpify="remember"]')!.click();
    stripToggle().click(); // off
    document.body.innerHTML = ''; // modal closes
    await tick();
    await openLegacyModal(files);
    expect(stripToggle().getAttribute('aria-checked')).toBe('false');
    expect(infos(upload(files))[0].webpify).toEqual({ convert: false });
  });

  it('starts off in an excluded folder and can be switched on', async () => {
    window.history.replaceState({}, '', '/?folder=12');
    const files = [png('a.png')];
    await attach({ ...DEFAULTS, excludedFolders: ['12'] });
    await openLegacyModal(files);
    expect(stripToggle().getAttribute('aria-checked')).toBe('false');
    stripToggle().click();
    expect(infos(upload(files))[0].webpify).toEqual({ convert: true, quality: 80 });
  });

  it('resolves excluded folder by name and ancestor path via loadFolder', async () => {
    window.history.replaceState({}, '', '/?folder=15');
    const files = [png('a.png')];
    handle = attachUploadModal({
      locale: 'en',
      loadDefaults: async () => ({ ...DEFAULTS, excludedFolders: ['Private'] }),
      loadFolder: async (id) => ({
        id: Number(id),
        name: 'Child',
        path: '/12/15',
        parent: { id: 12, name: 'Private', path: '/12' },
      }),
    });
    await tick();
    await openLegacyModal(files);
    await tick();
    expect(stripToggle().getAttribute('aria-checked')).toBe('false');
    expect(infos(upload(files))[0].webpify).toEqual({ convert: false });
  });

  it('resolves excluded subfolder by ancestor id in path via loadFolder', async () => {
    window.history.replaceState({}, '', '/?folder=15');
    const files = [png('a.png')];
    handle = attachUploadModal({
      locale: 'en',
      loadDefaults: async () => ({ ...DEFAULTS, excludedFolders: ['12'] }),
      loadFolder: async (id) => ({ id: Number(id), name: 'Child', path: '/12/15' }),
    });
    await tick();
    await openLegacyModal(files);
    await tick();
    expect(stripToggle().getAttribute('aria-checked')).toBe('false');
    expect(infos(upload(files))[0].webpify).toEqual({ convert: false });
  });

  it('shows the strip and badges in Turkish', async () => {
    handle = attachUploadModal({ locale: 'tr', loadDefaults: async () => DEFAULTS });
    await tick();
    await openLegacyModal([png('a.png')]);
    document.querySelector<HTMLButtonElement>('[data-webpify="badge"]')!.click();
    expect(badges()[0]!.textContent).toBe('ORİJİNAL');
    expect(strip().textContent).toMatch(/WebP/);
  });

  it('does not touch files it cannot convert (gif) or cannot match to a card', async () => {
    const files = [png('a.png'), gif('c.gif')];
    await attach();
    await openLegacyModal(files);
    expect(badges()).toHaveLength(1);
    const stranger = png('stranger.png');
    const fd = upload([files[1]!, stranger]);
    expect(infos(fd).every((i) => i.webpify === undefined)).toBe(true);
  });

  it('leaves the request untouched when there is no strip (new Media Library, no modal)', async () => {
    const files = [png('a.png')];
    await attach();
    const fd = upload(files, '/upload/files');
    expect(infos(fd)).toEqual([{ name: 'a.png', folder: null }]);
    const fd2 = upload(files); // plain /upload with no modal open
    expect(infos(fd2)).toEqual([{ name: 'a.png', folder: null }]);
    expect(sent).toHaveLength(2);
  });

  it('is idempotent when the same FormData is sent twice (token refresh retry)', async () => {
    const files = [png('a.png')];
    await attach();
    await openLegacyModal(files);
    const fd = new FormData();
    fd.append('files', files[0]!);
    fd.append('fileInfo', JSON.stringify({ name: 'a.png' }));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/upload');
    xhr.send(fd);
    xhr.send(fd);
    expect(fd.getAll('fileInfo')).toHaveLength(1);
    expect(infos(fd)[0].webpify).toEqual({ convert: true, quality: 80 });
  });

  it('never blocks the upload when its own logic fails', async () => {
    const files = [png('a.png')];
    await attach();
    await openLegacyModal(files);
    const fd = new FormData();
    fd.append('files', files[0]!);
    fd.append('fileInfo', '{not json');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/upload');
    expect(() => xhr.send(fd)).not.toThrow();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toBe(fd);
    expect(() => xhr.send('raw string body')).not.toThrow();
  });

  it('renders nothing and leaves requests untouched when the settings call fails', async () => {
    handle = attachUploadModal({
      locale: 'en',
      loadDefaults: async () => {
        throw new Error('403');
      },
    });
    await tick();
    const files = [png('a.png')];
    await openLegacyModal(files);
    expect(document.querySelector('[data-webpify]')).toBeNull();
    expect(infos(upload(files))).toEqual([{ name: 'a.png', folder: null }]);
  });

  it('renders nothing and leaves requests untouched while the settings call is pending', async () => {
    handle = attachUploadModal({ locale: 'en', loadDefaults: () => new Promise(() => {}) });
    const files = [png('a.png')];
    await openLegacyModal(files);
    expect(document.querySelector('[data-webpify]')).toBeNull();
    expect(infos(upload(files))).toEqual([{ name: 'a.png', folder: null }]);
  });

  it('shows an estimated saving from fixed ratios (PNG 50%, JPEG 25%) for files set to convert', async () => {
    const files = [png('a.png', 4096), new File([new Uint8Array(4096)], 'b.jpg', { type: 'image/jpeg' })];
    await attach();
    await openLegacyModal(files);
    expect(strip().textContent).toContain('est. -3 KB'); // 2048 + 1024 bytes
    badges()[0]!.click();
    expect(strip().textContent).toContain('est. -1 KB');
    stripToggle().click(); // mixed -> all on
    stripToggle().click(); // all off
    expect(strip().textContent).not.toContain('est.');
  });

  it('dispose restores XMLHttpRequest.send and removes injected nodes', async () => {
    const wrapped = XMLHttpRequest.prototype.send;
    await attach();
    expect(XMLHttpRequest.prototype.send).not.toBe(wrapped);
    await openLegacyModal([png('a.png')]);
    handle!.dispose();
    handle = undefined;
    expect(XMLHttpRequest.prototype.send).toBe(wrapped);
    expect(document.querySelector('[data-webpify]')).toBeNull();
  });
});

vi.setConfig({ testTimeout: 10_000 });
