export interface WebpifySettings {
  convertOnUpload: boolean;
  quality: number;
  /** Folder names or ids. A folder is excluded when it, or any ancestor, matches. */
  excludedFolders: Array<string | number>;
  keepIfLarger: boolean;
  maxSyncMB: number;
  maxSyncMegapixels: number;
  /** Bulk conversion: parallel files and pause between files (ms). Config only. */
  concurrency: number;
  delayBetweenFilesMs: number;
}

export const DEFAULT_SETTINGS: WebpifySettings = {
  convertOnUpload: true,
  quality: 80,
  excludedFolders: [],
  keepIfLarger: false,
  maxSyncMB: 10,
  maxSyncMegapixels: 40,
  concurrency: 1,
  delayBetweenFilesMs: 200,
};

/** Keys an admin may override from the settings page (stored in the plugin store). */
export const STORE_KEYS = ['convertOnUpload', 'quality', 'excludedFolders', 'keepIfLarger'] as const;
export type StoreKey = (typeof STORE_KEYS)[number];

const storeHandle = (strapi: any) => strapi.store({ type: 'plugin', name: 'webpify', key: 'settings' });

const isBool = (v: unknown) => typeof v === 'boolean';
const isFolderRef = (v: unknown) =>
  (typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v));
const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;

type Rule = [(v: unknown) => boolean, string];
const RULES: Record<string, Rule> = {
  convertOnUpload: [isBool, 'must be a boolean'],
  keepIfLarger: [isBool, 'must be a boolean'],
  quality: [
    (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100,
    'must be an integer between 1 and 100',
  ],
  excludedFolders: [
    (v) => Array.isArray(v) && v.every(isFolderRef),
    'must be an array of folder names or ids',
  ],
};
const CONFIG_ONLY_RULES: Record<string, Rule> = {
  maxSyncMB: [positive, 'must be a positive number'],
  maxSyncMegapixels: [positive, 'must be a positive number'],
  concurrency: [(v) => Number.isInteger(v) && (v as number) >= 1, 'must be a positive integer'],
  delayBetweenFilesMs: [(v) => typeof v === 'number' && Number.isFinite(v) && v >= 0, 'must be zero or more'],
};

/** Returns human-readable problems; empty when valid. `allowConfigOnly` admits ops keys (config only). */
export function validateSettings(input: unknown, allowConfigOnly = false): string[] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ['settings must be an object'];
  const rules = allowConfigOnly ? { ...RULES, ...CONFIG_ONLY_RULES } : RULES;
  const errors: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    const rule = rules[key];
    if (!rule) {
      if (!allowConfigOnly) errors.push(`${key}: unknown or not editable setting`);
      continue;
    }
    if (value !== undefined && !rule[0](value)) errors.push(`${key} ${rule[1]}`);
  }
  return errors;
}

const pick = (source: Record<string, any>) =>
  Object.fromEntries(STORE_KEYS.map((k) => [k, source[k]])) as Pick<WebpifySettings, StoreKey>;

/** What the settings page shows: editable values only (ops limits stay config-only). */
export async function readSettingsView(strapi: any) {
  const config = { ...DEFAULT_SETTINGS, ...(strapi.config.get('plugin::webpify', {}) ?? {}) };
  const stored = (await storeHandle(strapi).get()) ?? {};
  const effective = await resolveSettings(strapi);
  return {
    settings: pick(effective),
    defaults: pick(config),
    overridden: STORE_KEYS.filter((k) => stored[k] !== undefined && stored[k] !== null),
  };
}

export async function saveSettings(strapi: any, patch: Record<string, unknown>) {
  const stored = (await storeHandle(strapi).get()) ?? {};
  const next: Record<string, unknown> = { ...stored };
  for (const key of STORE_KEYS) if (patch[key] !== undefined) next[key] = patch[key];
  await storeHandle(strapi).set({ value: next });
}

/** "Varsayilana don": deletes the saved values so config applies again. */
export async function resetSettings(strapi: any) {
  await storeHandle(strapi).delete();
}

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
