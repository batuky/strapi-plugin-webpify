export interface WebpifySettings {
  convertOnUpload: boolean;
  quality: number;
  /** Folder ids or names. A folder is excluded together with its subfolders. */
  excludedFolders: Array<number | string>;
  keepIfLarger: boolean;
  maxSyncMB: number;
  maxSyncMegapixels: number;
}

export const DEFAULT_SETTINGS: WebpifySettings = {
  convertOnUpload: true,
  quality: 80,
  excludedFolders: [],
  keepIfLarger: false,
  maxSyncMB: 10,
  maxSyncMegapixels: 40,
};

/** Fields an admin may override from the settings page (stored in the plugin store). */
const STORE_OVERRIDABLE = ['convertOnUpload', 'quality', 'excludedFolders', 'keepIfLarger'] as const;

/**
 * config defaults < `plugins.webpify.config` < plugin-store values written
 * from the admin settings page. Read per call so changes apply immediately.
 */
export async function resolveSettings(strapi: any): Promise<WebpifySettings> {
  const config = strapi.config.get('plugin.webpify', {}) ?? {};
  const merged: WebpifySettings = { ...DEFAULT_SETTINGS, ...config };
  const stored = await strapi.store({ type: 'plugin', name: 'webpify' }).get({ key: 'settings' });
  if (stored && typeof stored === 'object') {
    for (const key of STORE_OVERRIDABLE) {
      if (stored[key] !== undefined) (merged as any)[key] = stored[key];
    }
  }
  return merged;
}
