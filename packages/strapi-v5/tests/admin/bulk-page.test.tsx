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
    pause: vi.fn().mockResolvedValue({
      id: 7,
      status: 'paused',
      pauseReason: 'user',
      counts: { total: 2, pending: 1, done: 1, skipped: 0, failed: 0 },
      items: [],
    }),
    resume: vi.fn().mockResolvedValue({
      id: 7,
      status: 'running',
      counts: { total: 2, pending: 1, done: 1, skipped: 0, failed: 0 },
      items: [],
    }),
    cancel: vi.fn().mockResolvedValue({
      id: 7,
      status: 'cancelled',
      counts: { total: 2, pending: 1, done: 1, skipped: 0, failed: 0 },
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
    await waitFor(() => expect(screen.getByRole('button', { name: /start conversion/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /start conversion/i }));

    await waitFor(() =>
      expect(api.start).toHaveBeenCalledWith({
        all: true,
        filter: { folder: undefined, mime: undefined, minSize: undefined, maxSize: undefined },
        options: { quality: 80, lossless: false, metadata: 'strip', maxWidth: null, maxHeight: null },
      }),
    );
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

  it('shows remaining count, failure reasons, and pause/resume/cancel controls', async () => {
    const runningJob = {
      id: 7,
      status: 'running',
      counts: { total: 3, pending: 1, done: 1, skipped: 0, failed: 1 },
      items: [
        { fileId: 1, fileName: 'hero.png', status: 'done' },
        { fileId: 2, fileName: 'broken.jpg', status: 'failed', reason: 'disk full' },
        { fileId: 3, fileName: 'next.png', status: 'pending' },
      ],
    };
    const pausedJob = { ...runningJob, status: 'paused', pauseReason: 'user' as const };
    const cancelledJob = { ...runningJob, status: 'cancelled' };
    let current: typeof runningJob | typeof pausedJob | typeof cancelledJob = runningJob;

    const api = makeApi({
      start: vi.fn().mockImplementation(async () => (current = runningJob)),
      job: vi.fn().mockImplementation(async () => current),
      pause: vi.fn().mockImplementation(async () => (current = pausedJob)),
      resume: vi.fn().mockImplementation(async () => (current = runningJob)),
      cancel: vi.fn().mockImplementation(async () => (current = cancelledJob)),
    });

    renderBulk(api);
    await waitFor(() => expect(screen.getByText('hero.png')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /select all/i }));
    fireEvent.click(screen.getByRole('button', { name: /convert to webp/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start conversion/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /start conversion/i }));

    // Shows processed, remaining, skipped, failed counts and the failure reason.
    await waitFor(() => expect(screen.getByText(/1 remaining/i)).toBeTruthy());
    expect(screen.getByText(/broken\.jpg/i)).toBeTruthy();
    expect(screen.getByText(/disk full/i)).toBeTruthy();

    // Pause -> switches to Resume button.
    fireEvent.click(screen.getByRole('button', { name: /^pause$/i }));
    await waitFor(() => expect(api.pause).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.getByRole('button', { name: /^resume$/i })).toBeTruthy());

    // Resume -> calls resume API.
    fireEvent.click(screen.getByRole('button', { name: /^resume$/i }));
    await waitFor(() => expect(api.resume).toHaveBeenCalledWith(7));

    // Cancel -> calls cancel API and shows Cancelled status.
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    await waitFor(() => expect(api.cancel).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.getByText(/cancelled:/i)).toBeTruthy());
  });

  it('loads and follows an active job on mount (reload resilience)', async () => {
    const runningJob = {
      id: 11,
      status: 'running',
      counts: { total: 2, pending: 1, done: 1, skipped: 0, failed: 0 },
      items: [],
    };
    const completedJob = {
      id: 11,
      status: 'completed',
      counts: { total: 2, pending: 0, done: 2, skipped: 0, failed: 0 },
      items: [],
    };
    const api = makeApi({
      jobs: vi.fn().mockResolvedValue([runningJob]),
      job: vi.fn().mockResolvedValue(completedJob),
    });

    renderBulk(api);
    await waitFor(() => expect(api.jobs).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText(/completed: 2 converted/i)).toBeTruthy());
  });

  it('pre-fills the start dialog from settings, sends edited Conversion options, and supports cancel', async () => {
    const api = makeApi({
      defaults: vi.fn().mockResolvedValue({
        quality: 72,
        lossless: true,
        metadata: 'keep-icc',
        maxWidth: 1600,
        maxHeight: 1200,
      }),
    });

    renderBulk(api);
    await waitFor(() => expect(screen.getByText('hero.png')).toBeTruthy());

    // Select one candidate and open start dialog.
    fireEvent.click(screen.getByRole('checkbox', { name: 'hero.png' }));
    fireEvent.click(screen.getByRole('button', { name: /convert to webp/i }));

    await waitFor(() => expect(screen.getByText(/start bulk conversion/i)).toBeTruthy());
    expect(api.defaults).toHaveBeenCalledTimes(1);

    // Pre-filled values from settings.
    const qualityInput = screen.getByLabelText(/^quality$/i) as HTMLInputElement;
    const losslessInput = screen.getByLabelText(/lossless for png/i) as HTMLInputElement;
    const maxWidthInput = screen.getByLabelText(/max width/i) as HTMLInputElement;
    const maxHeightInput = screen.getByLabelText(/max height/i) as HTMLInputElement;
    expect(qualityInput.value).toBe('72');
    expect(losslessInput.checked).toBe(true);
    expect(maxWidthInput.value.replace(/,/g, '')).toBe('1600');
    expect(maxHeightInput.value.replace(/,/g, '')).toBe('1200');

    // Cancel closes the dialog without starting a job.
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(api.start).not.toHaveBeenCalled();

    // Re-open, edit options, and confirm.
    fireEvent.click(screen.getByRole('button', { name: /convert to webp/i }));
    await waitFor(() => expect(screen.getByLabelText(/^quality$/i)).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/^quality$/i), { target: { value: '65' } });
    fireEvent.click(screen.getByLabelText(/lossless for png/i));
    fireEvent.change(screen.getByLabelText(/max width/i), { target: { value: '800' } });
    fireEvent.change(screen.getByLabelText(/max height/i), { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: /start conversion/i }));

    await waitFor(() =>
      expect(api.start).toHaveBeenCalledWith({
        fileIds: [1],
        options: {
          quality: 65,
          lossless: false,
          metadata: 'keep-icc',
          maxWidth: 800,
          maxHeight: null,
        },
      }),
    );
  });
});
