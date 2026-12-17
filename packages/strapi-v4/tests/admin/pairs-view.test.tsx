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
let mockCanDelete = true;

vi.mock('@strapi/helper-plugin', () => ({
  useFetchClient: () => ({ get: mockGet, post: mockPost }),
  useNotification: () => mockNotify,
  useRBAC: (perms: Record<string, unknown> = {}) => ({
    allowedActions: {
      canConvert: 'convert' in perms ? mockCanConvert : false,
      canDelete: 'delete' in perms ? mockCanDelete : false,
    },
  }),
}));

vi.mock('@strapi/design-system', () => {
  const mk =
    (tag: string) =>
    ({ children, ...props }: any) =>
      React.createElement(tag, props, children);
  return {
    Badge: ({ children }: any) => React.createElement('span', { 'data-badge': 'true' }, children),
    Box: ({ children, role }: any) => React.createElement('div', { role }, children),
    Button: ({ children, onClick, disabled, variant }: any) =>
      React.createElement('button', { type: 'button', onClick, disabled, 'data-variant': variant }, children),
    Checkbox: ({ checked, onValueChange, disabled, 'aria-label': ariaLabel }: any) =>
      React.createElement('input', {
        type: 'checkbox',
        'aria-label': ariaLabel,
        checked: Boolean(checked),
        disabled: Boolean(disabled),
        onChange: (e: any) => onValueChange?.(e.target.checked),
      }),
    Flex: ({ children }: any) => React.createElement('div', null, children),
    ModalLayout: ({ children }: any) => React.createElement('div', { role: 'dialog' }, children),
    ModalHeader: ({ children }: any) => React.createElement('div', null, children),
    ModalBody: ({ children }: any) => React.createElement('div', null, children),
    ModalFooter: ({ startActions, endActions }: any) =>
      React.createElement('div', null, startActions, endActions),
    Table: ({ children }: any) => React.createElement('table', null, children),
    Thead: mk('thead'),
    Tbody: mk('tbody'),
    Tr: mk('tr'),
    Th: mk('th'),
    Td: mk('td'),
    Typography: ({ children }: any) => React.createElement('span', null, children),
  };
});

import PairsView from '../../admin/src/components/PairsView';

const messages = Object.fromEntries(Object.entries(en).map(([k, v]) => [getTrad(k), v]));

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const makePair = (overrides: Record<string, any> = {}) => ({
  id: 1,
  originalId: 10,
  webpId: 20,
  jobId: 1,
  originalBytes: 100_000,
  webpBytes: 40_000,
  original: {
    id: 10,
    name: 'hero.png',
    ext: '.png',
    mime: 'image/png',
    size: 100,
    url: '/uploads/hero.png',
    usages: { media: 0, text: 0, total: 0 },
  },
  webp: {
    id: 20,
    name: 'hero.webp',
    ext: '.webp',
    mime: 'image/webp',
    size: 40,
    url: '/uploads/hero.webp',
    usages: { media: 1, text: 1, total: 2 },
  },
  stillInUse: false,
  deleteWarning: null,
  ...overrides,
});

