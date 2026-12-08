import { buildUrlMap, rewriteUrls, type UrlMap, type UrlSource } from '@strapi-plugin-webpify/core';

const TEXT_TYPES = new Set(['richtext', 'blocks', 'text', 'string', 'json']);
const JSON_TYPES = new Set(['json', 'blocks']);
const SKIP_ATTRS = new Set(['documentId', 'locale']);

export const DEFAULT_PAGE_SIZE = 500;

export interface TextColumn {
  columnName: string;
  isJson: boolean;
}

export interface ScannableTable {
  uid: string;
  table: string;
  columns: TextColumn[];
}

export interface TextOwner {
  uid: string;
  id: number;
}

export interface TextRewriteSummary {
  count: number;
  owners: TextOwner[];
}

/**
 * Discovers user content-type (`api::*`) and component tables that have text/string/richtext/blocks/json columns.
 * Custom fields backed by those underlying DB types are automatically included via `strapi.db.metadata`.
 */
export function scannableTables(strapi: any): ScannableTable[] {
  const uids: string[] = [
    ...Object.keys(strapi.contentTypes ?? {}).filter((uid) => uid.startsWith('api::')),
    ...Object.keys(strapi.components ?? {}),
  ];
  const tables: ScannableTable[] = [];

  for (const uid of uids) {
    const meta = strapi.db.metadata.get(uid);
    if (!meta?.tableName || !meta.attributes) continue;

    const columns: TextColumn[] = [];
    for (const [attrName, attrMeta] of Object.entries<any>(meta.attributes)) {
      if (SKIP_ATTRS.has(attrName)) continue;
      if (!TEXT_TYPES.has(attrMeta?.type)) continue;
      columns.push({
        columnName: attrMeta.columnName ?? attrName,
        isJson: JSON_TYPES.has(attrMeta.type),
      });
    }
    if (columns.length > 0) {
      tables.push({ uid, table: meta.tableName, columns });
    }
  }

  return tables;
}

function rewriteCell(raw: unknown, isJson: boolean, urlMap: UrlMap): { changed: boolean; value: unknown } {
  if (raw === null || raw === undefined || raw === '') return { changed: false, value: raw };

  if (isJson) {
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        const res = rewriteUrls(parsed, urlMap);
        return res.changed ? { changed: true, value: JSON.stringify(res.value) } : { changed: false, value: raw };
      } catch {
        return rewriteUrls(raw, urlMap);
      }
    }
    if (typeof raw === 'object') {
      return rewriteUrls(raw, urlMap);
    }
    return { changed: false, value: raw };
  }

  if (typeof raw === 'string') {
    return rewriteUrls(raw, urlMap);
  }
  return { changed: false, value: raw };
}

/**
 * Scans all text/json/blocks columns across content types and components in pages of `pageSize` rows
 * directly in the database, rewriting Original main + format URLs to WebP copy URLs.
 * Hits both draft and published rows in v5. Runs inside `trx` when provided.
 */
export async function rewriteTextUrls(
  strapi: any,
  original: UrlSource,
  webp: UrlSource,
  trx?: any,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<TextRewriteSummary> {
  const urlMap = buildUrlMap(original, webp);
  if (Object.keys(urlMap).length === 0) return { count: 0, owners: [] };

  const knex = (t: string) => (trx ? trx(t) : strapi.db.getConnection(t));
  let count = 0;
  const owners: TextOwner[] = [];

  for (const { uid, table, columns } of scannableTables(strapi)) {
    const colNames = columns.map((c) => c.columnName);
    let lastId = 0;

    for (;;) {
      const rows: any[] = await knex(table)
        .select('id', ...colNames)
        .where('id', '>', lastId)
        .orderBy('id', 'asc')
        .limit(pageSize);
      if (rows.length === 0) break;
      lastId = rows[rows.length - 1].id;

      for (const row of rows) {
        const updates: Record<string, unknown> = {};
        let rowChanged = false;
        for (const col of columns) {
          const res = rewriteCell(row[col.columnName], col.isJson, urlMap);
          if (res.changed) {
            updates[col.columnName] = res.value;
            rowChanged = true;
            count++;
          }
        }
        if (rowChanged) {
          await knex(table).where({ id: row.id }).update(updates);
          owners.push({ uid, id: row.id });
        }
      }
    }
  }

  return { count, owners };
}

/**
 * Counts how many text/json/blocks column cells currently contain any main or format URL of `file`.
 * Paginated by `pageSize` rows per table.
 */
export async function countTextUrlUsages(
  strapi: any,
  file: UrlSource,
  trx?: any,
  pageSize = DEFAULT_PAGE_SIZE,
): Promise<number> {
  const probeMap: UrlMap = {};
  for (const url of Object.keys(buildUrlMap(file, file))) {
    probeMap[url] = '\0';
  }
  if (Object.keys(probeMap).length === 0) return 0;

  const knex = (t: string) => (trx ? trx(t) : strapi.db.getConnection(t));
  let count = 0;

  for (const { table, columns } of scannableTables(strapi)) {
    const colNames = columns.map((c) => c.columnName);
    let lastId = 0;

    for (;;) {
      const rows: any[] = await knex(table)
        .select('id', ...colNames)
        .where('id', '>', lastId)
        .orderBy('id', 'asc')
        .limit(pageSize);
      if (rows.length === 0) break;
      lastId = rows[rows.length - 1].id;

      for (const row of rows) {
        for (const col of columns) {
          if (rewriteCell(row[col.columnName], col.isJson, probeMap).changed) {
            count++;
          }
        }
      }
    }
  }

  return count;
}
