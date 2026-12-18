// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'react-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../admin/src/translations/en.json';
import { getTrad } from '../../admin/src/pluginId';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockNotify = vi.fn();
let mockCanConvert = true;

vi.mock('@strapi/helper-plugin', () => ({
  CheckPagePermissions: ({ children }: any) => React.createElement(React.Fragment, null, children),
  useFetchClient: () => ({ get: mockGet, post: mockPost }),
  useNotification: () => mockNotify,
  useRBAC: () => ({
    allowedActions: { canConvert: mockCanConvert },
  }),
}));

vi.mock('@strapi/design-system', () => {
  const mk =
    (tag: string) =>
    ({ children, ...props }: any) =>
      React.createElement(tag, props, children);
  return {
    Box: ({ children }: any) => React.createElement('div', null, children),
    Button: ({ children, onClick, disabled }: any) =>
      React.createElement('button', { type: 'button', onClick, disabled }, children),
    Checkbox: ({ checked, onValueChange, 'aria-label': ariaLabel }: any) =>
      React.createElement('input', {
        type: 'checkbox',
        'aria-label': ariaLabel,
        checked: Boolean(checked),
        onChange: (e: any) => onValueChange?.(e.target.checked),
      }),
    ContentLayout: ({ children }: any) => React.createElement('div', null, children),
    Flex: ({ children }: any) => React.createElement('div', null, children),
    HeaderLayout: ({ title, subtitle, primaryAction }: any) =>
      React.createElement('header', null, React.createElement('h1', null, title), subtitle, primaryAction),
    Main: ({ children }: any) => React.createElement('main', null, children),
    ModalLayout: ({ children }: any) => React.createElement('div', { role: 'dialog' }, children),
    ModalHeader: ({ children }: any) => React.createElement('div', null, children),
    ModalBody: ({ children }: any) => React.createElement('div', null, children),
    ModalFooter: ({ startActions, endActions }: any) =>
      React.createElement('div', null, startActions, endActions),
    NumberInput: ({ name, label, hint, value, onValueChange }: any) =>
      React.createElement(
        'div',
        null,
        label ? React.createElement('label', { htmlFor: name }, label) : null,
        React.createElement('input', {
          id: name,
          name,
          type: 'number',
          value: value ?? '',
          onChange: (e: any) => onValueChange(e.target.value === '' ? undefined : Number(e.target.value)),
        }),
        hint ? React.createElement('p', null, hint) : null,
      ),
    SingleSelect: ({ name, label, hint, value, onChange, children }: any) =>
      React.createElement(
        'div',
        null,
        label ? React.createElement('label', { htmlFor: name }, label) : null,
        React.createElement(
          'select',
          { id: name, name, value, onChange: (e: any) => onChange(e.target.value) },
          children,
        ),
        hint ? React.createElement('p', null, hint) : null,
      ),
    SingleSelectOption: ({ value, children }: any) => React.createElement('option', { value }, children),
    Table: ({ children }: any) => React.createElement('table', null, children),
    Thead: mk('thead'),
    Tbody: mk('tbody'),
    Tr: mk('tr'),
    Th: mk('th'),
    Td: mk('td'),
    ToggleInput: ({ name, label, hint, checked, onChange }: any) =>
      React.createElement(
        'div',
        null,
        React.createElement('label', { htmlFor: name }, label),
        React.createElement('input', { id: name, name, type: 'checkbox', checked, onChange }),
        hint ? React.createElement('p', null, hint) : null,
      ),
    Typography: ({ children }: any) => React.createElement('span', null, children),
  };
});

import BulkPage from '../../admin/src/pages/BulkPage';

const messages = Object.fromEntries(Object.entries(en).map(([k, v]) => [getTrad(k), v]));

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const sampleCandidates = [
  { id: 1, name: 'hero.png', mime: 'image/png', size: 120, url: '/uploads/hero.png', folderPath: '/' },
  { id: 2, name: 'photo.jpg', mime: 'image/jpeg', size: 80, url: '/uploads/photo.jpg', folderPath: '/' },
];

