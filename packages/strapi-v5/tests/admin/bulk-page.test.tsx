// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IntlProvider } from 'react-intl';
import { DesignSystemProvider } from '@strapi/design-system';
import { BulkConversion, type BulkApi } from '../../admin/src/components/BulkConversion';
import { messagesFor } from '../../admin/src/translations';

const sampleCandidates = [
  { id: 1, name: 'hero.png', mime: 'image/png', size: 120.5, url: '/uploads/hero.png' },
  { id: 2, name: 'photo.jpg', mime: 'image/jpeg', size: 80.2, url: '/uploads/photo.jpg' },
];

function makeApi(overrides: Partial<BulkApi> = {}): BulkApi {
  return {
    candidates: vi.fn().mockResolvedValue({
      data: sampleCandidates,
      meta: { pagination: { page: 1, pageCount: 1, total: 2 } },
    }),
    start: vi.fn().mockResolvedValue({
      id: 7,
      status: 'running',
      counts: { total: 2, pending: 1, done: 1, skipped: 0, failed: 0 },
      items: [],
    }),
    job: vi.fn().mockResolvedValue({
      id: 7,
      status: 'completed',
      counts: { total: 2, pending: 0, done: 2, skipped: 0, failed: 0 },
      items: [],
    }),
    ...overrides,
  };
}

function renderBulk(api: BulkApi, opts: { canConvert?: boolean; locale?: 'en' | 'tr' } = {}) {
  const locale = opts.locale ?? 'en';
  render(
    <IntlProvider locale={locale} messages={messagesFor(locale)}>
      <DesignSystemProvider>
        <BulkConversion api={api} canConvert={opts.canConvert ?? true} pollMs={10} />
      </DesignSystemProvider>
    </IntlProvider>,
  );
}

afterEach(cleanup);

describe('BulkConversion', () => {
  it('lists candidates and starts a job for all matching items', async () => {
    const api = makeApi();
    renderBulk(api);
    await waitFor(() => expect(screen.getByText('hero.png')).toBeTruthy());
    expect(screen.getByText('photo.jpg')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /select all/i }));
    fireEvent.click(screen.getByRole('button', { name: /convert to webp/i }));

    await waitFor(() => expect(api.start).toHaveBeenCalledWith({ all: true, filter: { folder: undefined, mime: undefined, minSize: undefined, maxSize: undefined } }));
    await waitFor(() => expect(screen.getByText(/completed: 2 converted/i)).toBeTruthy());
  });

  it('disables starting a job when the user lacks the convert permission', async () => {
    const api = makeApi();
    renderBulk(api, { canConvert: false });
    await waitFor(() => expect(screen.getByText('hero.png')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /select all/i }));
    expect((screen.getByRole('button', { name: /convert to webp/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders Turkish labels', async () => {
    const api = makeApi();
    renderBulk(api, { locale: 'tr' });
    await waitFor(() => expect(screen.getByText('hero.png')).toBeTruthy());
    expect(screen.getByRole('button', { name: /webp'ye çevir/i })).toBeTruthy();
  });
});
