import { resolveSettings } from './settings';

export const FILE_UID = 'plugin::upload.file';
export const FOLDER_UID = 'plugin::upload.folder';
export const PAIR_UID = 'plugin::webpify.pair';

const CANDIDATE_MIMES = ['image/jpeg', 'image/jpg', 'image/png'];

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

const mimesForFilter = (mime?: string): string[] => {
  if (!mime) return CANDIDATE_MIMES;
  const v = mime.toLowerCase().replace(/^image\//, '');
  if (v === 'png') return ['image/png'];
  if (v === 'jpg' || v === 'jpeg') return ['image/jpeg', 'image/jpg'];
  return [];
};

const tableOf = (strapi: any, uid: string): string => strapi.db.metadata.get(uid).tableName;
const colOf = (strapi: any, uid: string, attr: string, fallback: string): string =>
  strapi.db.metadata.get(uid)?.attributes?.[attr]?.columnName ?? fallback;

/** Knex query for Candidate files: png/jpg/jpeg, not in excluded folders, without a Pair. */
async function candidateQuery(strapi: any, filter: CandidateFilter = {}) {
  const settings = await resolveSettings(strapi);
  const files = tableOf(strapi, FILE_UID);
  const pairs = tableOf(strapi, PAIR_UID);
  const folderPathCol = `${files}.${colOf(strapi, FILE_UID, 'folderPath', 'folder_path')}`;
  const originalIdCol = `${pairs}.${colOf(strapi, PAIR_UID, 'originalId', 'original_id')}`;
  const knex = strapi.db.connection;

  const mimes = mimesForFilter(filter.mime);
  const q = knex(files).whereNotExists(function (this: any) {
    this.select(knex.raw('1')).from(pairs).whereRaw(`${originalIdCol} = ${files}.id`);
  });
  if (mimes.length) q.whereIn(`${files}.mime`, mimes);
  else q.whereRaw('1 = 0');

  if (settings.excludedFolders.length) {
    const wanted = settings.excludedFolders.map(String);
    const folders = await strapi.db.query(FOLDER_UID).findMany({});
    const excluded = folders.filter((f: any) => wanted.includes(String(f.id)) || wanted.includes(String(f.name)));
    for (const f of excluded) {
      q.where(function (this: any) {
        this.whereNull(folderPathCol).orWhereNot(function (this: any) {
          this.where(folderPathCol, f.path).orWhere(folderPathCol, 'like', `${f.path}/%`);
        });
      });
    }
  }

  if (filter.folder !== undefined) {
    const folder = await strapi.db.query(FOLDER_UID).findOne({ where: { id: filter.folder } });
    if (!folder) q.whereRaw('1 = 0');
    else {
      q.where(function (this: any) {
        this.where(folderPathCol, folder.path).orWhere(folderPathCol, 'like', `${folder.path}/%`);
      });
    }
  }
  if (filter.minSize !== undefined) q.where(`${files}.size`, '>=', filter.minSize);
  if (filter.maxSize !== undefined) q.where(`${files}.size`, '<=', filter.maxSize);
  return { q, files };
}

export async function isCandidate(strapi: any, fileId: number): Promise<boolean> {
  const { q, files } = await candidateQuery(strapi, {});
  const row = await q.where(`${files}.id`, fileId).select(`${files}.id`).first();
  return !!row;
}

export async function listCandidates(strapi: any, filter: CandidateFilter, { page, pageSize }: Page) {
  const { q, files } = await candidateQuery(strapi, filter);
  const [{ total }] = await q.clone().count({ total: '*' });
  const idRows: Array<{ id: number }> = await q
    .clone()
    .select(`${files}.id`)
    .orderBy(`${files}.id`, 'asc')
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const found: any[] = idRows.length
    ? await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: idRows.map((r) => r.id) } } })
    : [];
  const byId = new Map(found.map((f) => [f.id, f]));
  const rows = idRows.map((r) => byId.get(r.id)).filter(Boolean);
  const totalCount = Number(total);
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
    meta: { pagination: { page, pageSize, total: totalCount, pageCount: Math.max(1, Math.ceil(totalCount / pageSize)) } },
  };
}

/** All candidate ids matching a filter (the "select all" path). */
export async function allCandidateIds(strapi: any, filter: CandidateFilter): Promise<number[]> {
  const { q, files } = await candidateQuery(strapi, filter);
  const rows: Array<{ id: number }> = await q.select(`${files}.id`).orderBy(`${files}.id`, 'asc');
  return rows.map((r) => r.id);
}