describe('BulkPage start dialog (v4 admin jsdom)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mockGet.mockReset();
    mockPost.mockReset();
    mockNotify.mockReset();
    mockCanConvert = true;

    mockGet.mockImplementation(async (url: string) => {
      if (url === '/webpify/candidates') {
        return { data: { data: sampleCandidates, pagination: { total: 2 } } };
      }
      if (url === '/webpify/jobs') {
        return { data: { data: [] } };
      }
      if (url === '/webpify/upload-defaults') {
        return {
          data: {
            data: {
              convertOnUpload: true,
              quality: 74,
              lossless: true,
              metadata: 'keep-icc',
              maxWidth: 1400,
              maxHeight: 900,
              excludedFolders: [],
            },
          },
        };
      }
      return { data: { data: {} } };
    });
    mockPost.mockResolvedValue({ data: { data: { id: 9, status: 'queued' } } });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const renderPage = async () => {
    await act(async () => {
      root.render(
        React.createElement(
          IntlProvider,
          { locale: 'en', messages },
          React.createElement(BulkPage),
        ),
      );
    });
    await flush();
  };

  const buttonByText = (re: RegExp) =>
    Array.from(container.querySelectorAll('button')).find((b) => re.test(b.textContent ?? ''));

  it('opens the start dialog pre-filled from settings and sends edited Conversion options', async () => {
    await renderPage();

    const checkbox = container.querySelector('input[aria-label="hero.png"]') as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    await act(async () => {
      checkbox.click();
    });

    const convertSelected = buttonByText(/convert selected/i)!;
    expect(convertSelected).toBeTruthy();
    await act(async () => {
      convertSelected.click();
    });
    await flush();

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();

    const quality = dialog!.querySelector('input[name="bulkQuality"]') as HTMLInputElement;
    const lossless = dialog!.querySelector('input[name="bulkLossless"]') as HTMLInputElement;
    const metadata = dialog!.querySelector('select[name="bulkMetadata"]') as HTMLSelectElement;
    const maxWidth = dialog!.querySelector('input[name="bulkMaxWidth"]') as HTMLInputElement;
    const maxHeight = dialog!.querySelector('input[name="bulkMaxHeight"]') as HTMLInputElement;

    expect(quality.value).toBe('74');
    expect(lossless.checked).toBe(true);
    expect(metadata.value).toBe('keep-icc');
    expect(maxWidth.value).toBe('1400');
    expect(maxHeight.value).toBe('900');

    // Cancel closes the dialog without calling POST /webpify/jobs.
    await act(async () => {
      buttonByText(/^cancel$/i)!.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();

    // Re-open, edit options, and confirm.
    await act(async () => {
      buttonByText(/convert selected/i)!.click();
    });
    await flush();

    const dialog2 = container.querySelector('[role="dialog"]')!;
    const setInput = (el: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    await act(async () => {
      setInput(dialog2.querySelector('input[name="bulkQuality"]') as HTMLInputElement, '62');
      (dialog2.querySelector('input[name="bulkLossless"]') as HTMLInputElement).click();
      setInput(dialog2.querySelector('input[name="bulkMaxWidth"]') as HTMLInputElement, '800');
      setInput(dialog2.querySelector('input[name="bulkMaxHeight"]') as HTMLInputElement, '');
    });

    await act(async () => {
      buttonByText(/start conversion/i)!.click();
    });
    await flush();

    expect(mockPost).toHaveBeenCalledWith('/webpify/jobs', {
      fileIds: [1],
      options: {
        quality: 62,
        lossless: false,
        maxWidth: 800,
        maxHeight: null,
      },
    });
  });

  it('sends no options on a plain Convert all start when nothing is changed', async () => {
    await renderPage();

    await act(async () => {
      buttonByText(/convert all/i)!.click();
    });
    await flush();

    expect(container.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () => {
      buttonByText(/start conversion/i)!.click();
    });
    await flush();

    expect(mockPost).toHaveBeenCalledWith('/webpify/jobs', {
      all: true,
      filters: { type: undefined, folder: undefined, minSize: undefined, maxSize: undefined },
    });
  });

  it('sends no options when /upload-defaults fails (e.g. 403) unless the operator explicitly edits a field', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/webpify/candidates') {
        return { data: { data: sampleCandidates, pagination: { total: 2 } } };
      }
      if (url === '/webpify/jobs') {
        return { data: { data: [] } };
      }
      if (url === '/webpify/upload-defaults') {
        throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
      }
      return { data: { data: {} } };
    });

    await renderPage();

    // Plain start after 403: sends NO options (never hardcoded fallback values).
    await act(async () => {
      buttonByText(/convert all/i)!.click();
    });
    await flush();

    await act(async () => {
      buttonByText(/start conversion/i)!.click();
    });
    await flush();

    expect(mockPost).toHaveBeenLastCalledWith('/webpify/jobs', {
      all: true,
      filters: { type: undefined, folder: undefined, minSize: undefined, maxSize: undefined },
    });

    // Clear active job state by re-rendering fresh and explicitly editing one option after 403.
    act(() => root.unmount());
    root = createRoot(container);
    mockPost.mockClear();
    await renderPage();

    await act(async () => {
      buttonByText(/convert all/i)!.click();
    });
    await flush();

    const dialog = container.querySelector('[role="dialog"]')!;
    const qualityInput = dialog.querySelector('input[name="bulkQuality"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(qualityInput, '65');
      qualityInput.dispatchEvent(new Event('input', { bubbles: true }));
      qualityInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    await act(async () => {
      buttonByText(/start conversion/i)!.click();
    });
    await flush();

    expect(mockPost).toHaveBeenCalledWith('/webpify/jobs', {
      all: true,
      filters: { type: undefined, folder: undefined, minSize: undefined, maxSize: undefined },
      options: { quality: 65 },
    });
  });

  it('opens the Comparison dialog for a Candidate in id mode with tabs, zoom, stats and notices', async () => {
    const convertedResult = {
      status: 'converted' as const,
      image: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      mime: 'image/webp' as const,
      originalBytes: 100_000,
      outputBytes: 40_000,
      width: 800,
      height: 600,
      mode: 'lossy' as const,
      quality: 74,
      skipReason: null,
    };
    mockPost.mockImplementation(async (url: string) => {
      if (url === '/webpify/preview') return { data: { data: convertedResult } };
      return { data: { data: { id: 9, status: 'queued' } } };
    });

    await renderPage();

    const compareButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      /^compare$/i.test(b.textContent ?? ''),
    );
    expect(compareButtons).toHaveLength(2);

    await act(async () => {
      compareButtons[0]!.click();
    });
    await flush();

    expect(mockPost).toHaveBeenCalledWith('/webpify/preview', {
      fileId: 1,
      quality: 74,
      lossless: true,
      metadata: 'keep-icc',
      maxWidth: 1400,
      maxHeight: 900,
    });

    const dialog = document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
    expect(dialog).toBeTruthy();

    // Slider tab is active by default and stats are rendered.
    const sliderTab = dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="slider"]')!;
    const sideTab = dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-tab="side-by-side"]')!;
    expect(sliderTab.getAttribute('aria-selected')).toBe('true');
    expect(sideTab.getAttribute('aria-selected')).toBe('false');
    const stats = dialog.querySelector<HTMLElement>('[data-webpify-comparison-stats]')!;
    expect(stats.textContent).toContain('-60%');
    expect(stats.textContent).toContain('800 × 600');
    expect(stats.textContent).toMatch(/Lossy.*74/i);

    // Switch to side-by-side and test zoom levels.
    sideTab.click();
    expect(sideTab.getAttribute('aria-selected')).toBe('true');
    expect(dialog.querySelector<HTMLElement>('[data-webpify-comparison-view="side-by-side"]')!.hidden).toBe(false);
    expect(dialog.querySelector<HTMLElement>('[data-webpify-comparison-view="slider"]')!.hidden).toBe(true);

    const imgs = () => Array.from(dialog.querySelectorAll<HTMLImageElement>('[data-webpify-comparison-img]'));
    expect(imgs().every((img) => img.getAttribute('data-zoom') === 'fit')).toBe(true);
    dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-zoom="100"]')!.click();
    expect(imgs().every((img) => img.getAttribute('data-zoom') === '100')).toBe(true);
    dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-zoom="200"]')!.click();
    expect(imgs().every((img) => img.getAttribute('data-zoom') === '200')).toBe(true);

    dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();
    expect(document.querySelector('[data-webpify-comparison]')).toBeNull();

    // Larger notice.
    mockPost.mockResolvedValueOnce({
      data: {
        data: {
          status: 'skipped',
          image: null,
          mime: null,
          originalBytes: 12_000,
          outputBytes: null,
          width: null,
          height: null,
          mode: 'lossy',
          quality: 74,
          skipReason: 'larger',
        },
      },
    });
    await act(async () => {
      compareButtons[1]!.click();
    });
    await flush();
    let notice = document.querySelector<HTMLElement>('[data-webpify-comparison-notice]')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toMatch(/larger/i);
    document.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();

    // Threshold notice.
    mockPost.mockResolvedValueOnce({
      data: {
        data: {
          status: 'skipped',
          image: null,
          mime: null,
          originalBytes: 50_000_000,
          outputBytes: null,
          width: null,
          height: null,
          mode: 'lossy',
          quality: 74,
          skipReason: 'threshold',
        },
      },
    });
    await act(async () => {
      compareButtons[1]!.click();
    });
    await flush();
    notice = document.querySelector<HTMLElement>('[data-webpify-comparison-notice]')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toMatch(/limit/i);
    document.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();
  });

  it('carries options edited in the Comparison dialog into the start dialog and uses "all" copy for Convert all', async () => {
    vi.useFakeTimers();
    try {
      mockPost.mockImplementation(async (url: string) => {
        if (url === '/webpify/preview') {
          return {
            data: {
              data: {
                status: 'converted',
                image: 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
                mime: 'image/webp',
                originalBytes: 100_000,
                outputBytes: 35_000,
                width: 640,
                height: 480,
                mode: 'lossy',
                quality: 66,
                skipReason: null,
              },
            },
          };
        }
        return { data: { data: { id: 9, status: 'queued' } } };
      });

      await renderPage();

      const compareBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        /^compare$/i.test(b.textContent ?? ''),
      )!;
      await act(async () => {
        compareBtn.click();
      });
      await flush();

      const dialog = document.querySelector<HTMLElement>('[data-webpify-comparison]')!;
      const qInput = dialog.querySelector<HTMLInputElement>('[data-webpify-comparison-quality]')!;
      qInput.value = '66';
      qInput.dispatchEvent(new Event('input', { bubbles: true }));

      const lInput = dialog.querySelector<HTMLInputElement>('[data-webpify-comparison-lossless]')!;
      lInput.checked = false;
      lInput.dispatchEvent(new Event('change', { bubbles: true }));

      const mSelect = dialog.querySelector<HTMLSelectElement>('[data-webpify-comparison-metadata]')!;
      mSelect.value = 'strip';
      mSelect.dispatchEvent(new Event('change', { bubbles: true }));

      const mwInput = dialog.querySelector<HTMLInputElement>('[data-webpify-comparison-max-width]')!;
      mwInput.value = '1024';
      mwInput.dispatchEvent(new Event('input', { bubbles: true }));

      const mhInput = dialog.querySelector<HTMLInputElement>('[data-webpify-comparison-max-height]')!;
      mhInput.value = '';
      mhInput.dispatchEvent(new Event('input', { bubbles: true }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      await flush();

      expect(mockPost).toHaveBeenCalledWith('/webpify/preview', {
        fileId: 1,
        quality: 66,
        lossless: false,
        metadata: 'strip',
        maxWidth: 1024,
        maxHeight: null,
      });

      dialog.querySelector<HTMLButtonElement>('[data-webpify-comparison-close]')!.click();

      // Open Convert all start dialog -> pre-filled with options edited in Comparison and uses "all" copy.
      await act(async () => {
        buttonByText(/convert all/i)!.click();
      });
      await flush();

      const startDialog = container.querySelector('[role="dialog"]')!;
      expect(startDialog.textContent).toMatch(/convert all 2 matching/i);
      expect((startDialog.querySelector('input[name="bulkQuality"]') as HTMLInputElement).value).toBe('66');
      expect((startDialog.querySelector('input[name="bulkLossless"]') as HTMLInputElement).checked).toBe(false);
      expect((startDialog.querySelector('select[name="bulkMetadata"]') as HTMLSelectElement).value).toBe('strip');
      expect((startDialog.querySelector('input[name="bulkMaxWidth"]') as HTMLInputElement).value).toBe('1024');
      expect((startDialog.querySelector('input[name="bulkMaxHeight"]') as HTMLInputElement).value).toBe('');

      await act(async () => {
        buttonByText(/start conversion/i)!.click();
      });
      await flush();

      expect(mockPost).toHaveBeenCalledWith('/webpify/jobs', {
        all: true,
        filters: { type: undefined, folder: undefined, minSize: undefined, maxSize: undefined },
        options: {
          quality: 66,
          lossless: false,
          metadata: 'strip',
          maxWidth: 1024,
          maxHeight: null,
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
