import { PluginIcon } from './components/PluginIcon';
import { PERMISSIONS, PLUGIN_ID, getTranslation } from './pluginId';
import { messagesFor } from './translations';
import { attachUploadModal, type FolderInfo, type UploadDefaults } from './upload-modal/attach';

const adminLocale = (): string => {
  try {
    return localStorage.getItem('strapi-admin-language') || document.documentElement.lang || 'en';
  } catch {
    return 'en';
  }
};

async function loadDefaults(): Promise<UploadDefaults> {
  const { getFetchClient } = await import('@strapi/strapi/admin');
  const res: any = await getFetchClient().get(`/${PLUGIN_ID}/upload-defaults`);
  const s = res.data.data;
  return {
    convertOnUpload: !!s.convertOnUpload,
    quality: Number(s.quality),
    excludedFolders: (s.excludedFolders ?? []).map(String),
  };
}

async function loadFolder(id: string): Promise<FolderInfo | null> {
  const { getFetchClient } = await import('@strapi/strapi/admin');
  const res: any = await getFetchClient().get(`/upload/folders/${encodeURIComponent(id)}`);
  return res?.data?.data ?? null;
}

export default {
  register(app: any) {
    app.addMenuLink({
      to: `plugins/${PLUGIN_ID}`,
      icon: PluginIcon,
      intlLabel: { id: getTranslation('bulk.menu'), defaultMessage: 'Webpify' },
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
      if (typeof document !== 'undefined') attachUploadModal({ locale: adminLocale(), loadDefaults, loadFolder });
    } catch {
      /* the plugin must never break the admin */
    }
  },
  async registerTrads({ locales }: { locales: string[] }) {
    return locales.map((locale) => ({ locale, data: messagesFor(locale) }));
  },
};
