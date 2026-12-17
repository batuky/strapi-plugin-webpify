// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachUploadModal, type UploadModalHandle } from '../../admin/src/upload-modal/attach';
import type { ComparisonOptions, ComparisonPreviewResult } from '../../admin/src/components/comparison-dialog';

const DEFAULTS = {
  convertOnUpload: true,
  quality: 80,
  lossless: false,
  metadata: 'strip' as const,
  maxWidth: null as number | null,
  maxHeight: null as number | null,
  excludedFolders: [] as string[],
};

const CONVERTED_PREVIEW: ComparisonPreviewResult = {
  status: 'converted',
  image: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
  mime: 'image/webp',
  originalBytes: 100_000,
  outputBytes: 40_000,
  width: 800,
  height: 600,
  mode: 'lossy',
  quality: 80,
  skipReason: null,
};

let sent: Array<{ url: string; body: any }> = [];
let handle: UploadModalHandle | undefined;
const realOpen = XMLHttpRequest.prototype.open;
const realSend = XMLHttpRequest.prototype.send;

const tick = () => new Promise((r) => setTimeout(r, 0));
const png = (name: string, size = 100_000) => new File([new Uint8Array(size)], name, { type: 'image/png' });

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
  vi.useRealTimers();
  handle?.dispose();
  handle = undefined;
  XMLHttpRequest.prototype.open = realOpen;
  XMLHttpRequest.prototype.send = realSend;
});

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

function upload(files: File[]) {
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f));
  files.forEach((f) => fd.append('fileInfo', JSON.stringify({ name: f.name, folder: null })));
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/upload');
  xhr.send(fd);
  return fd;
}

const infos = (fd: FormData) => fd.getAll('fileInfo').map((v) => JSON.parse(String(v)));

