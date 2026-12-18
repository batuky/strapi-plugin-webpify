import type { MetadataMode } from '@strapi-plugin-webpify/core';

export interface WebpifySettings {
  convertOnUpload: boolean;
  quality: number;
  /** Encode PNG Originals losslessly (ignores quality). JPEG Originals stay lossy. */
  lossless: boolean;
  /** Folder names or ids. A folder is excluded when it, or any ancestor, matches. */
  excludedFolders: Array<string | number>;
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
  /** Bulk conversion: parallel files and pause between files (ms). Config only. */
  concurrency: number;
  delayBetweenFilesMs: number;
  /** Heap guard ratios (0..1) and polling interval (ms). Config only. */
  heapPauseRatio: number;
  heapResumeRatio: number;
  heapPollMs: number;
  /** Multi-pod DB lock TTL, heartbeat interval, and retry poll interval (ms). Config only. */
  lockTtlMs: number;
  lockHeartbeatMs: number;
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

/** Keys an admin may override from the settings page (stored in the plugin store). */
export const STORE_KEYS = [
  'convertOnUpload',
  'quality',
  'lossless',
  'excludedFolders',
  'keepIfLarger',
  'metadata',
  'maxWidth',
  'maxHeight',
] as const;
export type StoreKey = (typeof STORE_KEYS)[number];

const storeHandle = (strapi: any) => strapi.store({ type: 'plugin', name: 'webpify', key: 'settings' });

const isBool = (v: unknown) => typeof v === 'boolean';
const isFolderRef = (v: unknown) =>
  (typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v));
const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const nullablePositiveInt = (v: unknown) =>
  v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 1);

type Rule = [(v: unknown) => boolean, string];
const RULES: Record<string, Rule> = {
  convertOnUpload: [isBool, 'must be a boolean'],
  lossless: [isBool, 'must be a boolean'],
  keepIfLarger: [isBool, 'must be a boolean'],
  metadata: [(v) => v === 'strip' || v === 'keep-icc', "must be 'strip' or 'keep-icc'"],
  quality: [
    (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100,
    'must be an integer between 1 and 100',
  ],
  excludedFolders: [
    (v) => Array.isArray(v) && v.every(isFolderRef),
    'must be an array of folder names or ids',
  ],
  maxWidth: [nullablePositiveInt, 'must be a positive integer or null'],
  maxHeight: [nullablePositiveInt, 'must be a positive integer or null'],
};
const ratio = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1;

const CONFIG_ONLY_RULES: Record<string, Rule> = {
  effort: [(v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 6, 'must be an integer between 0 and 6'],
  maxSyncMB: [positive, 'must be a positive number'],
  maxSyncMegapixels: [positive, 'must be a positive number'],
  concurrency: [(v) => Number.isInteger(v) && (v as number) >= 1, 'must be a positive integer'],
  delayBetweenFilesMs: [(v) => typeof v === 'number' && Number.isFinite(v) && v >= 0, 'must be zero or more'],
  heapPauseRatio: [ratio, 'must be a number between 0 and 1'],
  heapResumeRatio: [ratio, 'must be a number between 0 and 1'],
  heapPollMs: [positive, 'must be a positive number'],
  lockTtlMs: [positive, 'must be a positive number'],
  lockHeartbeatMs: [positive, 'must be a positive number'],
  lockRetryMs: [positive, 'must be a positive number'],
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
  if (allowConfigOnly && errors.length === 0) {
    const rec = input as Record<string, unknown>;
    const pause = (rec.heapPauseRatio as number | undefined) ?? DEFAULT_SETTINGS.heapPauseRatio;
    const resume = (rec.heapResumeRatio as number | undefined) ?? DEFAULT_SETTINGS.heapResumeRatio;
    if (resume >= pause) errors.push('heapResumeRatio must be less than heapPauseRatio');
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
    overridden: STORE_KEYS.filter((k) => stored[k] !== undefined),
  };
}

/** Minimal defaults read by the upload modal (never exposes ops limits). */
export async function readUploadDefaults(strapi: any) {
  const effective = await resolveSettings(strapi);
  return {
    convertOnUpload: effective.convertOnUpload,
    quality: effective.quality,
    lossless: effective.lossless,
    metadata: effective.metadata,
    maxWidth: effective.maxWidth,
    maxHeight: effective.maxHeight,
    excludedFolders: effective.excludedFolders,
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
    if (stored[key] !== undefined) merged[key] = stored[key];
  }
  return merged as unknown as WebpifySettings;
}
