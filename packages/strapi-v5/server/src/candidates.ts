import { resolveSettings } from './settings';

export const FILE_UID = 'plugin::upload.file';
export const FOLDER_UID = 'plugin::upload.folder';
export const PAIR_UID = 'plugin::webpify.pair';

const CANDIDATE_MIMES = ['image/jpeg', 'image/png'];

export interface CandidateFilter {
  /** Folder id; includes its sub-folders. */
  folder?: number;
  /** `image/png`, `image/jpeg` (or `png` / `jpg` / `jpeg`). */
  mime?: string;
  /** KB, inclusive. */
  minSize?: number;
  maxSize?: number;
}

export interface Page {
  page: number;
  pageSize: number;
}

const num = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export function parseFilter(query: Record<string, unknown>): CandidateFilter {
  return {
    folder: num(query.folder),
    mime: typeof query.mime === 'string' && query.mime ? query.mime : undefined,
    minSize: num(query.minSize),
    maxSize: num(query.maxSize),
  };
}

export function parsePage(query: Record<string, unknown>): Page {
  const page = Math.max(1, Math.floor(num(query.page) ?? 1));
  const pageSize = Math.min(200, Math.max(1, Math.floor(num(query.pageSize) ?? 25)));
  return { page, pageSize };
}

const normalizeMime = (m: string) => {
  const v = m.toLowerCase().replace(/^image\//, '');
  return v === 'jpg' ? 'image/jpeg' : `image/${v}`;
};

const underPath = (path: string) => [{ folderPath: path }, { folderPath: { $startsWith: `${path}/` } }];

/** Candidate = png/jpg/jpeg, not in an excluded folder (or its sub-folders), without a Pair. */
export async function candidateWhere(strapi: any, filter: CandidateFilter = {}) {
  const settings = await resolveSettings(strapi);
  const and: any[] = [];

  const mimes = filter.mime ? CANDIDATE_MIMES.filter((m) => m === normalizeMime(filter.mime!)) : CANDIDATE_MIMES;
  and.push({ mime: { $in: mimes.length ? mimes : ['none/none'] } });

  if (settings.excludedFolders.length) {
    const wanted = settings.excludedFolders.map(String);
    const folders = await strapi.db.query(FOLDER_UID).findMany({});
    const excluded = folders.filter((f: any) => wanted.includes(String(f.id)) || wanted.includes(String(f.name)));
    for (const f of excluded) and.push({ $not: { $or: underPath(f.path) } });
  }

  if (filter.folder !== undefined) {
    const folder = await strapi.db.query(FOLDER_UID).findOne({ where: { id: filter.folder } });
    and.push(folder ? { $or: underPath(folder.path) } : { id: -1 });
  }
  if (filter.minSize !== undefined) and.push({ size: { $gte: filter.minSize } });
  if (filter.maxSize !== undefined) and.push({ size: { $lte: filter.maxSize } });

  const pairs = await strapi.db.query(PAIR_UID).findMany({ select: ['originalId'] });
  if (pairs.length) and.push({ id: { $notIn: pairs.map((p: any) => p.originalId) } });

  return { $and: and };
}

export async function listCandidates(strapi: any, filter: CandidateFilter, { page, pageSize }: Page) {
  const where = await candidateWhere(strapi, filter);
  const [rows, total] = await Promise.all([
    strapi.db.query(FILE_UID).findMany({
      where,
      orderBy: { id: 'asc' },
      offset: (page - 1) * pageSize,
      limit: pageSize,
    }),
    strapi.db.query(FILE_UID).count({ where }),
  ]);
  return {
    data: rows.map((f: any) => ({
      id: f.id,
      documentId: f.documentId,
      name: f.name,
      mime: f.mime,
      ext: f.ext,
      size: f.size,
      width: f.width,
      height: f.height,
      url: f.url,
      folderPath: f.folderPath,
    })),
    meta: { pagination: { page, pageSize, total, pageCount: Math.max(1, Math.ceil(total / pageSize)) } },
  };
}

/** All candidate ids matching a filter (the "select all" path). */
export async function allCandidateIds(strapi: any, filter: CandidateFilter): Promise<number[]> {
  const rows = await strapi.db
    .query(FILE_UID)
    .findMany({ where: await candidateWhere(strapi, filter), select: ['id'], orderBy: { id: 'asc' } });
  return rows.map((r: any) => r.id);
}
