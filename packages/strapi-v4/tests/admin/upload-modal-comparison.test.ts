// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installUploadModal } from '../../admin/src/upload-modal';
import type { ComparisonPreviewResult } from '../../admin/src/components/comparison-dialog';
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

let uninstall: () => void;
let sent: ReturnType<typeof recordXhr>;

beforeEach(() => {
  win.localStorage.clear();
  stubObjectUrls(win);
  sent = recordXhr(win);
});

afterEach(() => {
  vi.useRealTimers();
  uninstall?.();
  win.document.body.innerHTML = '';
});

describe('upload modal Comparison dialog (v4)', () => {
  it('shows Compare button enabled on WEBP cards and disabled on ORIGINAL cards', async () => {
    const post = vi.fn(async () => ({ data: CONVERTED_PREVIEW }));
    uninstall = installUploadModal({
      win,
      api: { ...fakeApi({ '/webpify/upload-defaults': uploadDefaultsResponse() }), post },
      getLocale: () => 'en',
    });

    const a = pickFile(win, makeFile('a.png', 100_000, 'image/png'));
    const b = pickFile(win, makeFile('b.png', 100_000, 'image/png'));
    const dialog = renderPendingModal(win.document, [a, b]);
    await flush();

    const compareBtns = () => Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-webpify-compare]'));
    const badges = () => Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-webpify-badge]'));

    expect(compareBtns()).toHaveLength(2);
    expect(compareBtns().map((btn) => btn.disabled)).toEqual([false, false]);

    badges()[1]!.click();
    expect(compareBtns().map((btn) => btn.disabled)).toEqual([false, true]);

    badges()[1]!.click();
    expect(compareBtns().map((btn) => btn.disabled)).toEqual([false, false]);
  });

  it('opens in slider mode, posts file + current choice to /webpify/preview, and renders stats', async () => {
    const post = vi.fn(async () => ({ data: CONVERTED_PREVIEW }));
    uninstall = installUploadModal({
      win,
      api: {
        ...fakeApi({
          '/webpify/upload-defaults': uploadDefaultsResponse({
            quality: 72,
            lossless: true,
            metadata: 'keep-icc',
            maxWidth: 1200,
          }),
        }),
        post,
      },
      getLocale: () => 'en',
    });

    const hero = pickFile(win, makeFile('hero.png', 100_000, 'image/png'));
    const uploadDialog = renderPendingModal(win.document, [hero]);
    await flush();

    uploadDialog.querySelector<HTMLButtonElement>('[data-webpify-compare]')!.click();
    await flush();

    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0] as unknown as [string, FormData];
    expect(url).toBe('/webpify/preview');
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('file')).toBe(hero.file);
    expect(body.get('quality')).toBe('72');
    expect(body.get('lossless')).toBe('true');
    expect(body.get('metadata')).toBe('keep-icc');
    expect(body.get('maxWidth')).toBe('1200');
    expect(body.get('maxHeight')).toBe('');

    const cmp = win.document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    expect(cmp).not.toBeNull();
    expect(cmp.getAttribute('role')).toBe('dialog');

    const sliderTab = cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="slider"]')!;
    const sideTab = cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="side-by-side"]')!;
    expect(sliderTab.getAttribute('aria-selected')).toBe('true');
    expect(sideTab.getAttribute('aria-selected')).toBe('false');
    expect(cmp.querySelector<HTMLElement>('[data-webpify-comparison-view="slider"]')!.hidden).toBe(false);
    expect(cmp.querySelector<HTMLElement>('[data-webpify-comparison-view="side-by-side"]')!.hidden).toBe(true);

    const stats = cmp.querySelector<HTMLElement>('[data-webpify-comparison-stats]')!;
    expect(stats.textContent).toContain('-60%');
    expect(stats.textContent).toContain('800 × 600');
    expect(stats.textContent).toMatch(/Lossy.*80/i);
  });

  it('switches between slider and side-by-side tabs and applies zoom to both images', async () => {
    const post = vi.fn(async () => ({ data: CONVERTED_PREVIEW }));
    uninstall = installUploadModal({
      win,
      api: { ...fakeApi({ '/webpify/upload-defaults': uploadDefaultsResponse() }), post },
      getLocale: () => 'en',
    });

    const hero = pickFile(win, makeFile('hero.png', 100_000, 'image/png'));
    const uploadDialog = renderPendingModal(win.document, [hero]);
    await flush();

    uploadDialog.querySelector<HTMLButtonElement>('[data-webpify-compare]')!.click();
    await flush();

    const cmp = win.document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    const sliderTab = cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="slider"]')!;
    const sideTab = cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="side-by-side"]')!;
    const sliderView = cmp.querySelector<HTMLElement>('[data-webpify-comparison-view="slider"]')!;
    const sideView = cmp.querySelector<HTMLElement>('[data-webpify-comparison-view="side-by-side"]')!;

    expect(sliderView.hidden).toBe(false);
    expect(sliderView.style.display).toBe('flex');
    expect(sideView.hidden).toBe(true);
    expect(sideView.style.display).toBe('none');

    sideTab.click();
    expect(sideTab.getAttribute('aria-selected')).toBe('true');
    expect(sliderTab.getAttribute('aria-selected')).toBe('false');
    expect(sideView.hidden).toBe(false);
    expect(sideView.style.display).toBe('grid');
    expect(sliderView.hidden).toBe(true);
    expect(sliderView.style.display).toBe('none');

    sliderTab.click();
    expect(sliderTab.getAttribute('aria-selected')).toBe('true');
    expect(sideTab.getAttribute('aria-selected')).toBe('false');
    expect(sliderView.hidden).toBe(false);
    expect(sliderView.style.display).toBe('flex');
    expect(sideView.hidden).toBe(true);
    expect(sideView.style.display).toBe('none');

    const imgs = () => Array.from(cmp.querySelectorAll<HTMLImageElement>('[data-webpify-comparison-img]'));
    expect(imgs().length).toBeGreaterThanOrEqual(2);
    expect(imgs().every((img) => img.getAttribute('data-zoom') === 'fit')).toBe(true);

    cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-zoom="100"]')!.click();
    expect(imgs().every((img) => img.getAttribute('data-zoom') === '100')).toBe(true);
    expect(imgs().every((img) => img.style.transform === 'scale(1)')).toBe(true);

    cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-zoom="200"]')!.click();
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
    const post = vi.fn(async () => ({ data: nextResponse }));
    uninstall = installUploadModal({
      win,
      api: { ...fakeApi({ '/webpify/upload-defaults': uploadDefaultsResponse() }), post },
      getLocale: () => 'en',
    });

    const tiny = pickFile(win, makeFile('tiny.png', 12_000, 'image/png'));
    const uploadDialog = renderPendingModal(win.document, [tiny]);
    await flush();

    uploadDialog.querySelector<HTMLButtonElement>('[data-webpify-compare]')!.click();
    await flush();

    let notice = win.document.querySelector<HTMLElement>('[data-webpify-comparison-notice]')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toMatch(/larger|unconverted/i);

    win.document.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();
    nextResponse = { ...nextResponse, skipReason: 'threshold' };
    uploadDialog.querySelector<HTMLButtonElement>('[data-webpify-compare]')!.click();
    await flush();

    notice = win.document.querySelector<HTMLElement>('[data-webpify-comparison-notice]')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toMatch(/limit|large/i);
  });

  it('editing options updates the upload-wide choice, gear menu, triggers one debounced re-render, and closing keeps upload state', async () => {
    vi.useFakeTimers();
    const post = vi.fn(async () => ({ data: CONVERTED_PREVIEW }));
    uninstall = installUploadModal({
      win,
      api: { ...fakeApi({ '/webpify/upload-defaults': uploadDefaultsResponse() }), post },
      getLocale: () => 'en',
    });

    const a = pickFile(win, makeFile('a.png', 100_000, 'image/png'));
    const b = pickFile(win, makeFile('b.png', 100_000, 'image/png'));
    const uploadDialog = renderPendingModal(win.document, [a, b]);
    await vi.runAllTimersAsync();

    uploadDialog.querySelector<HTMLButtonElement>('[data-webpify-compare]')!.click();
    await Promise.resolve();
    expect(post).toHaveBeenCalledTimes(1);

    const cmp = win.document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    const q = cmp.querySelector<HTMLInputElement>('[data-webpify-comparison-quality]')!;
    const lossless = cmp.querySelector<HTMLInputElement>('[data-webpify-comparison-lossless]')!;
    const metadata = cmp.querySelector<HTMLSelectElement>('[data-webpify-comparison-metadata]')!;
    const maxW = cmp.querySelector<HTMLInputElement>('[data-webpify-comparison-max-width]')!;

    q.value = '65';
    q.dispatchEvent(new win.Event('input', { bubbles: true }));
    lossless.click();
    metadata.value = 'keep-icc';
    metadata.dispatchEvent(new win.Event('change', { bubbles: true }));
    maxW.value = '1024';
    maxW.dispatchEvent(new win.Event('input', { bubbles: true }));

    // Gear menu reflects the updated choice immediately.
    expect(uploadDialog.querySelector<HTMLInputElement>('[data-webpify-quality]')!.value).toBe('65');
    expect(uploadDialog.querySelector<HTMLInputElement>('[data-webpify-lossless]')!.checked).toBe(true);
    expect(uploadDialog.querySelector<HTMLSelectElement>('[data-webpify-metadata]')!.value).toBe('keep-icc');
    expect(uploadDialog.querySelector<HTMLInputElement>('[data-webpify-max-width]')!.value).toBe('1024');

    expect(post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(post).toHaveBeenCalledTimes(2);
    const [, secondBody] = post.mock.calls[1] as unknown as [string, FormData];
    expect(secondBody.get('quality')).toBe('65');
    expect(secondBody.get('lossless')).toBe('true');
    expect(secondBody.get('metadata')).toBe('keep-icc');
    expect(secondBody.get('maxWidth')).toBe('1024');

    // Close dialog and verify upload state stays intact.
    cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();
    expect(win.document.querySelector('[data-webpify-comparison]')).toBeNull();
    expect(uploadDialog.querySelector('[data-webpify-strip]')).not.toBeNull();

    uploadRequest(win, a.file);
    uploadRequest(win, b.file);
    expect(sentFileInfo(sent[0]).webpify).toEqual({
      convert: true,
      quality: 65,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1024,
      maxHeight: null,
    });
    expect(sentFileInfo(sent[1]).webpify).toEqual({
      convert: true,
      quality: 65,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1024,
      maxHeight: null,
    });
  });

  it('sets pointer-events:auto when body has pointer-events:none and prevents pointerdown/mousedown/focusin from dismissing an underlying Radix modal', async () => {
    win.document.body.style.pointerEvents = 'none';
    const post = vi.fn(async () => ({ data: CONVERTED_PREVIEW }));
    uninstall = installUploadModal({
      win,
      api: { ...fakeApi({ '/webpify/upload-defaults': uploadDefaultsResponse() }), post },
      getLocale: () => 'en',
    });

    const hero = pickFile(win, makeFile('hero.png', 100_000, 'image/png'));
    const uploadDialog = renderPendingModal(win.document, [hero]);
    await flush();

    uploadDialog.querySelector<HTMLButtonElement>('[data-webpify-compare]')!.click();
    await flush();

    const cmp = win.document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    expect(cmp.style.pointerEvents).toBe('auto');

    const outsideDismiss = vi.fn();
    win.document.addEventListener('pointerdown', outsideDismiss);
    win.document.addEventListener('mousedown', outsideDismiss);
    win.document.addEventListener('focusin', outsideDismiss);
    try {
      const sideTab = cmp.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="side-by-side"]')!;
      sideTab.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
      sideTab.dispatchEvent(new win.Event('mousedown', { bubbles: true }));
      sideTab.dispatchEvent(new win.Event('focusin', { bubbles: true }));
      expect(outsideDismiss).not.toHaveBeenCalled();
    } finally {
      win.document.removeEventListener('pointerdown', outsideDismiss);
      win.document.removeEventListener('mousedown', outsideDismiss);
      win.document.removeEventListener('focusin', outsideDismiss);
      win.document.body.style.pointerEvents = '';
    }
  });
});
