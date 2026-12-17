import type { MetadataMode } from '@strapi-plugin-webpify/core';

export interface WebpifySettings {
  convertOnUpload: boolean;
  quality: number;
  /** Encode PNG Originals losslessly (ignores quality). JPEG Originals stay lossy. */
  lossless: boolean;
  /** Folder ids or names. A folder is excluded together with its subfolders. */
  excludedFolders: Array<number | string>;
  keepIfLarger: boolean;
  /** Metadata handling: 'strip' drops all metadata; 'keep-icc' keeps only the ICC profile. */
  metadata: MetadataMode;
  /** Optional maximum output dimensions in pixels (null = unset). */
  maxWidth: number | null;
  maxHeight: number | null;
  /** WebP encoder compression effort (0-6, default 4). Config only. */
  effort: number;
  maxSyncMB: number;
  maxSyncMegapixels: number;
  /** Number of files processed concurrently in a bulk job (default 1). */
  concurrency: number;
  /** Pause between files of a bulk job (ms); keeps the server responsive. */
  delayBetweenFilesMs: number;
  /** Heap usage ratio (used / limit) at which a bulk job pauses. */
  heapPauseRatio: number;
  /** Heap usage ratio below which a heap-paused bulk job resumes. */
  heapResumeRatio: number;
  /** Interval between memory checks while heap-paused (ms). */
  heapPollMs: number;
  /** Lock TTL before another pod may take over an abandoned job (ms). */
  lockTtlMs: number;
  /** Interval at which the owning pod renews its DB lock heartbeat (ms). */
  lockHeartbeatMs: number;
  /** Interval at which pods retry DB lock acquisition (ms). */
  lockRetryMs: number;
}

export const DEFAULT_SETTINGS: WebpifySettings = {
  convertOnUpload: true,
  quality: 80,
  lossless: false,
  excludedFolders: [],
  keepIfLarger: false,
  metadata: 'strip',
  maxWidth: null,
  maxHeight: null,
  effort: 4,
  maxSyncMB: 10,
  maxSyncMegapixels: 40,
  concurrency: 1,
  delayBetweenFilesMs: 200,
  heapPauseRatio: 0.7,
  heapResumeRatio: 0.5,
  heapPollMs: 1000,
  lockTtlMs: 30_000,
  lockHeartbeatMs: 10_000,
  lockRetryMs: 15_000,
};

/** Fields an admin may override from the settings page (stored in the plugin store). */
const STORE_OVERRIDABLE = [
  'convertOnUpload',
  'quality',
  'lossless',
  'excludedFolders',
  'keepIfLarger',
  'metadata',
  'maxWidth',
  'maxHeight',
] as const;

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
  for (const k of ['convertOnUpload', 'keepIfLarger', 'lossless']) {
    if (input[k] !== undefined && typeof input[k] !== 'boolean') errors.push(`${k} must be a boolean`);
  }
  const q = input.quality;
  if (q !== undefined && !(typeof q === 'number' && Number.isInteger(q) && q >= 1 && q <= 100)) {
    errors.push('quality must be an integer between 1 and 100');
  }
  const effort = input.effort;
  if (effort !== undefined && !(typeof effort === 'number' && Number.isInteger(effort) && effort >= 0 && effort <= 6)) {
    errors.push('effort must be an integer between 0 and 6');
  }
  const ef = input.excludedFolders;
  if (ef !== undefined && !(Array.isArray(ef) && ef.every(isId))) {
    errors.push('excludedFolders must be an array of folder ids or names');
  }
  const md = input.metadata;
  if (md !== undefined && md !== 'strip' && md !== 'keep-icc') {
    errors.push("metadata must be 'strip' or 'keep-icc'");
  }
  for (const k of ['maxWidth', 'maxHeight']) {
    const v = input[k];
    if (v !== undefined && v !== null && !(typeof v === 'number' && Number.isInteger(v) && v >= 1)) {
      errors.push(`${k} must be a positive integer or null`);
    }
  }
  for (const k of ['maxSyncMB', 'maxSyncMegapixels', 'heapPollMs', 'lockTtlMs', 'lockHeartbeatMs', 'lockRetryMs']) {
    const v = input[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0)) {
      errors.push(`${k} must be a positive number`);
    }
  }
  const c = input.concurrency;
  if (c !== undefined && !(typeof c === 'number' && Number.isInteger(c) && c >= 1)) {
    errors.push('concurrency must be a positive integer');
  }
  const delay = input.delayBetweenFilesMs;
  if (delay !== undefined && !(typeof delay === 'number' && Number.isFinite(delay) && delay >= 0)) {
    errors.push('delayBetweenFilesMs must be a non-negative number');
  }
  for (const k of ['heapPauseRatio', 'heapResumeRatio']) {
    const v = input[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1)) {
      errors.push(`${k} must be a number between 0 and 1`);
    }
  }
  if (
    typeof input.heapPauseRatio === 'number' &&
    typeof input.heapResumeRatio === 'number' &&
    input.heapResumeRatio >= input.heapPauseRatio
  ) {
    errors.push('heapResumeRatio must be less than heapPauseRatio');
  }
  return errors;
}

export type AdminSettings = Pick<WebpifySettings, (typeof STORE_OVERRIDABLE)[number]>;

const pickAdmin = (s: WebpifySettings): AdminSettings => ({
  convertOnUpload: s.convertOnUpload,
  quality: s.quality,
  lossless: s.lossless,
  excludedFolders: s.excludedFolders,
  keepIfLarger: s.keepIfLarger,
  metadata: s.metadata,
  maxWidth: s.maxWidth,
  maxHeight: s.maxHeight,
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

/** Minimal defaults read by the upload modal (never exposes ops limits). */
export async function getUploadDefaults(strapi: any) {
  const s = await resolveSettings(strapi);
  return {
    convertOnUpload: s.convertOnUpload,
    quality: s.quality,
    lossless: s.lossless,
    metadata: s.metadata,
    maxWidth: s.maxWidth,
    maxHeight: s.maxHeight,
    excludedFolders: s.excludedFolders,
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
