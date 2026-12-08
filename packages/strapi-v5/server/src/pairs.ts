import { FILE_UID, PAIR_UID, type Page } from './candidates';
import { rewriteTextUrls } from './text-urls';
import {
  countUsages,
  findUsageEntries,
  mergeUsageEntries,
  moveUsages,
  resolveOwnerEntries,
  type UsageEntry,
} from './usage';

export interface PairFileView {
  id: number;
  documentId?: string;
  name: string;
  mime: string;
  ext: string;
  size: number;
  url: string;
  usageCount: number;
}

export interface PairView {
  id: number;
  originalId: number;
  webpId: number;
  jobId: number | null;
  originalBytes: number | null;
  webpBytes: number | null;
  migratedUsageCount: number;
  original: PairFileView;
  webp: PairFileView;
  originalStillInUse: boolean;
  deleteWarning: string | null;
}

const toFileView = (file: any, usageCount: number): PairFileView => ({
  id: file.id,
  documentId: file.documentId,
  name: file.name,
  mime: file.mime,
  ext: file.ext,
  size: file.size,
  url: file.url,
  usageCount,
});

async function resolveDeleteWarning(
  strapi: any,
  pairContext: { id: number; originalId: number; webpId: number; original: PairFileView; webp: PairFileView },
): Promise<string | null> {
  const hook = strapi.config.get('plugin::webpify.deleteWarning');
  if (typeof hook !== 'function') return null;
  try {
    const result = await hook(pairContext);
    if (typeof result === 'string' && result.trim().length > 0) return result;
    return null;
  } catch (err) {
    strapi.log.error(`[webpify] deleteWarning hook failed: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Lists only plugin-recorded Pairs whose Original and WebP copy files both still exist.
 * Computes live media + text usage counts for both sides and evaluates optional `deleteWarning(pair)`.
 */
export async function listPairs(strapi: any, { page, pageSize }: Page) {
  const allPairs: any[] = await strapi.db.query(PAIR_UID).findMany({ orderBy: { id: 'asc' } });
  const fileIds = [...new Set(allPairs.flatMap((p) => [p.originalId, p.webpId]))];
  const files: any[] = fileIds.length
    ? await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: fileIds } } })
    : [];
  const fileById = new Map<number, any>(files.map((f) => [f.id, f]));

  const validPairs = allPairs.filter((p) => fileById.has(p.originalId) && fileById.has(p.webpId));
  const total = validPairs.length;
  const start = (page - 1) * pageSize;
  const pagePairs = validPairs.slice(start, start + pageSize);

  const data: PairView[] = [];
  for (const p of pagePairs) {
    const origFile = fileById.get(p.originalId)!;
    const webpFile = fileById.get(p.webpId)!;
    const [origUsage, webpUsage] = await Promise.all([
      countUsages(strapi, origFile),
      countUsages(strapi, webpFile),
    ]);
    const original = toFileView(origFile, origUsage);
    const webp = toFileView(webpFile, webpUsage);
    const deleteWarning = await resolveDeleteWarning(strapi, {
      id: p.id,
      originalId: p.originalId,
      webpId: p.webpId,
      original,
      webp,
    });
    data.push({
      id: p.id,
      originalId: p.originalId,
      webpId: p.webpId,
      jobId: p.jobId ?? null,
      originalBytes: p.originalBytes != null ? Number(p.originalBytes) : null,
      webpBytes: p.webpBytes != null ? Number(p.webpBytes) : null,
      migratedUsageCount: Number(p.migratedUsageCount ?? 0),
      original,
      webp,
      originalStillInUse: origUsage > 0,
      deleteWarning,
    });
  }

  return {
    data,
    meta: { pagination: { page, pageSize, total, pageCount: Math.max(1, Math.ceil(total / pageSize)) } },
  };
}

export type DeleteResult =
  | { ok: true; deletedFileIds: number[]; removedPairIds: number[] }
  | { ok: false; status: 400 | 404 | 409; message: string; inUse?: Array<{ fileId: number; usageCount: number }> };

/**
 * Deletes the given plugin-paired file ids if every requested file has 0 live usages (media + text).
 * Refuses atomically with 409 if any requested file is still in use. Removes affected Pair records.
 */
export async function deletePairFiles(strapi: any, fileIds: number[]): Promise<DeleteResult> {
  const uniqueIds = [...new Set(fileIds)];
  if (uniqueIds.length === 0) {
    return { ok: false, status: 400, message: 'Provide at least one fileId' };
  }

  const pairs: any[] = await strapi.db.query(PAIR_UID).findMany({
    where: {
      $or: [{ originalId: { $in: uniqueIds } }, { webpId: { $in: uniqueIds } }],
    },
  });

  const files: any[] = await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: uniqueIds } } });
  const fileById = new Map<number, any>(files.map((f) => [f.id, f]));

  for (const id of uniqueIds) {
    const inPair = pairs.some((p) => p.originalId === id || p.webpId === id);
    if (!inPair || !fileById.has(id)) {
      return { ok: false, status: 404, message: `Paired file ${id} not found` };
    }
  }

  const inUse: Array<{ fileId: number; usageCount: number }> = [];
  for (const id of uniqueIds) {
    const usageCount = await countUsages(strapi, fileById.get(id)!);
    if (usageCount > 0) inUse.push({ fileId: id, usageCount });
  }
  if (inUse.length > 0) {
    return { ok: false, status: 409, message: 'Cannot delete file(s) while in use', inUse };
  }

  const uploadService = strapi.plugin('upload').service('upload');
  for (const id of uniqueIds) {
    await uploadService.remove(fileById.get(id)!);
  }

  const removedPairIds: number[] = [];
  for (const p of pairs) {
    await strapi.db.query(PAIR_UID).delete({ where: { id: p.id } });
    removedPairIds.push(p.id);
  }

  return { ok: true, deletedFileIds: uniqueIds, removedPairIds };
}

/** Deletes one side (`original` or `webp`) of a recorded Pair if it has 0 live usages. */
export async function deletePairFile(strapi: any, pairId: number, side: string): Promise<DeleteResult> {
  if (side !== 'original' && side !== 'webp') {
    return { ok: false, status: 400, message: 'Side must be "original" or "webp"' };
  }
  const pair = await strapi.db.query(PAIR_UID).findOne({ where: { id: pairId } });
  if (!pair) return { ok: false, status: 404, message: 'Pair not found' };
  const fileId = side === 'original' ? pair.originalId : pair.webpId;
  return deletePairFiles(strapi, [fileId]);
}

async function notifyMigrated(
  strapi: any,
  payload: {
    pair: { id: number; originalId: number; webpId: number };
    direction: 'forward' | 'revert';
    entries: UsageEntry[];
  },
): Promise<void> {
  const hook = strapi.config.get('plugin::webpify.afterMigrate');
  if (typeof hook === 'function') {
    try {
      await hook(payload);
    } catch (err) {
      strapi.log.error(`[webpify] afterMigrate hook failed: ${(err as Error).message}`);
    }
  }
  strapi.eventHub.emit('webpify.migrated', payload);
}

export type MigratePairResult =
  | { ok: true; pairId: number; originalId: number; webpId: number; entries: UsageEntry[] }
  | { ok: false; status: 404; message: string };

/**
 * Reverts a Pair: moves all usages (media + text, draft + published) from the WebP copy back to the Original,
 * removes the Pair record, deletes the WebP copy file, and fires `afterMigrate` (`direction: 'revert'`) + event.
 */
export async function revertPair(strapi: any, pairId: number): Promise<MigratePairResult> {
  const pair = await strapi.db.query(PAIR_UID).findOne({ where: { id: pairId } });
  if (!pair) return { ok: false, status: 404, message: 'Pair not found' };

  const [original, webp] = await Promise.all([
    strapi.db.query(FILE_UID).findOne({ where: { id: pair.originalId } }),
    strapi.db.query(FILE_UID).findOne({ where: { id: pair.webpId } }),
  ]);
  if (!original || !webp) return { ok: false, status: 404, message: 'Pair files not found' };

  const entries: UsageEntry[] = await strapi.db.transaction(async ({ trx }: { trx: any }) => {
    const mediaEntries = await findUsageEntries(strapi, webp.id, trx);
    await moveUsages(strapi, webp.id, original.id, trx);
    const text = await rewriteTextUrls(strapi, webp, original, trx);
    const textEntries = await resolveOwnerEntries(strapi, text.owners, trx);
    await strapi.db.query(PAIR_UID).delete({ where: { id: pair.id } });
    return mergeUsageEntries(mediaEntries, textEntries);
  });

  await strapi.plugin('upload').service('upload').remove(webp);

  await notifyMigrated(strapi, {
    pair: { id: pair.id, originalId: original.id, webpId: webp.id },
    direction: 'revert',
    entries,
  });

  return { ok: true, pairId: pair.id, originalId: original.id, webpId: webp.id, entries };
}

/**
 * Re-migrates a Pair: moves any usages currently on the Original (media + text, draft + published)
 * forward to the WebP copy, and fires `afterMigrate` (`direction: 'forward'`) + event.
 */
export async function remigratePair(strapi: any, pairId: number): Promise<MigratePairResult> {
  const pair = await strapi.db.query(PAIR_UID).findOne({ where: { id: pairId } });
  if (!pair) return { ok: false, status: 404, message: 'Pair not found' };

  const [original, webp] = await Promise.all([
    strapi.db.query(FILE_UID).findOne({ where: { id: pair.originalId } }),
    strapi.db.query(FILE_UID).findOne({ where: { id: pair.webpId } }),
  ]);
  if (!original || !webp) return { ok: false, status: 404, message: 'Pair files not found' };

  const entries: UsageEntry[] = await strapi.db.transaction(async ({ trx }: { trx: any }) => {
    const mediaEntries = await findUsageEntries(strapi, original.id, trx);
    const mediaCount = await moveUsages(strapi, original.id, webp.id, trx);
    const text = await rewriteTextUrls(strapi, original, webp, trx);
    const textEntries = await resolveOwnerEntries(strapi, text.owners, trx);
    const moved = mediaCount + text.count;
    if (moved > 0) {
      await strapi.db.query(PAIR_UID).update({
        where: { id: pair.id },
        data: { migratedUsageCount: Number(pair.migratedUsageCount ?? 0) + moved },
      });
    }
    return mergeUsageEntries(mediaEntries, textEntries);
  });

  await notifyMigrated(strapi, {
    pair: { id: pair.id, originalId: original.id, webpId: webp.id },
    direction: 'forward',
    entries,
  });

  return { ok: true, pairId: pair.id, originalId: original.id, webpId: webp.id, entries };
}
