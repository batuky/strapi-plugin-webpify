// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IntlProvider } from 'react-intl';
import { DesignSystemProvider } from '@strapi/design-system';
import { PairsView, type PairItem, type PairsApi } from '../../admin/src/components/PairsView';
import { messagesFor } from '../../admin/src/translations';

const samplePairs: PairItem[] = [
  {
    id: 1,
    original: { id: 10, name: 'hero.png', mime: 'image/png', size: 120.5, url: '/uploads/hero.png', usageCount: 0 },
    webp: { id: 11, name: 'hero.webp', mime: 'image/webp', size: 42.1, url: '/uploads/hero.webp', usageCount: 2 },
    originalStillInUse: false,
    deleteWarning: 'Frontend build has not run yet',
  },
  {
    id: 2,
    original: { id: 20, name: 'banner.jpg', mime: 'image/jpeg', size: 95.0, url: '/uploads/banner.jpg', usageCount: 1 },
    webp: { id: 21, name: 'banner.webp', mime: 'image/webp', size: 30.0, url: '/uploads/banner.webp', usageCount: 0 },
    originalStillInUse: true,
    deleteWarning: null,
  },
];

function makeApi(pairs: PairItem[] = samplePairs, overrides: Partial<PairsApi> = {}): PairsApi {
  return {
    list: vi.fn().mockResolvedValue({
      data: pairs,
      meta: { pagination: { page: 1, pageCount: 1, total: pairs.length } },
    }),
    deleteFiles: vi.fn().mockResolvedValue(undefined),
    revert: vi.fn().mockResolvedValue(undefined),
    remigrate: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function renderPairs(api: PairsApi, opts: { canConvert?: boolean; canDelete?: boolean; locale?: 'en' | 'tr' } = {}) {
  const locale = opts.locale ?? 'en';
  render(
    <IntlProvider locale={locale} messages={messagesFor(locale)}>
      <DesignSystemProvider>
        <PairsView api={api} canConvert={opts.canConvert ?? true} canDelete={opts.canDelete ?? true} />
      </DesignSystemProvider>
    </IntlProvider>,
  );
}

afterEach(cleanup);

describe('PairsView', () => {
  it('lists pairs with sizes and usage counts, and shows deleteWarning + Content History warning when deleting an Original', async () => {
    const api = makeApi();
    renderPairs(api);

    await waitFor(() => expect(screen.getByText('hero.png')).toBeTruthy());
    expect(screen.getByText('hero.webp')).toBeTruthy();
    expect(screen.getByText('120.5 KB')).toBeTruthy();
    expect(screen.getByText('42.1 KB')).toBeTruthy();

    // Select unused Original hero.png (in-use files have disabled checkboxes).
    const heroOrigCheckbox = screen.getByRole('checkbox', { name: 'hero.png' }) as HTMLInputElement;
    const heroWebpCheckbox = screen.getByRole('checkbox', { name: 'hero.webp' }) as HTMLInputElement;
    expect(heroOrigCheckbox.disabled).toBe(false);
    expect(heroWebpCheckbox.disabled).toBe(true);

    fireEvent.click(heroOrigCheckbox);
    fireEvent.click(screen.getByRole('button', { name: /delete selected/i }));

    // Confirmation modal shows BOTH the deleteWarning hook text AND the v5 Content History warning.
    await waitFor(() => expect(screen.getByText('Frontend build has not run yet')).toBeTruthy());
    expect(screen.getByText(/content history/i)).toBeTruthy();

    // Non-blocking: confirming deletes the file.
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(api.deleteFiles).toHaveBeenCalledWith([10]));
  });

  it('omits deleteWarning and Content History warning when deleting a WebP copy whose pair has no deleteWarning', async () => {
    const api = makeApi();
    renderPairs(api);

    await waitFor(() => expect(screen.getByText('banner.webp')).toBeTruthy());
    fireEvent.click(screen.getByRole('checkbox', { name: 'banner.webp' }));
    fireEvent.click(screen.getByRole('button', { name: /delete selected/i }));

    await waitFor(() => expect(screen.getByRole('button', { name: /^delete$/i })).toBeTruthy());
    expect(screen.queryByTestId('delete-warning')).toBeNull();
    expect(screen.queryByTestId('content-history-warning')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(api.deleteFiles).toHaveBeenCalledWith([21]));
  });

  it('shows still-in-use badge and offers Re-migrate and Revert actions', async () => {
    const api = makeApi();
    renderPairs(api);

    await waitFor(() => expect(screen.getByText(/still in use/i)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /re-migrate/i }));
    await waitFor(() => expect(api.remigrate).toHaveBeenCalledWith(2));

    const revertButtons = screen.getAllByRole('button', { name: /^revert$/i });
    fireEvent.click(revertButtons[0]!);
    await waitFor(() => expect(api.revert).toHaveBeenCalledWith(1));
  });

  it('renders Turkish labels and disables actions without convert permission', async () => {
    const api = makeApi();
    renderPairs(api, { locale: 'tr', canConvert: false });

    await waitFor(() => expect(screen.getByText(/hâlâ kullanımda/i)).toBeTruthy());
    expect((screen.getByRole('button', { name: /tekrar taşı/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getAllByRole('button', { name: /geri al/i })[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it('disables delete actions without delete permission while keeping Revert and Re-migrate enabled with convert', async () => {
    const api = makeApi();
    renderPairs(api, { canConvert: true, canDelete: false });

    await waitFor(() => expect(screen.getByText('hero.png')).toBeTruthy());

    expect((screen.getByRole('checkbox', { name: 'hero.png' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'banner.webp' }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /delete selected/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /re-migrate/i }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getAllByRole('button', { name: /^revert$/i })[0] as HTMLButtonElement).disabled).toBe(false);
  });
});
