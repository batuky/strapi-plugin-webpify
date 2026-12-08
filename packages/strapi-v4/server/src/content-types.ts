import {
  createContentTypes,
  JOB_ITEM_UID,
  JOB_UID,
  LOCK_UID,
  PAIR_UID,
} from '@strapi-plugin-webpify/core';

export const contentTypes = createContentTypes();

export { JOB_ITEM_UID, JOB_UID, LOCK_UID, PAIR_UID };
export const FILE_UID = 'plugin::upload.file';
export const FOLDER_UID = 'plugin::upload.folder';

/**
 * Ensures a real DB-level unique index on `webpify_pairs(original_id)` so inserting
 * a second Pair for the same Original is rejected by the database.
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
