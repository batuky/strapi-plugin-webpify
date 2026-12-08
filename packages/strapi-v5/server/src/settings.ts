export interface WebpifySettings {
  convertOnUpload: boolean;
  quality: number;
  /** Folder names or ids. A folder is excluded when it, or any ancestor, matches. */
  excludedFolders: Array<string | number>;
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

/** Keys an admin may override from the settings page (stored in the plugin store). */
const STORE_KEYS = ['convertOnUpload', 'quality', 'excludedFolders'] as const;

/** config defaults (plugins.js) <- values saved from the admin settings page. */
export async function resolveSettings(strapi: any): Promise<WebpifySettings> {
  const config = strapi.config.get('plugin::webpify', {}) ?? {};
  const stored =
    (await strapi.store({ type: 'plugin', name: 'webpify', key: 'settings' }).get()) ?? {};
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...config };
  for (const key of STORE_KEYS) {
    if (stored[key] !== undefined && stored[key] !== null) merged[key] = stored[key];
  }
  return merged as unknown as WebpifySettings;
}
