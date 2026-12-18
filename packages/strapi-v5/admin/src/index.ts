import { PluginIcon } from './components/PluginIcon';
import {
  buildPreviewFormData,
  type ComparisonOptions,
  type ComparisonPreviewResult,
} from './components/comparison-dialog';
import { PERMISSIONS, PLUGIN_ID, getTranslation } from './pluginId';
import { messagesFor } from './translations';
import {
  attachUploadModal,
  type FolderInfo,
  type UploadDefaults,
  type UploadModalHandle,
} from './upload-modal/attach';

const NEW_MEDIA_LIBRARY_COMPONENTS = [
  'future-global::upload-progress',
  'media-library-file-drop-zone',
] as const;

let registeredComponents: Record<string, unknown> | undefined;
let uploadModalHandle: UploadModalHandle | undefined;

function hasNewMediaLibrary(components: Record<string, unknown> | undefined): boolean {
  if (!components) return false;
  return NEW_MEDIA_LIBRARY_COMPONENTS.some((name) => Boolean(components[name]));
}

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
    lossless: !!s.lossless,
    metadata: s.metadata === 'keep-icc' ? 'keep-icc' : 'strip',
    maxWidth: typeof s.maxWidth === 'number' && Number.isInteger(s.maxWidth) && s.maxWidth >= 1 ? s.maxWidth : null,
    maxHeight:
      typeof s.maxHeight === 'number' && Number.isInteger(s.maxHeight) && s.maxHeight >= 1 ? s.maxHeight : null,
    excludedFolders: (s.excludedFolders ?? []).map(String),
  };
}

async function loadFolder(id: string): Promise<FolderInfo | null> {
  const { getFetchClient } = await import('@strapi/strapi/admin');
  const res: any = await getFetchClient().get(`/upload/folders/${encodeURIComponent(id)}`);
  return res?.data?.data ?? null;
}

async function renderPreview(file: File, options: ComparisonOptions): Promise<ComparisonPreviewResult> {
  const { getFetchClient } = await import('@strapi/strapi/admin');
  const res: any = await getFetchClient().post(`/${PLUGIN_ID}/preview`, buildPreviewFormData(file, options));
  return res.data.data;
}

export default {
  register(app: any) {
    registeredComponents = app?.library?.components;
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
  bootstrap(app?: any) {
    // Variant A strip/badges in the legacy upload modal; the new Media Library gets no UI (ADR 0004).
    try {
      uploadModalHandle?.dispose();
      uploadModalHandle = undefined;
      if (hasNewMediaLibrary(app?.library?.components ?? registeredComponents)) return;
      if (typeof document !== 'undefined') {
        uploadModalHandle = attachUploadModal({ locale: adminLocale(), loadDefaults, loadFolder, renderPreview });
      }
    } catch {
      /* the plugin must never break the admin */
    }
  },
  async registerTrads({ locales }: { locales: string[] }) {
    return locales.map((locale) => ({ locale, data: messagesFor(locale) }));
  },
};
