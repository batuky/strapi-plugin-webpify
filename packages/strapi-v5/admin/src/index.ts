import { PERMISSIONS, PLUGIN_ID, getTranslation } from './pluginId';
import { messagesFor } from './translations';

export default {
  register(app: any) {
    // Later tickets add the upload-modal extension and the bulk-convert tab here.
    app.addSettingsLink('global', {
      id: `${PLUGIN_ID}-settings`,
      intlLabel: { id: getTranslation('settings.link'), defaultMessage: 'Webpify' },
      to: PLUGIN_ID,
      permissions: PERMISSIONS.settings,
      Component: () => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
    });
  },
  bootstrap() {},
  async registerTrads({ locales }: { locales: string[] }) {
    return locales.map((locale) => ({ locale, data: messagesFor(locale) }));
  },
};
