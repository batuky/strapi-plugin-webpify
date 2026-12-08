import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import { Layouts, Page, useFetchClient, useRBAC } from '@strapi/strapi/admin';
import { BulkConversion, type BulkApi } from '../components/BulkConversion';
import { PERMISSIONS, PLUGIN_ID, getTranslation } from '../pluginId';

const BASE = `/${PLUGIN_ID}`;

export function BulkPage() {
  const { formatMessage } = useIntl();
  const { get, post } = useFetchClient();
  const { allowedActions } = useRBAC({ canConvert: PERMISSIONS.convert });
  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  const api = useMemo<BulkApi>(
    () => ({
      async candidates(query) {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, String(v));
        return (await get(`${BASE}/candidates?${params}`)).data;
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

  return (
    <Page.Protect permissions={PERMISSIONS.read}>
      <Page.Main>
        <Page.Title>{t('bulk.title')}</Page.Title>
        <Layouts.Header title={t('bulk.title')} subtitle={t('bulk.subtitle')} />
        <Layouts.Content>
          <BulkConversion api={api} canConvert={allowedActions.canConvert} />
        </Layouts.Content>
      </Page.Main>
    </Page.Protect>
  );
}
