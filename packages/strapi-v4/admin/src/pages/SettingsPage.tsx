import React, { useCallback, useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  Box,
  Button,
  ContentLayout,
  Flex,
  HeaderLayout,
  Main,
  NumberInput,
  SingleSelect,
  SingleSelectOption,
  TextInput,
  ToggleInput,
  Typography,
} from '@strapi/design-system';
import { CheckPagePermissions, useFetchClient, useNotification } from '@strapi/helper-plugin';
import { PERMISSIONS, getTrad } from '../pluginId';

type MetadataMode = 'strip' | 'keep-icc';

interface Settings {
  convertOnUpload: boolean;
  quality: number;
  lossless: boolean;
  excludedFolders: Array<number | string>;
  keepIfLarger: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
}
interface View {
  settings: Settings;
  defaults: Settings;
  overridden: boolean;
}

const parseFolders = (text: string): Array<number | string> =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));

const Page = () => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTrad(id) });
  const toggleNotification = useNotification();
  const { get, put, del } = useFetchClient();
  const [view, setView] = useState<View | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [foldersText, setFoldersText] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = useCallback((next: View) => {
    setView(next);
    setForm(next.settings);
    setFoldersText(next.settings.excludedFolders.join(', '));
  }, []);

  const notify = (type: 'success' | 'warning', id: string) =>
    toggleNotification({ type, message: { id: getTrad(id), defaultMessage: id } });

  useEffect(() => {
    get('/webpify/settings')
      .then((res: any) => apply(res.data.data))
      .catch(() => notify('warning', 'settings.error'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (action: () => Promise<any>, okMessage: string) => {
    setBusy(true);
    try {
      const res = await action();
      apply(res.data.data);
      notify('success', okMessage);
    } catch {
      notify('warning', 'settings.error');
    } finally {
      setBusy(false);
    }
  };

  if (!view || !form) return <Main aria-busy="true" />;

  return (
    <Main>
      <HeaderLayout
        title={t('settings.title')}
        subtitle={t('settings.subtitle')}
        primaryAction={
          <Button
            loading={busy}
            onClick={() => run(() => put('/webpify/settings', { ...form, excludedFolders: parseFolders(foldersText) }), 'settings.saved')}
          >
            {t('settings.save')}
          </Button>
        }
        secondaryAction={
          <Button variant="tertiary" disabled={busy || !view.overridden} onClick={() => run(() => del('/webpify/settings'), 'settings.resetDone')}>
            {t('settings.reset')}
          </Button>
        }
      />
      <ContentLayout>
        <Box background="neutral0" hasRadius shadow="filterShadow" padding={6}>
          <Flex direction="column" alignItems="stretch" gap={6}>
            {view.overridden && <Typography textColor="neutral600">{t('settings.overridden')}</Typography>}
            <ToggleInput
              name="convertOnUpload"
              label={t('settings.convertOnUpload.label')}
              hint={t('settings.convertOnUpload.hint')}
              onLabel={t('settings.on')}
              offLabel={t('settings.off')}
              checked={form.convertOnUpload}
              onChange={(e: any) => setForm({ ...form, convertOnUpload: e.target.checked })}
            />
            <NumberInput
              name="quality"
              label={t('settings.quality.label')}
              hint={t('settings.quality.hint')}
              value={form.quality}
              onValueChange={(value: number | undefined) => setForm({ ...form, quality: value ?? form.quality })}
            />
            <ToggleInput
              name="lossless"
              label={t('settings.lossless.label')}
              hint={t('settings.lossless.hint')}
              onLabel={t('settings.on')}
              offLabel={t('settings.off')}
              checked={form.lossless}
              onChange={(e: any) => setForm({ ...form, lossless: e.target.checked })}
            />
            <TextInput
              name="excludedFolders"
              label={t('settings.excludedFolders.label')}
              hint={t('settings.excludedFolders.hint')}
              value={foldersText}
              onChange={(e: any) => setFoldersText(e.target.value)}
            />
            <ToggleInput
              name="keepIfLarger"
              label={t('settings.keepIfLarger.label')}
              hint={t('settings.keepIfLarger.hint')}
              onLabel={t('settings.on')}
              offLabel={t('settings.off')}
              checked={form.keepIfLarger}
              onChange={(e: any) => setForm({ ...form, keepIfLarger: e.target.checked })}
            />
            <SingleSelect
              name="metadata"
              label={t('settings.metadata.label')}
              hint={t('settings.metadata.hint')}
              value={form.metadata}
              onChange={(value: string) => setForm({ ...form, metadata: value as MetadataMode })}
            >
              <SingleSelectOption value="strip">{t('settings.metadata.strip')}</SingleSelectOption>
              <SingleSelectOption value="keep-icc">{t('settings.metadata.keepIcc')}</SingleSelectOption>
            </SingleSelect>
            <Flex direction="column" alignItems="stretch" gap={2}>
              <Flex gap={4}>
                <Box flex="1">
                  <NumberInput
                    name="maxWidth"
                    label={t('settings.maxWidth.label')}
                    value={form.maxWidth ?? undefined}
                    onValueChange={(value: number | undefined) => setForm({ ...form, maxWidth: value ?? null })}
                  />
                </Box>
                <Box flex="1">
                  <NumberInput
                    name="maxHeight"
                    label={t('settings.maxHeight.label')}
                    value={form.maxHeight ?? undefined}
                    onValueChange={(value: number | undefined) => setForm({ ...form, maxHeight: value ?? null })}
                  />
                </Box>
              </Flex>
              <Typography variant="pi" textColor="neutral600">
                {t('settings.maxDimensions.hint')}
              </Typography>
            </Flex>
          </Flex>
        </Box>
      </ContentLayout>
    </Main>
  );
};

const SettingsPage = () => (
  <CheckPagePermissions permissions={PERMISSIONS.settings}>
    <Page />
  </CheckPagePermissions>
);

export default SettingsPage;
