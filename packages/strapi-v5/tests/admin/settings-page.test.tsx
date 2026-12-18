// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IntlProvider } from 'react-intl';
import { DesignSystemProvider } from '@strapi/design-system';
import { SettingsForm } from '../../admin/src/components/SettingsForm';
import admin from '../../admin/src/index';
import { messagesFor } from '../../admin/src/translations';
import en from '../../admin/src/translations/en.json';
import tr from '../../admin/src/translations/tr.json';

if (typeof globalThis.IntersectionObserver === 'undefined') {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

const view = {
  settings: {
    convertOnUpload: true,
    quality: 60,
    lossless: false,
    excludedFolders: ['Logos'],
    keepIfLarger: false,
    metadata: 'strip' as 'strip' | 'keep-icc',
    maxWidth: null as number | null,
    maxHeight: null as number | null,
  },
  defaults: {
    convertOnUpload: true,
    quality: 60,
    lossless: false,
    excludedFolders: ['Logos'],
    keepIfLarger: false,
    metadata: 'strip' as 'strip' | 'keep-icc',
    maxWidth: null as number | null,
    maxHeight: null as number | null,
  },
  overridden: [] as string[],
};

function renderForm(props: Partial<React.ComponentProps<typeof SettingsForm>> = {}, locale: 'en' | 'tr' = 'en') {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onReset = vi.fn().mockResolvedValue(undefined);
  render(
    <IntlProvider locale={locale} messages={messagesFor(locale)}>
      <DesignSystemProvider>
        <SettingsForm view={view} onSave={onSave} onReset={onReset} {...props} />
      </DesignSystemProvider>
    </IntlProvider>,
  );
  return { onSave, onReset };
}

afterEach(cleanup);

describe('settings form', () => {
  it('opens with the config values and shows no ops limits', () => {
    renderForm();
    expect((screen.getByLabelText(/quality/i) as HTMLInputElement).value).toBe('60');
    expect((screen.getByLabelText(/excluded folders/i) as HTMLInputElement).value).toBe('Logos');
    expect(document.body.textContent).not.toMatch(/maxSync|heap|concurrency|delay|effort/i);
  });

  it('saves only what the user edited', async () => {
    const { onSave } = renderForm();
    fireEvent.change(screen.getByLabelText(/quality/i), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toMatchObject({ quality: 35, excludedFolders: ['Logos'] });
  });

  it('offers "reset to default" only when a saved value overrides config', () => {
    renderForm();
    expect(screen.queryByRole('button', { name: /reset to default/i })).toBeNull();
    cleanup();
    const { onReset } = renderForm({ view: { ...view, overridden: ['quality'] } });
    fireEvent.click(screen.getByRole('button', { name: /reset to default/i }));
    expect(onReset).toHaveBeenCalled();
  });

  it('renders Turkish labels', () => {
    renderForm({}, 'tr');
    expect(screen.getByRole('button', { name: /kaydet/i })).toBeTruthy();
  });

  it('edits maxWidth and maxHeight and warns that upload-time resizing is permanent', async () => {
    const { onSave } = renderForm();
    const maxW = screen.getByLabelText(/max width/i) as HTMLInputElement;
    const maxH = screen.getByLabelText(/max height/i) as HTMLInputElement;
    expect(maxW.value).toBe('');
    expect(maxH.value).toBe('');
    expect(document.body.textContent).toMatch(/permanent/i);

    fireEvent.change(maxW, { target: { value: '1920' } });
    fireEvent.change(maxH, { target: { value: '1080' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toMatchObject({ maxWidth: 1920, maxHeight: 1080 });
  });

  it('allows clearing maxWidth / maxHeight back to null', async () => {
    const { onSave } = renderForm({
      view: {
        ...view,
        settings: { ...view.settings, maxWidth: 1920, maxHeight: 1080 },
      },
    });
    const maxW = screen.getByLabelText(/max width/i) as HTMLInputElement;
    expect(maxW.value.replace(/,/g, '')).toBe('1920');
    fireEvent.change(maxW, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toMatchObject({ maxWidth: null, maxHeight: 1080 });
  });

  it('selects metadata mode and hints that EXIF/GPS is always removed', async () => {
    const { onSave } = renderForm();
    expect(document.body.textContent).toMatch(/EXIF.*GPS.*always removed/i);

    const trigger = screen.getByRole('combobox', { name: /metadata/i });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const keepIccOption = await screen.findByRole('option', { name: /keep icc/i });
    fireEvent.pointerUp(keepIccOption);

    fireEvent.click(await screen.findByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toMatchObject({ metadata: 'keep-icc' });
  });

  it('toggles lossless for PNG and hints that quality is ignored for PNG while on', async () => {
    const { onSave } = renderForm();
    const toggle = screen.getByLabelText(/lossless/i) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(document.body.textContent).toMatch(/png.*only/i);
    expect(document.body.textContent).toMatch(/quality.*ignored/i);

    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toMatchObject({ lossless: true });
  });
});

describe('plugin registration', () => {
  it('adds a settings link and a bulk conversion menu link guarded by permissions', () => {
    const addSettingsLink = vi.fn();
    const addMenuLink = vi.fn();
    const registerPlugin = vi.fn();
    admin.register({ addSettingsLink, addMenuLink, registerPlugin } as never);
    expect(addSettingsLink).toHaveBeenCalledTimes(1);
    const [section, link] = addSettingsLink.mock.calls[0]!;
    expect(section).toBe('global');
    expect(link.permissions).toEqual([{ action: 'plugin::webpify.settings', subject: null }]);

    expect(addMenuLink).toHaveBeenCalledTimes(1);
    const [menu] = addMenuLink.mock.calls[0]!;
    expect(menu.to).toBe('plugins/webpify');
    expect(menu.permissions).toEqual([{ action: 'plugin::webpify.read', subject: null }]);
    expect(registerPlugin).toHaveBeenCalledWith({ id: 'webpify', name: 'webpify' });
  });

  it('ships en and tr with identical keys, prefixed per locale', async () => {
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
    const trads = await admin.registerTrads({ locales: ['en', 'tr', 'de'] });
    expect(trads.map((t: { locale: string }) => t.locale)).toEqual(['en', 'tr', 'de']);
    expect(Object.keys(trads[0].data).every((k) => k.startsWith('webpify.'))).toBe(true);
    expect(trads[2].data).toEqual({});
  });
});
