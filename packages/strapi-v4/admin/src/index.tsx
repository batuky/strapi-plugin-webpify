import { PERMISSIONS, PLUGIN_ID, getTrad } from './pluginId';
import { PluginIcon } from './components/PluginIcon';
import { installUploadModalInAdmin } from './upload-modal/browser';
import en from './translations/en.json';
import tr from './translations/tr.json';

const translations: Record<string, Record<string, string>> = { en, tr };

const prefix = (data: Record<string, string>) =>
  Object.fromEntries(Object.entries(data).map(([k, v]) => [getTrad(k), v]));

/**
 * Admin entry. Later tickets extend `bootstrap` (upload-modal extension, bulk
 * conversion tab) and `PERMISSIONS`; keep new pages under ./pages.
 */
export default {
  register(app: any) {
    app.addMenuLink({
      to: `/plugins/${PLUGIN_ID}`,
      icon: PluginIcon,
      intlLabel: { id: getTrad('bulk.menu'), defaultMessage: 'Webpify' },
      Component: () => import('./pages/BulkPage'),
      permissions: PERMISSIONS.read,
    });
    app.registerPlugin({ id: PLUGIN_ID, name: PLUGIN_ID, isReady: true });
  },
  bootstrap(app: any) {
    installUploadModalInAdmin();
    app.addSettingsLink('global', {
      id: `${PLUGIN_ID}-settings`,
      intlLabel: { id: getTrad('settings.name'), defaultMessage: 'Webpify' },
      to: `/settings/${PLUGIN_ID}`,
      Component: () => import('./pages/SettingsPage'),
      permissions: PERMISSIONS.settings,
    });
  },
  async registerTrads({ locales }: { locales: string[] }) {
    return locales.map((locale) => ({
      data: prefix(translations[locale] ?? {}),
      locale,
    }));
  },
};
