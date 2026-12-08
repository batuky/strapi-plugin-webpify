import { FILE_UID } from './content-types';
import { countTextUsages } from './text-urls';

/**
 * Media-field usages live in one morph join table (`files_related_morphs`; the
 * name differs per Strapi version, so it is read from the db metadata). Moving
 * a usage is a single UPDATE of `file_id`: owner, field and order stay as they
 * are, which keeps gallery order (ADR 0003).
 */
export interface UsageRow {
  id: number;
  related_id: number;
  related_type: string;
}

export interface Entry {
  uid: string;
  id: number;
}

const morphTable = (strapi: any): string =>
  strapi.db.metadata.get(FILE_UID).attributes.related.joinTable.name;

export interface UsageBreakdown {
  media: number;
  text: number;
  total: number;
}

/** Counts every Usage of `fileId` split into media-field morph rows and in-text URL occurrences. */
export async function countUsageBreakdown(strapi: any, fileId: number): Promise<UsageBreakdown> {
  const table = morphTable(strapi);
  const [{ count }] = await strapi.db.connection(table).where('file_id', fileId).count({ count: '*' });
  const media = Number(count);
  const file = await strapi.db.query(FILE_UID).findOne({ where: { id: fileId } });
  const text = file ? await countTextUsages(strapi, file) : 0;
  return { media, text, total: media + text };
}

/** Counts every Usage of `fileId`: media-field morph rows plus in-text URL occurrences. */
export async function countUsages(strapi: any, fileId: number): Promise<number> {
  return (await countUsageBreakdown(strapi, fileId)).total;
}

/** Moves every media-field usage of `fromFileId` to `toFileId`; returns the rows that moved. */
export async function moveUsages(
  strapi: any,
  trx: any,
  fromFileId: number,
  toFileId: number,
): Promise<UsageRow[]> {
  const table = morphTable(strapi);
  const rows: UsageRow[] = await trx(table)
    .where('file_id', fromFileId)
    .select('id', 'related_id', 'related_type');
  if (rows.length) await trx(table).where('file_id', fromFileId).update({ file_id: toFileId });
  return rows;
}

interface OwnerLink {
  table: string;
  ownerUid: string;
  ownerColumn: string;
  componentIdColumn: string;
  componentTypeColumn: string;
}

/** For a component uid, every (owner schema, join table) that can embed it. */
function ownerLinks(strapi: any, componentUid: string): OwnerLink[] {
  const links: OwnerLink[] = [];
  const schemas: Array<[string, any]> = [
    ...Object.entries<any>(strapi.contentTypes),
    ...Object.entries<any>(strapi.components),
  ];
  for (const [ownerUid, schema] of schemas) {
    for (const [name, attr] of Object.entries<any>(schema.attributes ?? {})) {
      const embeds =
        (attr.type === 'component' && attr.component === componentUid) ||
        (attr.type === 'dynamiczone' && (attr.components ?? []).includes(componentUid));
      if (!embeds) continue;
      const join = strapi.db.metadata.get(ownerUid)?.attributes?.[name]?.joinTable;
      if (!join) continue;
      links.push({
        table: join.name,
        ownerUid,
        ownerColumn: join.joinColumn.name,
        componentIdColumn: (join.morphColumn?.idColumn ?? join.inverseJoinColumn).name,
        componentTypeColumn: join.morphColumn?.typeColumn.name ?? 'component_type',
      });
    }
  }
  return links;
}

/**
 * Entries (content-type rows) that own the given usages. Component usages are
 * walked back through the component link tables, nested components included.
 */
export async function resolveEntries(strapi: any, rows: Array<Pick<UsageRow, 'related_id' | 'related_type'>>): Promise<Entry[]> {
  const found = new Map<string, Entry>();
  const seen = new Set<string>();

  const visit = async (uid: string, id: number, depth: number): Promise<void> => {
    const key = `${uid}#${id}`;
    if (seen.has(key) || depth > 10) return;
    seen.add(key);
    if (strapi.contentTypes[uid]) {
      found.set(key, { uid, id });
      return;
    }
    for (const link of ownerLinks(strapi, uid)) {
      const owners: Array<Record<string, number>> = await strapi.db
        .connection(link.table)
        .where(link.componentTypeColumn, uid)
        .where(link.componentIdColumn, id)
        .select(link.ownerColumn);
      for (const o of owners) await visit(link.ownerUid, o[link.ownerColumn]!, depth + 1);
    }
  };

  for (const r of rows) await visit(r.related_type, r.related_id, 0);
  return [...found.values()].sort((a, b) => (a.uid === b.uid ? a.id - b.id : a.uid.localeCompare(b.uid)));
}
