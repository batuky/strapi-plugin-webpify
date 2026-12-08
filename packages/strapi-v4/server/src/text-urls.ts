import { rewriteUrls, type UrlMap, type UrlSource } from '@strapi-plugin-webpify/core';
import type { UsageRow } from './usage';

/** Rows read per query while scanning a table (the whole table is never held in memory). */
export const PAGE_SIZE = 500;

const TEXT_TYPES = new Set(['string', 'text', 'richtext', 'json', 'blocks']);

interface TextColumn {
  column: string;
  json: boolean;
}

interface TextTable {
  uid: string;
  table: string;
  columns: TextColumn[];
}

function attributeType(strapi: any, meta: any, name: string, attr: any): string | undefined {
  if (attr?.type !== 'customField') return attr?.type;
  const metaType = meta.attributes?.[name]?.type;
  if (metaType) return metaType;
  try {
    return strapi.customFields?.get(attr.customField)?.type;
  } catch {
    return undefined;
  }
}

/**
 * Every table that can hold text Usages: api content types and all components
 * (nested and dynamic-zone ones included), limited to their text-like columns.
 * Custom fields (e.g. CKEditor) backed by richtext/text/string/json are included.
 */
export function textTables(strapi: any): TextTable[] {
  const schemas: Array<[string, any]> = [
    ...Object.entries<any>(strapi.contentTypes).filter(([uid]) => uid.startsWith('api::')),
    ...Object.entries<any>(strapi.components),
  ];
  const tables: TextTable[] = [];
  for (const [uid, schema] of schemas) {
    const meta = strapi.db.metadata.get(uid);
    if (!meta) continue;
    const columns: TextColumn[] = [];
    for (const [name, attr] of Object.entries<any>(schema.attributes ?? {})) {
      const type = attributeType(strapi, meta, name, attr);
      if (!type || !TEXT_TYPES.has(type)) continue;
      const column = meta.attributes?.[name]?.columnName as string | undefined;
      if (column) columns.push({ column, json: type === 'json' || type === 'blocks' });
    }
    if (columns.length) tables.push({ uid, table: meta.tableName, columns });
  }
  return tables;
}

function decodeColumn(raw: unknown, json: boolean): { value: unknown; ok: boolean } {
  if (raw === null || raw === undefined) return { value: raw, ok: false };
  if (json && typeof raw === 'string') {
    try {
      return { value: JSON.parse(raw), ok: true };
    } catch {
      return { value: raw, ok: true };
    }
  }
  return { value: raw, ok: true };
}

async function forEachPage(
  db: any,
  { table, columns }: TextTable,
  visit: (rows: Array<Record<string, any>>) => Promise<void>,
): Promise<void> {
  const cols = columns.map((c) => c.column);
  let lastId = 0;
  for (;;) {
    const page: Array<Record<string, any>> = await db(table)
      .where('id', '>', lastId)
      .orderBy('id', 'asc')
      .limit(PAGE_SIZE)
      .select('id', ...cols);
    if (!page.length) break;
    await visit(page);
    lastId = page[page.length - 1]!.id;
  }
}

/**
 * Rewrites Original URLs to WebP-copy URLs in every text column, paging each
 * table by primary key. Runs on the caller's transaction so a failing file
 * rolls the text changes back with everything else. Returns the rows that
 * changed (same shape as moved media usages) so entries can be resolved.
 */
export async function rewriteTextUsages(
  strapi: any,
  trx: any,
  urlMap: UrlMap,
): Promise<Array<Pick<UsageRow, 'related_id' | 'related_type'>>> {
  const changedRows: Array<Pick<UsageRow, 'related_id' | 'related_type'>> = [];
  for (const spec of textTables(strapi)) {
    await forEachPage(trx, spec, async (page) => {
      for (const row of page) {
        const update: Record<string, unknown> = {};
        for (const { column, json } of spec.columns) {
          const decoded = decodeColumn(row[column], json);
          if (!decoded.ok) continue;
          const res = rewriteUrls(decoded.value, urlMap);
          if (res.changed) update[column] = json ? JSON.stringify(res.value) : res.value;
        }
        if (Object.keys(update).length) {
          await trx(spec.table).where('id', row.id).update(update);
          changedRows.push({ related_id: row.id, related_type: spec.uid });
        }
      }
    });
  }
  return changedRows;
}

/**
 * Counts text fields (columns) across all content types and components that
 * contain any of the file's main or format URLs, paged by primary key.
 */
export async function countTextUsages(strapi: any, file: UrlSource): Promise<number> {
  const probeMap: UrlMap = {};
  if (file.url) probeMap[file.url] = `${file.url}\0`;
  for (const fmt of Object.values(file.formats ?? {})) {
    if (fmt?.url) probeMap[fmt.url] = `${fmt.url}\0`;
  }
  if (!Object.keys(probeMap).length) return 0;

  let count = 0;
  const db = strapi.db.connection;
  for (const spec of textTables(strapi)) {
    await forEachPage(db, spec, async (page) => {
      for (const row of page) {
        for (const { column, json } of spec.columns) {
          const decoded = decodeColumn(row[column], json);
          if (!decoded.ok) continue;
          if (rewriteUrls(decoded.value, probeMap).changed) count += 1;
        }
      }
    });
  }
  return count;
}
