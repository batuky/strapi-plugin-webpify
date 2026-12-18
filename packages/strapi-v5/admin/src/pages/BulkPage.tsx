import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import { Box, Tabs } from '@strapi/design-system';
import { Layouts, Page, useFetchClient, useRBAC } from '@strapi/strapi/admin';
import { BulkConversion, type BulkApi } from '../components/BulkConversion';
import { PairsView, type PairsApi } from '../components/PairsView';
import { PERMISSIONS, PLUGIN_ID, getTranslation } from '../pluginId';

const BASE = `/${PLUGIN_ID}`;

export function BulkPage() {
  const { formatMessage } = useIntl();
  const { get, post } = useFetchClient();
  const { allowedActions } = useRBAC({ canConvert: PERMISSIONS.convert, canDelete: PERMISSIONS.delete });
  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  const bulkApi = useMemo<BulkApi>(
    () => ({
      async candidates(query) {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, String(v));
        return (await get(`${BASE}/candidates?${params}`)).data;
      },
      async jobs() {
        return (await get(`${BASE}/jobs`)).data.data;
      },
      async defaults() {
        return (await get(`${BASE}/upload-defaults`)).data.data;
      },
      async preview(body) {
        return (await post(`${BASE}/preview`, body)).data.data;
      },
      async start(body) {
        return (await post(`${BASE}/jobs`, body)).data.data;
      },
      async job(id) {
        return (await get(`${BASE}/jobs/${id}`)).data.data;
      },
      async pause(id) {
        return (await post(`${BASE}/jobs/${id}/pause`)).data.data;
      },
      async resume(id) {
        return (await post(`${BASE}/jobs/${id}/resume`)).data.data;
      },
      async cancel(id) {
        return (await post(`${BASE}/jobs/${id}/cancel`)).data.data;
      },
    }),
    [get, post],
  );

  const pairsApi = useMemo<PairsApi>(
    () => ({
      async list({ page, pageSize }) {
        return (await get(`${BASE}/pairs?page=${page}&pageSize=${pageSize}`)).data;
      },
      async deleteFiles(fileIds) {
        await post(`${BASE}/pairs/delete`, { fileIds });
      },
      async revert(pairId) {
        await post(`${BASE}/pairs/${pairId}/revert`);
      },
      async remigrate(pairId) {
        await post(`${BASE}/pairs/${pairId}/remigrate`);
      },
    }),
    [get, post],
  );

  return (
    <Page.Protect permissions={PERMISSIONS.read}>
      <Page.Main>
        <Page.Title>{t('bulk.title')}</Page.Title>
        <Layouts.Header title={t('bulk.title')} subtitle={t('bulk.subtitle')} />
        <Layouts.Content>
          <Tabs.Root defaultValue="candidates">
            <Tabs.List>
              <Tabs.Trigger value="candidates">{t('bulk.tab.candidates')}</Tabs.Trigger>
              <Tabs.Trigger value="pairs">{t('bulk.tab.pairs')}</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content value="candidates">
              <Box paddingTop={4}>
                <BulkConversion api={bulkApi} canConvert={allowedActions.canConvert} />
              </Box>
            </Tabs.Content>
            <Tabs.Content value="pairs">
              <Box paddingTop={4}>
                <PairsView api={pairsApi} canConvert={allowedActions.canConvert} canDelete={allowedActions.canDelete} />
              </Box>
            </Tabs.Content>
          </Tabs.Root>
        </Layouts.Content>
      </Page.Main>
    </Page.Protect>
  );
}
