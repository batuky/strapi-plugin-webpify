import { buildUrlMap } from '@strapi-plugin-webpify/core';
import { FILE_UID, PAIR_UID } from './content-types';
import { notifyMigrated, type MigrationReport, type PairRecord } from './migrate';
import { rewriteTextUsages } from './text-urls';
import { countUsageBreakdown, moveUsages, resolveEntries, type UsageBreakdown } from './usage';

export class PairError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PairError';
  }
}

export interface PairFileView {
  id: number;
  name: string;
  ext: string;
  mime: string;
  size: number;
  url: string;
  usages: UsageBreakdown;
}

export interface PairView {
  id: number;
  originalId: number;
  webpId: number;
  jobId: number | null;
  originalBytes: number | null;
  webpBytes: number | null;
  migratedUsageCount: number;
  original: PairFileView | null;
  webp: PairFileView | null;
  stillInUse: boolean;
  deleteWarning: string | null;
}

export interface PairsPage {
  page: number;
  pageSize: number;
}

async function resolveDeleteWarning(strapi: any, pair: Omit<PairView, 'deleteWarning'>): Promise<string | null> {
  const hook = strapi.config.get('plugin.webpify.deleteWarning');
  if (typeof hook !== 'function') return null;
  try {
    const result = await hook(pair);
    if (typeof result !== 'string') return null;
    const trimmed = result.trim();
    return trimmed.length ? trimmed : null;
  } catch (err) {
    strapi.log.warn(`[webpify] deleteWarning hook failed: ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

async function buildFileView(strapi: any, file: any): Promise<PairFileView | null> {
  if (!file) return null;
  const usages = await countUsageBreakdown(strapi, file.id);
  return {
    id: file.id,
    name: file.name,
    ext: file.ext,
    mime: file.mime,
    size: file.size,
    url: file.url,
    usages,
  };
}

/**
 * Lists only plugin-recorded Pairs (never manually uploaded same-name files),
 * with sizes, media+text usage counts for both sides, `stillInUse`, and the
 * optional `deleteWarning(pair)` hook message.
 */
export async function listPairs(strapi: any, { page, pageSize }: PairsPage) {
  const total = await strapi.db.query(PAIR_UID).count();
  const rows: any[] = await strapi.db.query(PAIR_UID).findMany({
    orderBy: { id: 'desc' },
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });

  const fileIds = [...new Set(rows.flatMap((r) => [r.originalId, r.webpId]))];
  const files: any[] = fileIds.length
    ? await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: fileIds } } })
    : [];
  const byId = new Map(files.map((f) => [f.id, f]));

  const data: PairView[] = [];
  for (const row of rows) {
    const original = await buildFileView(strapi, byId.get(row.originalId));
    const webp = await buildFileView(strapi, byId.get(row.webpId));
    const base: Omit<PairView, 'deleteWarning'> = {
      id: row.id,
      originalId: row.originalId,
      webpId: row.webpId,
      jobId: row.jobId ?? null,
      originalBytes: row.originalBytes != null ? Number(row.originalBytes) : null,
      webpBytes: row.webpBytes != null ? Number(row.webpBytes) : null,
      migratedUsageCount: Number(row.migratedUsageCount ?? 0),
      original,
      webp,
      stillInUse: Boolean(original && original.usages.total > 0),
    };
    const deleteWarning = await resolveDeleteWarning(strapi, base);
    data.push({ ...base, deleteWarning });
  }

  return {
    data,
    pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
  };
}

/**
 * Deletes selected Pair files (Original or WebP copy).
 * Refuses with 409 if any selected file still has usages (media or text);
 * removes the file(s) and cleans up their Pair record(s) when usage === 0.
 */
export async function deletePairFiles(strapi: any, rawFileIds: number[]): Promise<{ deleted: number[] }> {
  const fileIds = [...new Set(rawFileIds)];
  if (!fileIds.length) throw new PairError(400, 'fileIds must be a non-empty array of file ids');

  const pairs: any[] = await strapi.db.query(PAIR_UID).findMany({
    where: { $or: [{ originalId: { $in: fileIds } }, { webpId: { $in: fileIds } }] },
  });
  const pairedFileIds = new Set<number>();
  for (const p of pairs) {
    pairedFileIds.add(p.originalId);
    pairedFileIds.add(p.webpId);
  }
  const missingPairIds = fileIds.filter((id) => !pairedFileIds.has(id));
  if (missingPairIds.length) {
    throw new PairError(404, 'File does not belong to any Pair', { fileIds: missingPairIds });
  }

  const files: any[] = await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: fileIds } } });
  const fileById = new Map(files.map((f) => [f.id, f]));
  const missingFiles = fileIds.filter((id) => !fileById.has(id));
  if (missingFiles.length) {
    throw new PairError(404, 'File not found', { fileIds: missingFiles });
  }

  const inUse: Array<{ fileId: number; usages: UsageBreakdown }> = [];
  for (const id of fileIds) {
    const usages = await countUsageBreakdown(strapi, id);
    if (usages.total > 0) inUse.push({ fileId: id, usages });
  }
  if (inUse.length) {
    throw new PairError(409, 'Cannot delete file(s) that are still in use', { inUse });
  }

  const uploadService = strapi.plugin('upload').service('upload');
  for (const id of fileIds) {
    await uploadService.remove(fileById.get(id));
  }

  const pairIdsToClean = [...new Set(pairs.map((p) => p.id))];
  if (pairIdsToClean.length) {
    await strapi.db.query(PAIR_UID).deleteMany({ where: { id: { $in: pairIdsToClean } } });
  }

  return { deleted: fileIds };
}

async function loadPairAndFiles(strapi: any, pairId: number) {
  if (!Number.isInteger(pairId) || pairId <= 0) throw new PairError(400, 'Invalid pair id');
  const row = await strapi.db.query(PAIR_UID).findOne({ where: { id: pairId } });
  if (!row) throw new PairError(404, 'Pair not found');
  const [original, webp] = await Promise.all([
    strapi.db.query(FILE_UID).findOne({ where: { id: row.originalId } }),
    strapi.db.query(FILE_UID).findOne({ where: { id: row.webpId } }),
  ]);
  if (!original || !webp) {
    throw new PairError(409, 'Original or WebP copy no longer exists');
  }
  const pair: PairRecord = {
    id: row.id,
    originalId: row.originalId,
    webpId: row.webpId,
    jobId: row.jobId ?? null,
  };
  return { pair, original, webp, migratedUsageCount: Number(row.migratedUsageCount ?? 0) };
}

/**
 * Reverts a Pair ("Geri al"): moves all media + text usages back to Original,
 * removes the Pair record, deletes the WebP copy, and triggers afterMigrate +
 * `webpify.migrated` with `direction: 'revert'`.
 */
export async function revertPair(strapi: any, pairId: number): Promise<MigrationReport> {
  const { pair, original, webp } = await loadPairAndFiles(strapi, pairId);
  const pairTable: string = strapi.db.metadata.get(PAIR_UID).tableName;

  let moved: Awaited<ReturnType<typeof moveUsages>> = [];
  let textChanged: Awaited<ReturnType<typeof rewriteTextUsages>> = [];

  await strapi.db.transaction(async ({ trx }: { trx: any }) => {
    moved = await moveUsages(strapi, trx, webp.id, original.id);
    textChanged = await rewriteTextUsages(strapi, trx, buildUrlMap(webp, original));
    await trx(pairTable).where('id', pair.id).del();
  });

  await strapi.plugin('upload').service('upload').remove(webp);

  const report: MigrationReport = {
    pair,
    direction: 'revert',
    entries: await resolveEntries(strapi, [...moved, ...textChanged]),
  };
  await notifyMigrated(strapi, report);
  return report;
}

/**
 * Re-migrates a Pair ("Tekrar taşı"): moves any media + text usages that
 * reappeared on the Original back to the WebP copy and triggers afterMigrate +
 * `webpify.migrated` with `direction: 'forward'`.
 */
export async function remigratePair(strapi: any, pairId: number): Promise<MigrationReport> {
  const { pair, original, webp, migratedUsageCount } = await loadPairAndFiles(strapi, pairId);

  let moved: Awaited<ReturnType<typeof moveUsages>> = [];
  let textChanged: Awaited<ReturnType<typeof rewriteTextUsages>> = [];

  await strapi.db.transaction(async ({ trx }: { trx: any }) => {
    moved = await moveUsages(strapi, trx, original.id, webp.id);
    textChanged = await rewriteTextUsages(strapi, trx, buildUrlMap(original, webp));
    const totalMoved = moved.length + textChanged.length;
    if (totalMoved > 0) {
      await strapi.db.query(PAIR_UID).update({
        where: { id: pair.id },
        data: { migratedUsageCount: migratedUsageCount + totalMoved },
      });
    }
  });

  const report: MigrationReport = {
    pair,
    direction: 'forward',
    entries: await resolveEntries(strapi, [...moved, ...textChanged]),
  };
  await notifyMigrated(strapi, report);
  return report;
}
