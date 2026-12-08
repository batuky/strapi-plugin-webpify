import { FILE_UID } from './candidates';

/**
 * Media-field Usages live in the upload plugin's morph table (ADR 0003). Draft and published
 * rows (and every component row) each own separate morph rows, so a single UPDATE moves all.
 */
export interface UsageEntry {
  uid: string;
  id: number;
  documentId?: string;
}

const morphTable = (strapi: any): string =>
  strapi.db.metadata.get(FILE_UID).attributes.related.joinTable.name;

/** [table, ownerUid] for every component / dynamic-zone link table (columns entity_id, cmp_id, component_type). */
function componentLinks(strapi: any): Array<{ table: string; ownerUid: string }> {
  const links: Array<{ table: string; ownerUid: string }> = [];
  const models: Record<string, any> = { ...strapi.contentTypes, ...strapi.components };
  for (const [uid, model] of Object.entries(models)) {
    for (const [name, attr] of Object.entries<any>(model.attributes ?? {})) {
      if (attr.type !== 'component' && attr.type !== 'dynamiczone') continue;
      const table = strapi.db.metadata.get(uid)?.attributes?.[name]?.joinTable?.name;
      if (table) links.push({ table, ownerUid: uid });
    }
  }
  return links;
}

/** Entries (content type rows) that own at least one Usage of the file, directly or via components. */
export async function findUsageEntries(strapi: any, fileId: number, trx?: any): Promise<UsageEntry[]> {
  // Raw queries are not transaction-aware: inside db.transaction() pass its `trx` (SQLite has one connection).
  const knex = (t: string) => (trx ? trx(t) : strapi.db.getConnection(t));
  const rows = await knex(morphTable(strapi)).where({ file_id: fileId }).select('related_id', 'related_type');
  const links = componentLinks(strapi);

  const found = new Map<string, UsageEntry>();
  const seen = new Set<string>();
  const visit = async (uid: string, id: number): Promise<void> => {
    const key = `${uid}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (strapi.contentTypes[uid]) {
      found.set(key, { uid, id });
      return;
    }
    if (!strapi.components[uid]) return;
    for (const { table, ownerUid } of links) {
      const owners = await knex(table).where({ component_type: uid, cmp_id: id }).select('entity_id');
      for (const o of owners) await visit(ownerUid, o.entity_id);
    }
  };
  for (const r of rows) await visit(r.related_type, r.related_id);

  const byUid = new Map<string, number[]>();
  for (const e of found.values()) byUid.set(e.uid, [...(byUid.get(e.uid) ?? []), e.id]);
  for (const [uid, ids] of byUid) {
    const records = await strapi.db.query(uid).findMany({ where: { id: { $in: ids } }, select: ['id', 'documentId'] });
    for (const rec of records) {
      const entry = found.get(`${uid}:${rec.id}`);
      if (entry && rec.documentId) entry.documentId = rec.documentId;
    }
  }
  return [...found.values()];
}

/** Points every media-field Usage of `from` at `to`; keeps field, order and owner. Returns rows moved. */
export async function moveUsages(strapi: any, from: number, to: number, trx?: any): Promise<number> {
  const table = morphTable(strapi);
  return (trx ? trx(table) : strapi.db.getConnection(table)).where({ file_id: from }).update({ file_id: to });
}
