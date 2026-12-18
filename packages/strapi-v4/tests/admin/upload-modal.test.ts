// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installUploadModal } from '../../admin/src/upload-modal';
import {
  fakeApi,
  flush,
  makeFile,
  pickFile,
  recordXhr,
  renderPendingModal,
  renderPendingModal426,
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

    expect(sentFileInfo(sent[0])).toMatchObject({
      name: 'hero.png',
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

    expect(sentFileInfo(sent[0]).webpify).toEqual({
      convert: true,
      quality: 60,
      lossless: false,
      metadata: 'strip',
      maxWidth: null,
      maxHeight: null,
    });
  });

  it('pre-fills the gear menu from upload-defaults with hints and sends updated Conversion options for every file', async () => {
    install({
      '/webpify/upload-defaults': uploadDefaultsResponse({
        quality: 75,
        lossless: true,
        metadata: 'keep-icc',
        maxWidth: 1920,
        maxHeight: 1080,
      }),
    });
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const b = pickFile(win, makeFile('b.jpg', 4000, 'image/jpeg'));
    const dialog = renderPendingModal(win.document, [a, b]);
    await flush();

    dialog.querySelector<HTMLElement>('[data-webpify-gear]')!.click();
    const pop = dialog.querySelector<HTMLElement>('[data-webpify-popover]')!;
    expect(pop.hidden).toBe(false);

    const lossless = pop.querySelector<HTMLInputElement>('[data-webpify-lossless]')!;
    const metadata = pop.querySelector<HTMLSelectElement>('[data-webpify-metadata]')!;
    const maxWidth = pop.querySelector<HTMLInputElement>('[data-webpify-max-width]')!;
    const maxHeight = pop.querySelector<HTMLInputElement>('[data-webpify-max-height]')!;

    expect(lossless.checked).toBe(true);
    expect(metadata.value).toBe('keep-icc');
    expect(maxWidth.value).toBe('1920');
    expect(maxHeight.value).toBe('1080');
    expect(pop.textContent).toMatch(/PNG/i);
    expect(pop.textContent).toMatch(/permanent/i);

    lossless.checked = false;
    lossless.dispatchEvent(new win.Event('change', { bubbles: true }));
    metadata.value = 'strip';
    metadata.dispatchEvent(new win.Event('change', { bubbles: true }));
    maxWidth.value = '1280';
    maxWidth.dispatchEvent(new win.Event('input', { bubbles: true }));
    maxHeight.value = '';
    maxHeight.dispatchEvent(new win.Event('input', { bubbles: true }));

    // Per-file badge still controls only convert.
    dialog.querySelectorAll<HTMLElement>('[data-webpify-badge]')[1]!.click();

    uploadRequest(win, a.file);
    uploadRequest(win, b.file);

    expect(sentFileInfo(sent[0]).webpify).toEqual({
      convert: true,
      quality: 75,
      lossless: false,
      metadata: 'strip',
      maxWidth: 1280,
      maxHeight: null,
    });
    expect(sentFileInfo(sent[1]).webpify).toEqual({
      convert: false,
      quality: 75,
      lossless: false,
      metadata: 'strip',
      maxWidth: 1280,
      maxHeight: null,
    });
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

  it('attaches strip, badges, Compare buttons, and intercepts uploads on Strapi 4.26.2 markup where article carries role="button"', async () => {
    install();
    const a = pickFile(win, makeFile('hero.png', 4000, 'image/png'));
    const b = pickFile(win, makeFile('photo.jpg', 4000, 'image/jpeg'));
    const dialog = renderPendingModal426(win.document, [a, b]);
    await flush();

    const strip = dialog.querySelector('[data-webpify-strip]');
    expect(strip).not.toBeNull();
    expect(strip!.querySelector('[data-webpify-count]')!.textContent).toContain('2/2');

    const badges = dialog.querySelectorAll<HTMLElement>('[data-webpify-badge]');
    const compares = dialog.querySelectorAll<HTMLButtonElement>('[data-webpify-compare]');
    expect(badges).toHaveLength(2);
    expect(compares).toHaveLength(2);

    badges[0]!.click();
    expect(badges[0]!.textContent).toBe('ORIGINAL');
    expect(compares[0]!.disabled).toBe(true);

    uploadRequest(win, a.file);
    uploadRequest(win, b.file);
    expect(sentFileInfo(sent[0]).webpify.convert).toBe(false);
    expect(sentFileInfo(sent[1]).webpify.convert).toBe(true);
  });

  it('places the strip in the full-width column outside the card grid (1 or more cards) and keeps the gear popover hidden until toggled', async () => {
    install();
    const single = pickFile(win, makeFile('only.png', 4000, 'image/png'));
    const dialog1 = renderPendingModal426(win.document, [single]);
    await flush();

    const strip1 = dialog1.querySelector<HTMLElement>('[data-webpify-strip]')!;
    expect(strip1).not.toBeNull();
    expect(strip1.closest('[data-grid-item]')).toBeNull();
    expect(strip1.closest('[data-grid]')).toBeNull();
    expect(strip1.parentElement).toBe(dialog1.querySelector('[data-column]'));

    const pop1 = strip1.querySelector<HTMLElement>('[data-webpify-popover]')!;
    expect(pop1.hidden).toBe(true);
    expect(pop1.style.display).toBe('none');

    const gear1 = strip1.querySelector<HTMLButtonElement>('[data-webpify-gear]')!;
    gear1.click();
    expect(pop1.hidden).toBe(false);
    expect(pop1.style.display).toBe('flex');

    gear1.click();
    expect(pop1.hidden).toBe(true);
    expect(pop1.style.display).toBe('none');

    // Also verify with multiple cards in the 4.26.2 grid
    const a = pickFile(win, makeFile('a.png', 4000, 'image/png'));
    const b = pickFile(win, makeFile('b.jpg', 4000, 'image/jpeg'));
    const dialog2 = renderPendingModal426(win.document, [a, b]);
    await flush();

    const strip2 = dialog2.querySelector<HTMLElement>('[data-webpify-strip]')!;
    expect(strip2.closest('[data-grid-item]')).toBeNull();
    expect(strip2.closest('[data-grid]')).toBeNull();
    expect(strip2.parentElement).toBe(dialog2.querySelector('[data-column]'));
  });

  it('closes the gear popover on outside pointerdown, Escape, and Compare click, and cleans up scroll/resize listeners', async () => {
    const post = vi.fn(async () => ({
      data: {
        status: 'converted',
        image: 'data:image/webp;base64,AAAA',
        mime: 'image/webp',
        originalBytes: 4000,
        outputBytes: 1000,
        width: 100,
        height: 100,
        mode: 'lossy',
        quality: 80,
        skipReason: null,
      },
    }));
    uninstall = installUploadModal({
      win,
      api: { ...fakeApi({ '/webpify/upload-defaults': uploadDefaultsResponse() }), post },
      getLocale: () => 'en',
    });

    const a = pickFile(win, makeFile('hero.png', 4000, 'image/png'));
    const dialog = renderPendingModal426(win.document, [a]);
    await flush();

    const gear = dialog.querySelector<HTMLButtonElement>('[data-webpify-gear]')!;
    const pop = dialog.querySelector<HTMLElement>('[data-webpify-popover]')!;
    const compareBtn = dialog.querySelector<HTMLButtonElement>('[data-webpify-compare]')!;
    const modalBody = dialog.querySelector<HTMLElement>('[data-body]')!;

    let rectTop = 100;
    const rectSpy = vi.spyOn(gear, 'getBoundingClientRect').mockImplementation(
      () => ({ top: rectTop, bottom: rectTop + 30, left: 500, right: 540, width: 40, height: 30, x: 500, y: rectTop, toJSON: () => ({}) }) as DOMRect,
    );

    // 1. Open popover -> pointerdown inside keeps it open, outside closes it.
    gear.click();
    expect(pop.hidden).toBe(false);
    expect(pop.style.display).toBe('flex');
    expect(pop.style.top).toBe('134px');

    // Reposition updates on modal scroll container and window resize while open.
    rectTop = 160;
    modalBody.dispatchEvent(new win.Event('scroll'));
    expect(pop.style.top).toBe('194px');

    rectTop = 120;
    win.dispatchEvent(new win.Event('resize'));
    expect(pop.style.top).toBe('154px');

    pop.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
    expect(pop.hidden).toBe(false);

    dialog.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');
    expect(gear.getAttribute('aria-expanded')).toBe('false');

    // Listeners were removed on close -> further scroll/resize does not call getBoundingClientRect.
    rectSpy.mockClear();
    modalBody.dispatchEvent(new win.Event('scroll'));
    win.dispatchEvent(new win.Event('resize'));
    expect(rectSpy).not.toHaveBeenCalled();

    // 2. Escape closes the popover and stops propagation.
    gear.click();
    expect(pop.hidden).toBe(false);
    const parentKeydown = vi.fn();
    dialog.addEventListener('keydown', parentKeydown);
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');
    expect(parentKeydown).not.toHaveBeenCalled();

    // 3. Pressing Compare closes the popover.
    gear.click();
    expect(pop.hidden).toBe(false);
    compareBtn.click();
    expect(pop.hidden).toBe(true);
    expect(pop.style.display).toBe('none');

    // 4. Uninstalling while popover is open removes listeners cleanly.
    gear.click();
    expect(pop.hidden).toBe(false);
    rectSpy.mockClear();
    uninstall();
    modalBody.dispatchEvent(new win.Event('scroll'));
    win.dispatchEvent(new win.Event('resize'));
    expect(rectSpy).not.toHaveBeenCalled();
  });

  it('mounts badge and Compare chips below the thumbnail outside the card header, isolates clicks, and never mounts duplicates', async () => {
    install();
    const a = pickFile(win, makeFile('hero.png', 4000, 'image/png'));
    const dialog = renderPendingModal426(win.document, [a]);
    await flush();

    const card = dialog.querySelector<HTMLElement>('article[role="button"]')!;
    const header = card.querySelector<HTMLElement>('[data-card-header]')!;
    const actions = card.querySelector<HTMLElement>('[data-webpify-card-actions]')!;
    const badge = card.querySelector<HTMLButtonElement>('[data-webpify-badge]')!;
    const compare = card.querySelector<HTMLButtonElement>('[data-webpify-compare]')!;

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

    // Triggering a foreign DOM mutation re-syncs without duplicating chips or the actions row.
    const marker = win.document.createElement('span');
    card.querySelector('h2')!.appendChild(marker);
    await flush();
    expect(card.querySelectorAll('[data-webpify-card-actions]')).toHaveLength(1);
    expect(card.querySelectorAll('[data-webpify-badge]')).toHaveLength(1);
    expect(card.querySelectorAll('[data-webpify-compare]')).toHaveLength(1);
  });
});