describe('PairsView (admin jsdom)', () => {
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
    mockCanDelete = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const renderView = async () => {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={messages}>
          <PairsView />
        </IntlProvider>,
      );
    });
    await flush();
  };

  const buttonByText = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

  it('shows deleteWarning text in the confirmation modal when present and posts selected fileIds on confirm', async () => {
    const pairWithWarning = makePair({ deleteWarning: 'Frontend build not taken yet!' });
    mockGet.mockResolvedValue({ data: { data: [pairWithWarning], pagination: { page: 1, pageSize: 20, total: 1, pageCount: 1 } } });
    mockPost.mockResolvedValue({ data: { data: { deleted: [10] } } });

    await renderView();

    const origCheckbox = container.querySelector<HTMLInputElement>('input[aria-label="hero.png"]')!;
    const webpCheckbox = container.querySelector<HTMLInputElement>('input[aria-label="hero.webp"]')!;
    expect(origCheckbox.disabled).toBe(false);
    expect(webpCheckbox.disabled).toBe(true); // in use

    await act(async () => {
      origCheckbox.click();
    });
    await act(async () => {
      buttonByText('Delete selected')!.click();
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    const alert = dialog!.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Frontend build not taken yet!');

    await act(async () => {
      buttonByText('Delete')!.click();
    });
    await flush();
    expect(mockPost).toHaveBeenCalledWith('/webpify/pairs/delete', { fileIds: [10] });
  });

  it('omits warning in the delete confirmation modal when deleteWarning is absent', async () => {
    mockGet.mockResolvedValue({ data: { data: [makePair({ deleteWarning: null })], pagination: { page: 1, pageSize: 20, total: 1, pageCount: 1 } } });
    await renderView();

    await act(async () => {
      container.querySelector<HTMLInputElement>('input[aria-label="hero.png"]')!.click();
    });
    await act(async () => {
      buttonByText('Delete selected')!.click();
    });

    const dialogNoWarn = container.querySelector('[role="dialog"]');
    expect(dialogNoWarn).toBeTruthy();
    expect(dialogNoWarn!.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows "Still in use" badge and "Re-migrate" action when Original has usages again', async () => {
    const pair = makePair({
      stillInUse: true,
      original: {
        id: 10,
        name: 'hero.png',
        ext: '.png',
        mime: 'image/png',
        size: 100,
        url: '/uploads/hero.png',
        usages: { media: 1, text: 0, total: 1 },
      },
    });
    mockGet.mockResolvedValue({ data: { data: [pair], pagination: { page: 1, pageSize: 20, total: 1, pageCount: 1 } } });
    mockPost.mockResolvedValue({ data: { data: { direction: 'forward', entries: [] } } });

    await renderView();

    expect(container.textContent).toContain('Still in use');
    const remigBtn = buttonByText('Re-migrate');
    expect(remigBtn).toBeTruthy();

    await act(async () => {
      remigBtn!.click();
    });
    await flush();
    expect(mockPost).toHaveBeenCalledWith('/webpify/pairs/1/remigrate', {});
  });

  it('triggers revert when clicking Revert', async () => {
    mockGet.mockResolvedValue({ data: { data: [makePair()], pagination: { page: 1, pageSize: 20, total: 1, pageCount: 1 } } });
    mockPost.mockResolvedValue({ data: { data: { direction: 'revert', entries: [] } } });

    await renderView();

    const revertBtn = buttonByText('Revert');
    expect(revertBtn).toBeTruthy();

    await act(async () => {
      revertBtn!.click();
    });
    await flush();
    expect(mockPost).toHaveBeenCalledWith('/webpify/pairs/1/revert', {});
  });

  it('disables delete actions without delete permission while keeping Revert and Re-migrate enabled with convert', async () => {
    mockCanConvert = true;
    mockCanDelete = false;
    const pair = makePair({ stillInUse: true });
    mockGet.mockResolvedValue({ data: { data: [pair], pagination: { page: 1, pageSize: 20, total: 1, pageCount: 1 } } });

    await renderView();

    const origCheckbox = container.querySelector<HTMLInputElement>('input[aria-label="hero.png"]');
    expect(origCheckbox).toBeTruthy();
    expect(origCheckbox!.disabled).toBe(true);

    const deleteBtn = buttonByText('Delete selected');
    expect(deleteBtn).toBeTruthy();
    expect(deleteBtn!.disabled).toBe(true);

    const revertBtn = buttonByText('Revert');
    expect(revertBtn).toBeTruthy();
    expect(revertBtn!.disabled).toBe(false);

    const remigBtn = buttonByText('Re-migrate');
    expect(remigBtn).toBeTruthy();
    expect(remigBtn!.disabled).toBe(false);
  });
});
