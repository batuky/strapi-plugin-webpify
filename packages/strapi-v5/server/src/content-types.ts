const hidden = {
  'content-manager': { visible: false },
  'content-type-builder': { visible: false },
};

const schema = (singular: string, plural: string, attributes: Record<string, unknown>) => ({
  schema: {
    kind: 'collectionType',
    collectionName: `webpify_${plural.replace(/-/g, '_')}`,
    info: { singularName: singular, pluralName: plural, displayName: `Webpify ${singular}` },
    options: { draftAndPublish: false },
    pluginOptions: hidden,
    attributes,
  },
});

/**
 * Plugin data model (ids are plain integers on purpose: the upload `file` rows are owned by
 * Strapi and must stay deletable without relation constraints from the plugin).
 *
 * - pair: a recorded Original -> WebP copy link (Pair).
 * - job: a bulk conversion run (status survives restarts; #17 builds on it).
 * - job-item: one file of a job; `fileId` is the Original, `reason` explains skipped/failed.
 */
export const contentTypes = {
  pair: schema('pair', 'pairs', {
    originalId: { type: 'integer', required: true },
    webpId: { type: 'integer', required: true },
    usageCount: { type: 'integer', default: 0 },
  }),
  job: schema('job', 'jobs', {
    status: { type: 'string', required: true },
    pauseReason: { type: 'string' },
    params: { type: 'json' },
  }),
  'job-item': schema('job-item', 'job-items', {
    jobId: { type: 'integer', required: true },
    fileId: { type: 'integer', required: true },
    status: { type: 'string', required: true },
    reason: { type: 'text' },
  }),
  lock: schema('lock', 'locks', {
    name: { type: 'string', required: true, unique: true },
    ownerId: { type: 'string', required: true },
    heartbeatAt: { type: 'biginteger', required: true },
    expiresAt: { type: 'biginteger', required: true },
  }),
};
