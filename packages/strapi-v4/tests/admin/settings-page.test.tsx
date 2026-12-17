// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'react-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../admin/src/translations/en.json';
import { getTrad } from '../../admin/src/pluginId';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mockGet = vi.fn();
const mockPut = vi.fn();
const mockDel = vi.fn();
const mockNotify = vi.fn();

vi.mock('@strapi/helper-plugin', () => ({
  CheckPagePermissions: ({ children }: any) => React.createElement(React.Fragment, null, children),
  useFetchClient: () => ({ get: mockGet, put: mockPut, del: mockDel }),
  useNotification: () => mockNotify,
}));

vi.mock('@strapi/design-system', () => ({
  Box: ({ children }: any) => React.createElement('div', null, children),
  Button: ({ children, onClick, disabled }: any) =>
    React.createElement('button', { type: 'button', onClick, disabled }, children),
  ContentLayout: ({ children }: any) => React.createElement('div', null, children),
  Flex: ({ children }: any) => React.createElement('div', null, children),
  HeaderLayout: ({ title, subtitle, primaryAction, secondaryAction }: any) =>
    React.createElement('header', null, React.createElement('h1', null, title), subtitle, primaryAction, secondaryAction),
  Main: ({ children, ...props }: any) => React.createElement('main', props, children),
  NumberInput: ({ name, label, hint, value, onValueChange }: any) =>
    React.createElement(
      'div',
      null,
      React.createElement('label', { htmlFor: name }, label),
      React.createElement('input', {
        id: name,
        name,
        type: 'number',
        value: value ?? '',
        onChange: (e: any) => onValueChange(e.target.value === '' ? undefined : Number(e.target.value)),
      }),
      hint ? React.createElement('p', null, hint) : null,
    ),
  TextInput: ({ name, label, hint, value, onChange }: any) =>
    React.createElement(
      'div',
      null,
      React.createElement('label', { htmlFor: name }, label),
      React.createElement('input', { id: name, name, value, onChange }),
      hint ? React.createElement('p', null, hint) : null,
    ),
  ToggleInput: ({ name, label, hint, checked, onChange }: any) =>
    React.createElement(
      'div',
      null,
      React.createElement('label', { htmlFor: name }, label),
      React.createElement('input', { id: name, name, type: 'checkbox', checked, onChange }),
      hint ? React.createElement('p', null, hint) : null,
    ),
  SingleSelect: ({ name, label, hint, value, onChange, children }: any) =>
    React.createElement(
      'div',
      null,
      React.createElement('label', { htmlFor: name }, label),
      React.createElement(
        'select',
        { id: name, name, value, onChange: (e: any) => onChange(e.target.value) },
        children,
      ),
      hint ? React.createElement('p', null, hint) : null,
    ),
  SingleSelectOption: ({ value, children }: any) => React.createElement('option', { value }, children),
  Typography: ({ children }: any) => React.createElement('p', null, children),
}));

import SettingsPage from '../../admin/src/pages/SettingsPage';

const messages = Object.fromEntries(Object.entries(en).map(([k, v]) => [getTrad(k), v]));

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const makeView = (overrides: Record<string, unknown> = {}) => ({
  settings: {
    convertOnUpload: true,
    quality: 80,
    lossless: false,
    excludedFolders: [],
    keepIfLarger: false,
    metadata: 'strip',
    maxWidth: null,
    maxHeight: null,
    ...overrides,
  },
  defaults: {
    convertOnUpload: true,
    quality: 80,
    lossless: false,
    excludedFolders: [],
    keepIfLarger: false,
    metadata: 'strip',
    maxWidth: null,
    maxHeight: null,
  },
  overridden: false,
});

describe('SettingsPage (v4)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  const renderPage = async () => {
    await act(async () => {
      root.render(
        React.createElement(
          IntlProvider,
          { locale: 'en', messages },
          React.createElement(SettingsPage),
        ),
      );
    });
    await flush();
  };

  it('edits maxWidth and maxHeight and warns that upload-time resizing is permanent', async () => {
    mockGet.mockResolvedValueOnce({ data: { data: makeView() } });
    mockPut.mockResolvedValueOnce({ data: { data: makeView({ maxWidth: 1920, maxHeight: 1080 }) } });

    await renderPage();

    const maxW = container.querySelector('input[name="maxWidth"]') as HTMLInputElement;
    const maxH = container.querySelector('input[name="maxHeight"]') as HTMLInputElement;
    expect(maxW).not.toBeNull();
    expect(maxH).not.toBeNull();
    expect(maxW.value).toBe('');
    expect(maxH.value).toBe('');
    expect(container.textContent).toMatch(/permanent/i);

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(maxW, '1920');
      maxW.dispatchEvent(new Event('input', { bubbles: true }));
      setter.call(maxH, '1080');
      maxH.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(mockPut).toHaveBeenCalledWith(
      '/webpify/settings',
      expect.objectContaining({ maxWidth: 1920, maxHeight: 1080 }),
    );
  });

  it('clears maxWidth back to null when emptied', async () => {
    mockGet.mockResolvedValueOnce({ data: { data: makeView({ maxWidth: 1920, maxHeight: 1080 }) } });
    mockPut.mockResolvedValueOnce({ data: { data: makeView({ maxWidth: null, maxHeight: 1080 }) } });

    await renderPage();

    const maxW = container.querySelector('input[name="maxWidth"]') as HTMLInputElement;
    expect(maxW.value).toBe('1920');

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(maxW, '');
      maxW.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(mockPut).toHaveBeenCalledWith(
      '/webpify/settings',
      expect.objectContaining({ maxWidth: null, maxHeight: 1080 }),
    );
  });

  it('selects metadata mode and hints that EXIF/GPS is always removed', async () => {
    mockGet.mockResolvedValueOnce({ data: { data: makeView() } });
    mockPut.mockResolvedValueOnce({ data: { data: makeView({ metadata: 'keep-icc' }) } });

    await renderPage();

    const select = container.querySelector('select[name="metadata"]') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.value).toBe('strip');
    expect(container.textContent).toMatch(/EXIF.*GPS.*always removed/i);

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(select, 'keep-icc');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(mockPut).toHaveBeenCalledWith(
      '/webpify/settings',
      expect.objectContaining({ metadata: 'keep-icc' }),
    );
  });

  it('toggles lossless for PNG, hints that quality is ignored for PNG, and hides effort', async () => {
    mockGet.mockResolvedValueOnce({ data: { data: makeView() } });
    mockPut.mockResolvedValueOnce({ data: { data: makeView({ lossless: true }) } });

    await renderPage();

    const toggle = container.querySelector('input[name="lossless"]') as HTMLInputElement;
    expect(toggle).not.toBeNull();
    expect(toggle.checked).toBe(false);
    expect(container.textContent).toMatch(/png.*only/i);
    expect(container.textContent).toMatch(/quality.*ignored/i);
    expect(container.textContent).not.toMatch(/effort/i);

    await act(async () => {
      toggle.click();
    });

    const saveBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(mockPut).toHaveBeenCalledWith(
      '/webpify/settings',
      expect.objectContaining({ lossless: true }),
    );
  });
});
