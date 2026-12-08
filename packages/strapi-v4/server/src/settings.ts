export interface WebpifySettings {
  convertOnUpload: boolean;
  quality: number;
  /** Folder ids or names. A folder is excluded together with its subfolders. */
  excludedFolders: Array<number | string>;
  keepIfLarger: boolean;
  maxSyncMB: number;
  maxSyncMegapixels: number;
  /** Pause between files of a bulk job (ms); keeps the server responsive. */
  jobDelayMs: number;
}

export const DEFAULT_SETTINGS: WebpifySettings = {
  convertOnUpload: true,
  quality: 80,
  excludedFolders: [],
  keepIfLarger: false,
  maxSyncMB: 10,
  maxSyncMegapixels: 40,
  jobDelayMs: 200,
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

const isId = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length > 0);

/**
 * Validates the keys present in `input`; returns one message per problem.
 * Used for `plugins.webpify.config` (all fields) and admin saves.
 */
export function validateSettings(input: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const k of ['convertOnUpload', 'keepIfLarger']) {
    if (input[k] !== undefined && typeof input[k] !== 'boolean') errors.push(`${k} must be a boolean`);
  }
  const q = input.quality;
  if (q !== undefined && !(typeof q === 'number' && Number.isInteger(q) && q >= 1 && q <= 100)) {
    errors.push('quality must be an integer between 1 and 100');
  }
  const ef = input.excludedFolders;
  if (ef !== undefined && !(Array.isArray(ef) && ef.every(isId))) {
    errors.push('excludedFolders must be an array of folder ids or names');
  }
  for (const k of ['maxSyncMB', 'maxSyncMegapixels']) {
    const v = input[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0)) {
      errors.push(`${k} must be a positive number`);
    }
  }
  return errors;
}

export type AdminSettings = Pick<WebpifySettings, (typeof STORE_OVERRIDABLE)[number]>;

const pickAdmin = (s: WebpifySettings): AdminSettings => ({
  convertOnUpload: s.convertOnUpload,
  quality: s.quality,
  excludedFolders: s.excludedFolders,
  keepIfLarger: s.keepIfLarger,
});

const pluginStore = (strapi: any) => strapi.store({ type: 'plugin', name: 'webpify' });

/** What the admin settings page sees: admin-editable fields only, never ops limits. */
export async function getAdminView(strapi: any) {
  const config = { ...DEFAULT_SETTINGS, ...(strapi.config.get('plugin.webpify', {}) ?? {}) };
  const stored = await pluginStore(strapi).get({ key: 'settings' });
  return {
    settings: pickAdmin(await resolveSettings(strapi)),
    defaults: pickAdmin(config),
    overridden: !!stored && STORE_OVERRIDABLE.some((k) => stored[k] !== undefined),
  };
}

/** Merges validated admin fields into the stored override; unknown keys (ops limits) are dropped. */
export async function saveAdminSettings(strapi: any, input: Record<string, unknown>) {
  const current = (await pluginStore(strapi).get({ key: 'settings' })) ?? {};
  const next: Record<string, unknown> = {};
  for (const k of STORE_OVERRIDABLE) {
    const v = input[k] !== undefined ? input[k] : current[k];
    if (v !== undefined) next[k] = v;
  }
  await pluginStore(strapi).set({ key: 'settings', value: next });
}

export async function resetAdminSettings(strapi: any) {
  await pluginStore(strapi).delete({ key: 'settings' });
}
