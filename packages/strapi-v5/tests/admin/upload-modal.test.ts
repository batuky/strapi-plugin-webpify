// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachUploadModal, type UploadModalHandle } from '../../admin/src/upload-modal/attach';

const DEFAULTS = {
  convertOnUpload: true,
  quality: 80,
  lossless: false,
  metadata: 'strip' as const,
  maxWidth: null as number | null,
  maxHeight: null as number | null,
  excludedFolders: [] as string[],
};
const DEFAULT_OPTIONS = {
  quality: 80,
  lossless: false,
  metadata: 'strip' as const,
  maxWidth: null,
  maxHeight: null,
};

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
    expect(infos(fd)).toEqual([{ name: 'a.png', folder: null, webpify: { convert: true, ...DEFAULT_OPTIONS } }]);
  });

  it('turning the strip toggle off keeps every file in its own format', async () => {
    const files = [png('a.png'), jpg('b.jpg')];
    await attach();
    await openLegacyModal(files);
    stripToggle().click();
    const fd = upload(files);
    expect(infos(fd).map((i) => i.webpify)).toEqual([
      { convert: false, ...DEFAULT_OPTIONS },
      { convert: false, ...DEFAULT_OPTIONS },
    ]);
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
    expect(infos(fd).map((i) => i.webpify)).toEqual([
      { convert: true, ...DEFAULT_OPTIONS },
      { convert: false, ...DEFAULT_OPTIONS },
    ]);
  });

  it('reflects the quality picked in the gear popover', async () => {
    const files = [png('a.png')];
    await attach();
    await openLegacyModal(files);
    document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!.click();
    const q = document.querySelector<HTMLInputElement>('[data-webpify="quality"]')!;
    q.value = '55';
    q.dispatchEvent(new Event('input', { bubbles: true }));
    expect(infos(upload(files))[0].webpify).toEqual({ convert: true, ...DEFAULT_OPTIONS, quality: 55 });
  });

  it('pre-fills the gear menu from upload-defaults with hints and sends updated Conversion options for every file', async () => {
    const files = [png('a.png'), jpg('b.jpg')];
    await attach({
      ...DEFAULTS,
      quality: 75,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1920,
      maxHeight: 1080,
    });
    await openLegacyModal(files);

    const pop = document.querySelector<HTMLElement>('[data-webpify="popover"]')!;
    document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!.click();
    expect(pop.hidden).toBe(false);

    const lossless = pop.querySelector<HTMLInputElement>('[data-webpify="lossless"]')!;
    const metadata = pop.querySelector<HTMLSelectElement>('[data-webpify="metadata"]')!;
    const maxWidth = pop.querySelector<HTMLInputElement>('[data-webpify="max-width"]')!;
    const maxHeight = pop.querySelector<HTMLInputElement>('[data-webpify="max-height"]')!;

    expect(lossless.checked).toBe(true);
    expect(metadata.value).toBe('keep-icc');
    expect(maxWidth.value).toBe('1920');
    expect(maxHeight.value).toBe('1080');
    expect(pop.textContent).toMatch(/PNG/i);
    expect(pop.textContent).toMatch(/permanent/i);

    // Edit options in the menu and verify both files carry the updated options.
    lossless.click();
    metadata.value = 'strip';
    metadata.dispatchEvent(new Event('change', { bubbles: true }));
    maxWidth.value = '1280';
    maxWidth.dispatchEvent(new Event('input', { bubbles: true }));
    maxHeight.value = '';
    maxHeight.dispatchEvent(new Event('input', { bubbles: true }));

    // Per-file badge still controls only convert.
    badges()[1]!.click();

    expect(infos(upload(files)).map((i) => i.webpify)).toEqual([
      { convert: true, quality: 75, lossless: false, metadata: 'strip', maxWidth: 1280, maxHeight: null },
      { convert: false, quality: 75, lossless: false, metadata: 'strip', maxWidth: 1280, maxHeight: null },
    ]);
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
    expect(infos(upload(files))[0].webpify).toEqual({ convert: false, ...DEFAULT_OPTIONS });
  });

  it('"remember my choice" persists and restores lossless, metadata, maxWidth and maxHeight', async () => {
    const files = [png('a.png')];
    await attach();
    await openLegacyModal(files);
    document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!.click();
    document.querySelector<HTMLInputElement>('[data-webpify="remember"]')!.click();
    document.querySelector<HTMLInputElement>('[data-webpify="lossless"]')!.click();
    const metadata = document.querySelector<HTMLSelectElement>('[data-webpify="metadata"]')!;
    metadata.value = 'keep-icc';
    metadata.dispatchEvent(new Event('change', { bubbles: true }));
    const maxWidth = document.querySelector<HTMLInputElement>('[data-webpify="max-width"]')!;
    maxWidth.value = '1600';
    maxWidth.dispatchEvent(new Event('input', { bubbles: true }));
    const maxHeight = document.querySelector<HTMLInputElement>('[data-webpify="max-height"]')!;
    maxHeight.value = '900';
    maxHeight.dispatchEvent(new Event('input', { bubbles: true }));

    document.body.innerHTML = ''; // modal closes
    await tick();
    await openLegacyModal(files);

    expect(document.querySelector<HTMLInputElement>('[data-webpify="lossless"]')!.checked).toBe(true);
    expect(document.querySelector<HTMLSelectElement>('[data-webpify="metadata"]')!.value).toBe('keep-icc');
    expect(document.querySelector<HTMLInputElement>('[data-webpify="max-width"]')!.value).toBe('1600');
    expect(document.querySelector<HTMLInputElement>('[data-webpify="max-height"]')!.value).toBe('900');
    expect(infos(upload(files))[0].webpify).toEqual({
      convert: true,
      quality: 80,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1600,
      maxHeight: 900,
    });
  });

  it('starts off in an excluded folder and can be switched on', async () => {
    window.history.replaceState({}, '', '/?folder=12');
    const files = [png('a.png')];
    await attach({ ...DEFAULTS, excludedFolders: ['12'] });
    await openLegacyModal(files);
    expect(stripToggle().getAttribute('aria-checked')).toBe('false');
    stripToggle().click();
    expect(infos(upload(files))[0].webpify).toEqual({ convert: true, ...DEFAULT_OPTIONS });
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
    expect(infos(upload(files))[0].webpify).toEqual({ convert: false, ...DEFAULT_OPTIONS });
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
    expect(infos(upload(files))[0].webpify).toEqual({ convert: false, ...DEFAULT_OPTIONS });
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
    expect(infos(fd)[0].webpify).toEqual({ convert: true, ...DEFAULT_OPTIONS });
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

  it('attaches strip, badges, Compare buttons, and intercepts uploads when each card article carries role="button"', async () => {
    const files = [png('a.png'), jpg('b.jpg')];
    await attach();
    document.body.innerHTML = `<div role="dialog" aria-modal="true"><div id="body"><input type="file" multiple /><div data-header-row><p>2 assets</p></div></div></div>`;
    const input = document.querySelector('input')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const urls = files.map((f) => URL.createObjectURL(f));
    const body = document.getElementById('body')!;
    body.insertAdjacentHTML(
      'beforeend',
      `<div data-grid style="display:grid">${files
        .map(
          (f, i) =>
            `<div data-grid-item><article role="button"><div><img src="${urls[i]}"></div><h2><span>${f.name}</span></h2></article></div>`,
        )
        .join('')}</div>`,
    );
    await tick();

    expect(strip()).not.toBeNull();
    expect(badges()).toHaveLength(2);
    expect(document.querySelectorAll('[data-webpify="compare"]')).toHaveLength(2);
    // Strip must be placed in the full-width column, not squeezed into a single grid cell.
    expect(strip().closest('[data-grid-item]')).toBeNull();
    expect(strip().closest('[data-grid]')).toBeNull();

    badges()[0]!.click();
    const fd = upload(files);
    expect(infos(fd).map((i) => i.webpify.convert)).toEqual([false, true]);
  });

  it('closes the gear popover on outside pointerdown, Escape, and Compare click, and cleans up scroll/resize listeners', async () => {
    const renderPreview = vi.fn(async () => ({
      status: 'converted' as const,
      image: 'data:image/webp;base64,AAAA',
      mime: 'image/webp' as const,
      originalBytes: 4000,
      outputBytes: 1000,
      width: 100,
      height: 100,
      mode: 'lossy' as const,
      quality: 80,
      skipReason: null,
    }));
    handle = attachUploadModal({ locale: 'en', loadDefaults: async () => DEFAULTS, renderPreview });
    await tick();

    await openLegacyModal([png('hero.png')]);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const modalBody = document.getElementById('body')!;
    const gear = document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!;
    const pop = document.querySelector<HTMLElement>('[data-webpify="popover"]')!;
    const compareBtn = document.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!;

    let rectTop = 100;
    const rectSpy = vi.spyOn(gear, 'getBoundingClientRect').mockImplementation(
      () => ({ top: rectTop, bottom: rectTop + 30, left: 500, right: 540, width: 40, height: 30, x: 500, y: rectTop, toJSON: () => ({}) }) as DOMRect,
    );

    // 1. Open -> repositions on modal scroll and window resize; pointerdown inside keeps open, outside closes.
    gear.click();
    expect(pop.hidden).toBe(false);
    expect(pop.style.display).toBe('flex');
    expect(pop.style.top).toBe('134px');

    rectTop = 160;
    modalBody.dispatchEvent(new Event('scroll'));
    expect(pop.style.top).toBe('194px');

    rectTop = 120;
    window.dispatchEvent(new Event('resize'));
    expect(pop.style.top).toBe('154px');

    pop.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(pop.hidden).toBe(false);

    dialog.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');
    expect(gear.getAttribute('aria-expanded')).toBe('false');

    // Listeners removed on close.
    rectSpy.mockClear();
    modalBody.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('resize'));
    expect(rectSpy).not.toHaveBeenCalled();

    // 2. Escape closes popover and stops propagation.
    gear.click();
    expect(pop.hidden).toBe(false);
    const parentKeydown = vi.fn();
    dialog.addEventListener('keydown', parentKeydown);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');
    expect(parentKeydown).not.toHaveBeenCalled();

    // 3. Compare click closes popover.
    gear.click();
    expect(pop.hidden).toBe(false);
    compareBtn.click();
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');

    // 4. Disposing while popover is open removes listeners cleanly.
    gear.click();
    expect(pop.hidden).toBe(false);
    rectSpy.mockClear();
    handle.dispose();
    handle = undefined;
    modalBody.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('resize'));
    expect(rectSpy).not.toHaveBeenCalled();
  });

  it('attaches on Strapi 5.67.0 Radix dialog ([role="dialog"][data-state="open"] without aria-modal) for 1 or more cards, places strip above grid, and keeps popover hidden until toggled', async () => {
    const openRadixModal = async (files: File[]) => {
      document.body.innerHTML = `
        <div role="dialog" data-state="closed"><div data-closed-placeholder></div></div>
        <div role="dialog" data-state="open">
          <form>
            <div><h2>Add new assets</h2></div>
            <div data-body>
              <input type="file" multiple />
              <div data-header-row><p>${files.length} assets ready to upload</p></div>
              <div data-keyboard-nav>
                <div data-grid style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px"></div>
              </div>
            </div>
            <div><button type="submit">Upload</button></div>
          </form>
        </div>`;
      const input = document.querySelector<HTMLInputElement>('[data-state="open"] input[type="file"]')!;
      Object.defineProperty(input, 'files', { value: files, configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const urls = files.map((f) => URL.createObjectURL(f));
      const grid = document.querySelector('[data-grid]')!;
      grid.innerHTML = files
        .map(
          (f, i) =>
            `<div data-grid-item><article role="button" tabindex="-1"><div><img src="${urls[i]}" alt=""></div><div><h2><span>${f.name}</span></h2></div></article></div>`,
        )
        .join('');
      await tick();
    };

    await attach();

    // 1-card case on 5.67.0 Radix dialog
    const single = [png('only.png', 4000)];
    await openRadixModal(single);
    expect(strip()).not.toBeNull();
    expect(strip().closest('[data-grid-item]')).toBeNull();
    expect(strip().closest('[data-grid]')).toBeNull();
    expect(strip().parentElement).toBe(document.querySelector('[data-body]'));
    expect(badges()).toHaveLength(1);
    expect(document.querySelectorAll('[data-webpify="compare"]')).toHaveLength(1);

    const pop = document.querySelector<HTMLElement>('[data-webpify="popover"]')!;
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');

    const gear = document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!;
    gear.click();
    expect(pop.hidden).toBe(false);
    expect(pop.style.display).toBe('flex');
    gear.click();
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');

    // Multi-card case on 5.67.0 Radix dialog
    const multi = [png('big.png', 4000), jpg('p3.jpg')];
    await openRadixModal(multi);
    expect(strip()).not.toBeNull();
    expect(strip().closest('[data-grid-item]')).toBeNull();
    expect(strip().closest('[data-grid]')).toBeNull();
    expect(strip().parentElement).toBe(document.querySelector('[data-body]'));
    expect(badges()).toHaveLength(2);
    expect(document.querySelectorAll('[data-webpify="compare"]')).toHaveLength(2);

    badges()[1]!.click();
    const fd = upload(multi);
    expect(infos(fd).map((i) => i.webpify.convert)).toEqual([true, false]);
  });

  it('mounts the ⚙ popover inside [role="dialog"] (within Radix FocusScope), keeps number input focus, and positions/clamps/flips relative to the dialog rect', async () => {
    document.body.style.pointerEvents = 'none';
    try {
      await attach();
      document.body.innerHTML = `
        <div role="dialog" data-state="open" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);overflow:hidden">
          <form>
            <div data-body style="overflow-y:auto">
              <input type="file" multiple />
              <div data-header-row><p>1 asset ready to upload</p></div>
              <div data-grid style="display:grid"></div>
            </div>
          </form>
        </div>`;
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const modalBody = dialog.querySelector<HTMLElement>('[data-body]')!;
      const files = [png('hero.png', 4000)];
      const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, 'files', { value: files, configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const url = URL.createObjectURL(files[0]!);
      dialog.querySelector('[data-grid]')!.innerHTML = `<div data-grid-item><article role="button"><div><img src="${url}"></div><h2>hero.png</h2></article></div>`;
      await tick();

      const pop = document.querySelector<HTMLElement>('[data-webpify="popover"]')!;
      const gear = document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!;
      expect(pop).not.toBeNull();
      // Must live inside [role="dialog"] (Radix FocusScope) and outside the scrollable body
      expect(dialog.contains(pop)).toBe(true);
      expect(pop.parentElement).toBe(dialog);
      expect(modalBody.contains(pop)).toBe(false);
      expect(pop.style.pointerEvents).toBe('auto');

      // Mock dialog rect (300, 200, 800x600) and gear rect
      vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(
        { left: 300, top: 200, right: 1100, bottom: 800, width: 800, height: 600, x: 300, y: 200, toJSON: () => ({}) } as DOMRect,
      );
      let gearRect = { left: 1030, top: 300, right: 1060, bottom: 324, width: 30, height: 24, x: 1030, y: 300, toJSON: () => ({}) } as DOMRect;
      vi.spyOn(gear, 'getBoundingClientRect').mockImplementation(() => gearRect);

      // Simulate Radix FocusScope trap: redirects focus back to gear if focus leaves dialog
      const focusScopeTrap = (e: FocusEvent) => {
        const target = e.target as Node | null;
        if (target && !dialog.contains(target)) gear.focus();
      };
      document.addEventListener('focusin', focusScopeTrap, true);
      try {
        gear.click();
        expect(pop.hidden).toBe(false);
        // Dialog-relative below gear: top = (324 - 200) + 4 = 128px; left = (1060 - 300) - 280 = 480px
        expect(pop.style.top).toBe('128px');
        expect(pop.style.left).toBe('480px');

        // Number inputs stay focused under Radix FocusScope and accept typed values
        const mw = pop.querySelector<HTMLInputElement>('[data-webpify="max-width"]')!;
        const mh = pop.querySelector<HTMLInputElement>('[data-webpify="max-height"]')!;
        mw.focus();
        expect(document.activeElement).toBe(mw);
        mw.value = '400';
        mw.dispatchEvent(new Event('input', { bubbles: true }));
        mh.focus();
        expect(document.activeElement).toBe(mh);
        mh.value = '300';
        mh.dispatchEvent(new Event('input', { bubbles: true }));

        const fd = upload(files);
        expect(infos(fd)[0].webpify).toMatchObject({ maxWidth: 400, maxHeight: 300 });

        // Near bottom & left of dialog -> flips above gear and clamps left to margin (8px)
        gearRect = { left: 320, top: 720, right: 350, bottom: 744, width: 30, height: 24, x: 320, y: 720, toJSON: () => ({}) } as DOMRect;
        window.dispatchEvent(new Event('resize'));
        // gearTop = 520, popH default = 348 -> top = 520 - 4 - 348 = 168px; left clamped to 8px
        expect(pop.style.top).toBe('168px');
        expect(pop.style.left).toBe('8px');
      } finally {
        document.removeEventListener('focusin', focusScopeTrap, true);
      }
    } finally {
      document.body.style.pointerEvents = '';
    }
  });

  it('never overlaps the gear button across all three placement cases (fits below, fits above, constrained on larger side with max-height)', async () => {
    await attach();
    document.body.innerHTML = `
      <div role="dialog" data-state="open" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);overflow:hidden">
        <form>
          <div data-body>
            <input type="file" multiple />
            <div data-header-row><p>1 asset ready to upload</p></div>
            <div data-grid style="display:grid"></div>
          </div>
        </form>
      </div>`;
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const files = [png('hero.png', 4000)];
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const url = URL.createObjectURL(files[0]!);
    dialog.querySelector('[data-grid]')!.innerHTML = `<div data-grid-item><article role="button"><div><img src="${url}"></div><h2>hero.png</h2></article></div>`;
    await tick();

    const pop = document.querySelector<HTMLElement>('[data-webpify="popover"]')!;
    const gear = document.querySelector<HTMLButtonElement>('[data-webpify="gear"]')!;
    const POP_H = 348;

    let dlgRect = { left: 300, top: 200, right: 1100, bottom: 800, width: 800, height: 600, x: 300, y: 200, toJSON: () => ({}) } as DOMRect;
    let gRect = { left: 1030, top: 300, right: 1060, bottom: 324, width: 30, height: 24, x: 1030, y: 300, toJSON: () => ({}) } as DOMRect;
    vi.spyOn(dialog, 'getBoundingClientRect').mockImplementation(() => dlgRect);
    vi.spyOn(gear, 'getBoundingClientRect').mockImplementation(() => gRect);

    const assertNoOverlap = () => {
      const popTop = parseFloat(pop.style.top);
      const popMaxH = parseFloat(pop.style.maxHeight);
      const renderedH = Math.min(POP_H, popMaxH);
      const popBottom = popTop + renderedH;
      const relGearTop = gRect.top - dlgRect.top;
      const relGearBottom = gRect.bottom - dlgRect.top;
      // Popover must stay inside [8, dialogHeight - 8] and strictly above OR strictly below gear
      expect(popTop).toBeGreaterThanOrEqual(8);
      expect(popBottom).toBeLessThanOrEqual(dlgRect.height - 8);
      const strictlyBelow = popTop >= relGearBottom;
      const strictlyAbove = popBottom <= relGearTop;
      expect(strictlyBelow || strictlyAbove).toBe(true);
    };

    // Case 1: fits below (600px dialog, gear at rel y 100..124 -> 464px below >= 348px)
    gear.click();
    expect(pop.hidden).toBe(false);
    expect(pop.style.top).toBe('128px');
    assertNoOverlap();

    // Case 2: fits above (600px dialog, gear at rel y 500..524 -> 64px below, 488px above >= 348px)
    gRect = { left: 1030, top: 700, right: 1060, bottom: 724, width: 30, height: 24, x: 1030, y: 700, toJSON: () => ({}) } as DOMRect;
    window.dispatchEvent(new Event('resize'));
    expect(pop.style.top).toBe('148px'); // 500 - 4 - 348
    assertNoOverlap();

    // Case 3a: neither fits, more room below (508px dialog matching real 5.67.0, gear at rel y 173..197 -> 299px below, 161px above)
    dlgRect = { left: 335, top: 300, right: 1165, bottom: 808, width: 830, height: 508, x: 335, y: 300, toJSON: () => ({}) } as DOMRect;
    gRect = { left: 699, top: 473, right: 713, bottom: 497, width: 14, height: 24, x: 699, y: 473, toJSON: () => ({}) } as DOMRect;
    window.dispatchEvent(new Event('resize'));
    expect(pop.style.top).toBe('201px'); // 197 + 4 (NOT shifted upward over gear!)
    expect(pop.style.maxHeight).toBe('299px'); // 508 - 197 - 8 - 4
    expect(pop.style.overflowY).toBe('auto');
    assertNoOverlap();

    // Case 3b: neither fits, more room above (508px dialog, gear at rel y 320..344 -> 152px below, 308px above)
    gRect = { left: 699, top: 620, right: 713, bottom: 644, width: 14, height: 24, x: 699, y: 620, toJSON: () => ({}) } as DOMRect;
    window.dispatchEvent(new Event('resize'));
    expect(pop.style.top).toBe('8px');
    expect(pop.style.maxHeight).toBe('308px'); // 320 - 8 - 4
    expect(pop.style.overflowY).toBe('auto');
    assertNoOverlap();

    // Clicking gear again closes the popover cleanly
    gear.click();
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');
  });

  it('mounts badge and Compare chips below the thumbnail outside the card header, isolates clicks, and never mounts duplicates', async () => {
    await attach();
    document.body.innerHTML = `
      <div role="dialog" data-state="open">
        <form>
          <div data-body>
            <input type="file" multiple />
            <div data-grid style="display:grid"></div>
          </div>
        </form>
      </div>`;
    const files = [png('hero.png', 4000)];
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const url = URL.createObjectURL(files[0]!);
    document.querySelector('[data-grid]')!.innerHTML =
      `<div data-grid-item><article role="button"><div data-card-header><img src="${url}"></div><div><h2>hero.png</h2></div></article></div>`;
    await tick();

    const card = document.querySelector<HTMLElement>('article[role="button"]')!;
    const header = card.querySelector<HTMLElement>('[data-card-header]')!;
    const actions = card.querySelector<HTMLElement>('[data-webpify="card-actions"]')!;
    const badge = card.querySelector<HTMLButtonElement>('[data-webpify="badge"]')!;
    const compare = card.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!;

    expect(actions).not.toBeNull();
    expect(actions.parentElement).toBe(card);
    expect(card.lastElementChild).toBe(actions);
    expect(header.contains(actions)).toBe(false);
    expect(header.contains(badge)).toBe(false);
    expect(header.contains(compare)).toBe(false);
    expect(actions.contains(badge)).toBe(true);
    expect(actions.contains(compare)).toBe(true);
    expect(badge.style.position).not.toBe('absolute');
    expect(compare.style.position).not.toBe('absolute');

    const cardClicked = vi.fn();
    card.addEventListener('click', cardClicked);
    actions.click();
    badge.click();
    compare.click();
    expect(cardClicked).not.toHaveBeenCalled();

    // Triggering a foreign DOM mutation re-scans without duplicating chips or the actions row.
    card.querySelector('h2')!.appendChild(document.createElement('span'));
    await tick();
    expect(card.querySelectorAll('[data-webpify="card-actions"]')).toHaveLength(1);
    expect(card.querySelectorAll('[data-webpify="badge"]')).toHaveLength(1);
    expect(card.querySelectorAll('[data-webpify="compare"]')).toHaveLength(1);
  });
});

vi.setConfig({ testTimeout: 10_000 });
