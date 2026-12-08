import {
  createContentTypes,
  JOB_ITEM_UID,
  JOB_UID,
  LOCK_UID,
  PAIR_UID,
} from '@strapi-plugin-webpify/core';

export { JOB_ITEM_UID, JOB_UID, LOCK_UID, PAIR_UID };

export const contentTypes = createContentTypes();

/**
 * Strapi v5 does not create a SQL UNIQUE index for `unique: true` on collectionType attributes.
 * Ensure a real DB-level unique index on `original_id` so two Pairs for the same Original are
 * rejected by the database.
 */
export async function ensurePairUniqueIndex(strapi: any): Promise<void> {
  const meta = strapi.db.metadata.get(PAIR_UID);
  const table = meta.tableName as string;
  const originalIdCol = meta.attributes.originalId?.columnName ?? 'original_id';
  try {
    await strapi.db.connection.schema.alterTable(table, (t: any) => {
      t.unique([originalIdCol], { indexName: `${table}_${originalIdCol}_uidx` });
    });
  } catch {
    /* index already exists */
  }
}
