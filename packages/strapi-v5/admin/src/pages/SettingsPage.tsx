import { useCallback, useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import { Layouts, Page, useFetchClient, useNotification } from '@strapi/strapi/admin';
import { SettingsForm, type EditableSettings, type SettingsView } from '../components/SettingsForm';
import { PLUGIN_ID, getTranslation } from '../pluginId';

const ENDPOINT = `/${PLUGIN_ID}/settings`;

export function SettingsPage() {
  const { formatMessage } = useIntl();
  const { get, put, del } = useFetchClient();
  const { toggleNotification } = useNotification();
  const [view, setView] = useState<SettingsView | null>(null);
  const [failed, setFailed] = useState(false);
  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  const notify = useCallback(
    (type: 'success' | 'danger', id: string) =>
      toggleNotification({ type, message: formatMessage({ id: getTranslation(id) }) }),
    [toggleNotification, formatMessage],
  );

  useEffect(() => {
    get(ENDPOINT)
      .then((res: any) => setView(res.data.data))
      .catch(() => setFailed(true));
  }, [get]);

  const save = async (values: EditableSettings) => {
    try {
      const res: any = await put(ENDPOINT, values);
      setView(res.data.data);
      notify('success', 'settings.saved');
    } catch {
      notify('danger', 'settings.error');
    }
  };

  const reset = async () => {
    try {
      const res: any = await del(ENDPOINT);
      setView(res.data.data);
      notify('success', 'settings.resetDone');
    } catch {
      notify('danger', 'settings.error');
    }
  };

  return (
    <Page.Main>
      <Page.Title>{t('settings.title')}</Page.Title>
      <Layouts.Header title={t('settings.title')} subtitle={t('settings.subtitle')} />
      <Layouts.Content>
        {failed ? <Page.Error /> : !view ? <Page.Loading /> : (
          // key remounts the form when saved/reset values change what is shown.
          <SettingsForm key={JSON.stringify(view.settings)} view={view} onSave={save} onReset={reset} />
        )}
      </Layouts.Content>
    </Page.Main>
  );
}
