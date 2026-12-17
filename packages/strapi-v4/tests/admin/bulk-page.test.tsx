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
  { id: 1, name: 'hero.png', mime: 'image/png', size: 120, folderPath: '/' },
  { id: 2, name: 'photo.jpg', mime: 'image/jpeg', size: 80, folderPath: '/' },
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
        metadata: 'keep-icc',
        maxWidth: 800,
        maxHeight: null,
      },
    });
  });

  it('sends Conversion options when starting Convert all', async () => {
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
      options: {
        quality: 74,
        lossless: true,
        metadata: 'keep-icc',
        maxWidth: 1400,
        maxHeight: 900,
      },
    });
  });
});
