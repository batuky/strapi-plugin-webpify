import { Images } from '@strapi/icons';
import { PERMISSIONS, PLUGIN_ID, getTranslation } from './pluginId';
import { messagesFor } from './translations';
import { attachUploadModal, type UploadDefaults } from './upload-modal/attach';

const adminLocale = (): string => {
  try {
    return localStorage.getItem('strapi-admin-language') || document.documentElement.lang || 'en';
  } catch {
    return 'en';
  }
};

async function loadDefaults(): Promise<UploadDefaults> {
  const { getFetchClient } = await import('@strapi/strapi/admin');
  const res: any = await getFetchClient().get(`/${PLUGIN_ID}/settings`);
  const s = res.data.data.settings;
  return {
    convertOnUpload: !!s.convertOnUpload,
    quality: Number(s.quality),
    excludedFolders: (s.excludedFolders ?? []).map(String),
  };
}

export default {
  register(app: any) {
    app.addMenuLink({
      to: `plugins/${PLUGIN_ID}`,
      icon: Images,
      intlLabel: { id: getTranslation('bulk.menu'), defaultMessage: 'Bulk conversion' },
      permissions: PERMISSIONS.read,
      Component: () => import('./pages/BulkPage').then((m) => ({ default: m.BulkPage })),
    });
    app.addSettingsLink('global', {
      id: `${PLUGIN_ID}-settings`,
      intlLabel: { id: getTranslation('settings.link'), defaultMessage: 'Webpify' },
      to: PLUGIN_ID,
      permissions: PERMISSIONS.settings,
      Component: () => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
    });
    app.registerPlugin?.({ id: PLUGIN_ID, name: PLUGIN_ID });
  },
  bootstrap() {
    // Variant A strip/badges in the legacy upload modal; the new Media Library gets no UI (ADR 0004).
    try {
      if (typeof document !== 'undefined') attachUploadModal({ locale: adminLocale(), loadDefaults });
    } catch {
      /* the plugin must never break the admin */
    }
  },
  async registerTrads({ locales }: { locales: string[] }) {
    return locales.map((locale) => ({ locale, data: messagesFor(locale) }));
  },
};
