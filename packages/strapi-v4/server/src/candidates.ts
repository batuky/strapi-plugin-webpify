import { FILE_UID, FOLDER_UID, PAIR_UID } from './content-types';
import { resolveSettings } from './settings';

export interface CandidateFilters {
  /** Folder id; includes its subfolders. */
  folder?: number;
  /** 'png' | 'jpg' (also matches jpeg). */
  type?: 'png' | 'jpg';
  /** kB, as stored in `files.size`. */
  minSize?: number;
  maxSize?: number;
}

export interface CandidatePage {
  page: number;
  pageSize: number;
}

const MIME_BY_TYPE: Record<string, string[]> = {
  png: ['image/png'],
  jpg: ['image/jpeg', 'image/jpg'],
};
const ALL_MIMES = [...MIME_BY_TYPE.png!, ...MIME_BY_TYPE.jpg!];

const tableOf = (strapi: any, uid: string): string => strapi.db.metadata.get(uid).tableName;

/** Folder paths (`/1/2`) of the folders selected by id or name; subfolders match by prefix. */
async function folderPaths(strapi: any, idsOrNames: Array<number | string>): Promise<string[]> {
  if (!idsOrNames.length) return [];
  const ids = idsOrNames.filter((v) => /^\d+$/.test(String(v))).map(Number);
  const names = idsOrNames.map(String);
  const folders: Array<{ path: string }> = await strapi.db.query(FOLDER_UID).findMany({
    where: { $or: [{ id: { $in: ids } }, { name: { $in: names } }] },
  });
  return folders.map((f) => f.path);
}

/** Knex query for Aday files (before select/pagination). */
async function candidateQuery(strapi: any, filters: CandidateFilters) {
  const settings = await resolveSettings(strapi);
  const excluded = await folderPaths(strapi, settings.excludedFolders);
  const files = tableOf(strapi, FILE_UID);
  const pairs = tableOf(strapi, PAIR_UID);
  const knex = strapi.db.connection;

  const mimes = filters.type ? MIME_BY_TYPE[filters.type] ?? [] : ALL_MIMES;
  const q = knex(files)
    .whereIn(`${files}.mime`, mimes)
    .whereNotExists(function (this: any) {
      this.select(knex.raw('1')).from(pairs).whereRaw(`${pairs}.original_id = ${files}.id`);
    });

  for (const p of excluded) {
    q.where(function (this: any) {
      this.whereNull(`${files}.folder_path`).orWhereNot(function (this: any) {
        this.where(`${files}.folder_path`, p).orWhere(`${files}.folder_path`, 'like', `${p}/%`);
      });
    });
  }
  if (filters.folder !== undefined) {
    const [path] = await folderPaths(strapi, [filters.folder]);
    if (!path) q.whereRaw('1 = 0');
    else {
      q.where(function (this: any) {
        this.where(`${files}.folder_path`, path).orWhere(`${files}.folder_path`, 'like', `${path}/%`);
      });
    }
  }
  if (filters.minSize !== undefined) q.where(`${files}.size`, '>=', filters.minSize);
  if (filters.maxSize !== undefined) q.where(`${files}.size`, '<=', filters.maxSize);
  return { q, files };
}

const publicFile = (f: any) => ({
  id: f.id,
  name: f.name,
  ext: f.ext,
  mime: f.mime,
  size: f.size,
  width: f.width,
  height: f.height,
  url: f.url,
  folderPath: f.folderPath,
  createdAt: f.createdAt,
});

export async function listCandidates(strapi: any, filters: CandidateFilters, { page, pageSize }: CandidatePage) {
  const { q, files } = await candidateQuery(strapi, filters);
  const [{ total }] = await q.clone().count({ total: '*' });
  const rows: Array<{ id: number }> = await q
    .clone()
    .select(`${files}.id`)
    .orderBy(`${files}.id`, 'asc')
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const found: any[] = rows.length
    ? await strapi.db.query(FILE_UID).findMany({ where: { id: { $in: rows.map((r) => r.id) } } })
    : [];
  const byId = new Map(found.map((f) => [f.id, f]));
  return {
    data: rows.map((r) => publicFile(byId.get(r.id))),
    pagination: { page, pageSize, total: Number(total), pageCount: Math.ceil(Number(total) / pageSize) },
  };
}

/** Ids of every Aday matching the filters (the "hepsi" selection). */
export async function candidateIds(strapi: any, filters: CandidateFilters): Promise<number[]> {
  const { q, files } = await candidateQuery(strapi, filters);
  const rows: Array<{ id: number }> = await q.select(`${files}.id`).orderBy(`${files}.id`, 'asc');
  return rows.map((r) => r.id);
}

/** Of the requested ids, the ones that are Aday right now (order kept). */
export async function onlyCandidates(strapi: any, ids: number[]): Promise<number[]> {
  const { q, files } = await candidateQuery(strapi, {});
  const rows: Array<{ id: number }> = await q.whereIn(`${files}.id`, ids).select(`${files}.id`);
  const ok = new Set(rows.map((r) => r.id));
  return ids.filter((id) => ok.has(id));
}