describe('upload modal Comparison dialog (v5 legacy)', () => {
  it('shows Compare button enabled on WEBP cards and disabled on ORIGINAL cards', async () => {
    const renderPreview = vi.fn(async () => CONVERTED_PREVIEW);
    handle = attachUploadModal({ locale: 'en', loadDefaults: async () => DEFAULTS, renderPreview });
    await tick();

    const files = [png('a.png'), png('b.png')];
    await openLegacyModal(files);

    const compareBtns = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-webpify="compare"]'));
    const badges = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-webpify="badge"]'));

    expect(compareBtns()).toHaveLength(2);
    expect(compareBtns().map((b) => b.disabled)).toEqual([false, false]);

    // Flip second card to ORIGINAL -> Compare becomes disabled for it.
    badges()[1]!.click();
    expect(compareBtns().map((b) => b.disabled)).toEqual([false, true]);

    // Flip back to WEBP -> re-enabled.
    badges()[1]!.click();
    expect(compareBtns().map((b) => b.disabled)).toEqual([false, false]);
  });

  it('opens in slider mode, calls preview with file and current choice, and renders stats', async () => {
    const renderPreview = vi.fn(async (_file: File, _opts: ComparisonOptions) => CONVERTED_PREVIEW);
    handle = attachUploadModal({
      locale: 'en',
      loadDefaults: async () => ({ ...DEFAULTS, quality: 72, lossless: true, metadata: 'keep-icc', maxWidth: 1200 }),
      renderPreview,
    });
    await tick();

    const file = png('hero.png', 100_000);
    await openLegacyModal([file]);

    document.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!.click();
    await tick();

    expect(renderPreview).toHaveBeenCalledTimes(1);
    expect(renderPreview).toHaveBeenCalledWith(file, {
      quality: 72,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1200,
      maxHeight: null,
    });

    const dialog = document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('role')).toBe('dialog');

    // Default tab is slider.
    const sliderTab = dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="slider"]')!;
    const sideTab = dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="side-by-side"]')!;
    expect(sliderTab.getAttribute('aria-selected')).toBe('true');
    expect(sideTab.getAttribute('aria-selected')).toBe('false');
    expect(dialog.querySelector<HTMLElement>('[data-webpify-comparison-view="slider"]')!.hidden).toBe(false);
    expect(dialog.querySelector<HTMLElement>('[data-webpify-comparison-view="side-by-side"]')!.hidden).toBe(true);

    // Stats panel renders savings, sizes, resolution and mode.
    const stats = dialog.querySelector<HTMLElement>('[data-webpify-comparison-stats]')!;
    expect(stats.textContent).toContain('-60%');
    expect(stats.textContent).toContain('800 × 600');
    expect(stats.textContent).toMatch(/Lossy.*80/i);
  });

  it('switches between slider and side-by-side tabs and applies zoom to both images', async () => {
    const renderPreview = vi.fn(async () => CONVERTED_PREVIEW);
    handle = attachUploadModal({ locale: 'en', loadDefaults: async () => DEFAULTS, renderPreview });
    await tick();

    await openLegacyModal([png('hero.png')]);
    document.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!.click();
    await tick();

    const dialog = document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    const sliderTab = dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="slider"]')!;
    const sideTab = dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="side-by-side"]')!;
    const sliderView = dialog.querySelector<HTMLElement>('[data-webpify-comparison-view="slider"]')!;
    const sideView = dialog.querySelector<HTMLElement>('[data-webpify-comparison-view="side-by-side"]')!;

    expect(sliderView.hidden).toBe(false);
    expect(sliderView.style.display).toBe('flex');
    expect(sideView.hidden).toBe(true);
    expect(sideView.style.display).toBe('none');

    // Switch to side-by-side.
    sideTab.click();
    expect(sideTab.getAttribute('aria-selected')).toBe('true');
    expect(sliderTab.getAttribute('aria-selected')).toBe('false');
    expect(sideView.hidden).toBe(false);
    expect(sideView.style.display).toBe('grid');
    expect(sliderView.hidden).toBe(true);
    expect(sliderView.style.display).toBe('none');

    // Switch back to slider.
    sliderTab.click();
    expect(sliderTab.getAttribute('aria-selected')).toBe('true');
    expect(sideTab.getAttribute('aria-selected')).toBe('false');
    expect(sliderView.hidden).toBe(false);
    expect(sliderView.style.display).toBe('flex');
    expect(sideView.hidden).toBe(true);
    expect(sideView.style.display).toBe('none');

    // Zoom: fit (default) -> 100% -> 200% applies to both original and WebP images.
    const imgs = () => Array.from(dialog.querySelectorAll<HTMLImageElement>('[data-webpify-comparison-img]'));
    expect(imgs().length).toBeGreaterThanOrEqual(2);
    expect(imgs().every((img) => img.getAttribute('data-zoom') === 'fit')).toBe(true);

    dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-zoom="100"]')!.click();
    expect(imgs().every((img) => img.getAttribute('data-zoom') === '100')).toBe(true);
    expect(imgs().every((img) => img.style.transform === 'scale(1)')).toBe(true);

    dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-zoom="200"]')!.click();
    expect(imgs().every((img) => img.getAttribute('data-zoom') === '200')).toBe(true);
    expect(imgs().every((img) => img.style.transform === 'scale(2)')).toBe(true);
  });

  it('renders the larger notice and threshold notice from the endpoint response', async () => {
    let nextResponse: ComparisonPreviewResult = {
      status: 'skipped',
      image: null,
      mime: null,
      originalBytes: 12_000,
      outputBytes: null,
      width: null,
      height: null,
      mode: 'lossy',
      quality: 80,
      skipReason: 'larger',
    };
    const renderPreview = vi.fn(async () => nextResponse);
    handle = attachUploadModal({ locale: 'en', loadDefaults: async () => DEFAULTS, renderPreview });
    await tick();

    await openLegacyModal([png('tiny.png', 12_000)]);
    document.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!.click();
    await tick();

    let notice = document.querySelector<HTMLElement>('[data-webpify-comparison-notice]')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toMatch(/larger|unconverted/i);

    // Close and re-open with threshold response.
    document.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();
    nextResponse = {
      ...nextResponse,
      skipReason: 'threshold',
    };
    document.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!.click();
    await tick();

    notice = document.querySelector<HTMLElement>('[data-webpify-comparison-notice]')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toMatch(/limit|large/i);
  });

  it('editing options updates the upload-wide choice, gear menu, and triggers one debounced re-render', async () => {
    vi.useFakeTimers();
    const renderPreview = vi.fn(async (_file: File, opts: ComparisonOptions) => ({
      ...CONVERTED_PREVIEW,
      mode: opts.lossless ? ('lossless' as const) : ('lossy' as const),
      quality: opts.lossless ? null : opts.quality,
    }));
    handle = attachUploadModal({ locale: 'en', loadDefaults: async () => DEFAULTS, renderPreview });
    await vi.runAllTimersAsync();

    const files = [png('a.png'), png('b.png')];
    document.body.innerHTML = `<div role="dialog" aria-modal="true"><div id="body"><input type="file" multiple /></div></div>`;
    const input = document.querySelector('input')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const urls = files.map((f) => URL.createObjectURL(f));
    document.getElementById('body')!.insertAdjacentHTML(
      'beforeend',
      `<article>${files
        .map((f, i) => `<div role="button"><div><img src="${urls[i]}"></div><h2><span>${f.name}</span></h2></div>`)
        .join('')}</article>`,
    );
    await vi.runAllTimersAsync();

    document.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!.click();
    await Promise.resolve();
    expect(renderPreview).toHaveBeenCalledTimes(1);

    const dialog = document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    const q = dialog.querySelector<HTMLInputElement>('[data-webpify-comparison-quality]')!;
    const lossless = dialog.querySelector<HTMLInputElement>('[data-webpify-comparison-lossless]')!;
    const metadata = dialog.querySelector<HTMLSelectElement>('[data-webpify-comparison-metadata]')!;
    const maxW = dialog.querySelector<HTMLInputElement>('[data-webpify-comparison-max-width]')!;

    // Make several rapid edits within the debounce window.
    q.value = '65';
    q.dispatchEvent(new Event('input', { bubbles: true }));
    lossless.click();
    metadata.value = 'keep-icc';
    metadata.dispatchEvent(new Event('change', { bubbles: true }));
    maxW.value = '1024';
    maxW.dispatchEvent(new Event('input', { bubbles: true }));

    // Gear menu immediately reflects the updated upload-wide choice.
    expect(document.querySelector<HTMLInputElement>('[data-webpify="quality"]')!.value).toBe('65');
    expect(document.querySelector<HTMLInputElement>('[data-webpify="lossless"]')!.checked).toBe(true);
    expect(document.querySelector<HTMLSelectElement>('[data-webpify="metadata"]')!.value).toBe('keep-icc');
    expect(document.querySelector<HTMLInputElement>('[data-webpify="max-width"]')!.value).toBe('1024');

    // No extra preview call before debounce expires.
    expect(renderPreview).toHaveBeenCalledTimes(1);

    // Advance past debounce -> exactly ONE re-render with the latest options.
    await vi.advanceTimersByTimeAsync(300);
    expect(renderPreview).toHaveBeenCalledTimes(2);
    expect(renderPreview).toHaveBeenLastCalledWith(files[0], {
      quality: 65,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1024,
      maxHeight: null,
    });

    // Closing the dialog leaves upload state intact and upload requests carry the updated options.
    dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();
    expect(document.querySelector('[data-webpify-comparison]')).toBeNull();
    expect(document.querySelector('[data-webpify="strip"]')).not.toBeNull();

    const fd = upload(files);
    expect(infos(fd).map((i) => i.webpify)).toEqual([
      { convert: true, quality: 65, lossless: true, metadata: 'keep-icc', maxWidth: 1024, maxHeight: null },
      { convert: true, quality: 65, lossless: true, metadata: 'keep-icc', maxWidth: 1024, maxHeight: null },
    ]);
  });

  it('sets pointer-events:auto when body has pointer-events:none and prevents pointerdown/mousedown/focusin from dismissing an underlying Radix modal', async () => {
    document.body.style.pointerEvents = 'none';
    const renderPreview = vi.fn(async () => CONVERTED_PREVIEW);
    handle = attachUploadModal({ locale: 'en', loadDefaults: async () => DEFAULTS, renderPreview });
    await tick();

    await openLegacyModal([png('hero.png')]);
    document.querySelector<HTMLButtonElement>('[data-webpify="compare"]')!.click();
    await tick();

    const cmp = document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    expect(cmp.style.pointerEvents).toBe('auto');

    const outsideDismiss = vi.fn();
    document.addEventListener('pointerdown', outsideDismiss);
    document.addEventListener('mousedown', outsideDismiss);
    document.addEventListener('focusin', outsideDismiss);
    try {
      const sideTab = cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="side-by-side"]')!;
      sideTab.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      sideTab.dispatchEvent(new Event('mousedown', { bubbles: true }));
      sideTab.dispatchEvent(new Event('focusin', { bubbles: true }));
      expect(outsideDismiss).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('pointerdown', outsideDismiss);
      document.removeEventListener('mousedown', outsideDismiss);
      document.removeEventListener('focusin', outsideDismiss);
      document.body.style.pointerEvents = '';
    }
  });
});
