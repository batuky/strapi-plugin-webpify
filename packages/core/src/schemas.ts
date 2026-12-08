/**
 * Shared Strapi content-type schemas for the plugin's internal tables.
 *
 * Defined once in core without importing Strapi so v4 and v5 register identical
 * table and column names. File ids stay plain integers (not relations) so
 * deleting a Strapi upload file never cascades into Pair or job-item records.
 */

export const PAIR_UID = 'plugin::webpify.pair';
export const JOB_UID = 'plugin::webpify.job';
export const JOB_ITEM_UID = 'plugin::webpify.job-item';
export const LOCK_UID = 'plugin::webpify.lock';

export interface ContentTypeAttribute {
  type: 'integer' | 'biginteger' | 'string' | 'text' | 'json';
  required?: boolean;
  unique?: boolean;
  default?: string | number;
}

export interface ContentTypeSchema {
  kind: 'collectionType';
  collectionName: string;
  info: {
    singularName: string;
    pluralName: string;
    displayName: string;
  };
  options: {
    draftAndPublish: false;
  };
  pluginOptions: {
    'content-manager': { visible: false };
    'content-type-builder': { visible: false };
  };
  attributes: Record<string, ContentTypeAttribute>;
}

export interface ContentTypeDefinition {
  schema: ContentTypeSchema;
}

export interface WebpifyContentTypes {
  pair: ContentTypeDefinition;
  job: ContentTypeDefinition;
  'job-item': ContentTypeDefinition;
  lock: ContentTypeDefinition;
}

const collection = (
  singularName: string,
  pluralName: string,
  attributes: Record<string, ContentTypeAttribute>,
): ContentTypeDefinition => ({
  schema: {
    kind: 'collectionType',
    collectionName: `webpify_${pluralName.replace(/-/g, '_')}`,
    info: { singularName, pluralName, displayName: `Webpify ${singularName}` },
    options: { draftAndPublish: false },
    pluginOptions: {
      'content-manager': { visible: false },
      'content-type-builder': { visible: false },
    },
    attributes: Object.fromEntries(Object.entries(attributes).map(([k, v]) => [k, { ...v }])),
  },
});

export function createContentTypes(): WebpifyContentTypes {
  return {
    pair: collection('pair', 'pairs', {
      originalId: { type: 'integer', required: true, unique: true },
      webpId: { type: 'integer', required: true },
      jobId: { type: 'integer' },
      originalBytes: { type: 'biginteger' },
      webpBytes: { type: 'biginteger' },
      migratedUsageCount: { type: 'integer', default: 0 },
    }),
    job: collection('job', 'jobs', {
      status: { type: 'string', required: true, default: 'queued' },
      pauseReason: { type: 'string' },
      params: { type: 'json' },
    }),
    'job-item': collection('job-item', 'job-items', {
      jobId: { type: 'integer', required: true },
      fileId: { type: 'integer', required: true },
      status: { type: 'string', required: true, default: 'pending' },
      reason: { type: 'text' },
    }),
    lock: collection('lock', 'locks', {
      name: { type: 'string', required: true, unique: true },
      ownerId: { type: 'string', required: true },
      heartbeatAt: { type: 'biginteger', required: true },
      expiresAt: { type: 'biginteger', required: true },
    }),
  };
}
