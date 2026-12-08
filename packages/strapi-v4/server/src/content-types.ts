/**
 * Plugin data model (hidden from the Content Manager and Content-Type Builder).
 *
 * - pair:     Orijinal -> WebP kopyası bağı. File ids are plain integers (not
 *             relations) so deleting a file never cascades into the Pair record;
 *             #18 (delete / rollback) decides what a dangling Pair means.
 * - job:      one bulk conversion run. `status`/`pauseReason` mirror the core
 *             runner's JobState so #16 can resume after a restart.
 * - job-item: one file of a job; `fileId` is unique per job.
 */
const hidden = {
  'content-manager': { visible: false },
  'content-type-builder': { visible: false },
};

const collection = (singularName: string, pluralName: string, attributes: Record<string, unknown>) => ({
  schema: {
    kind: 'collectionType',
    collectionName: `webpify_${pluralName.replace(/-/g, '_')}`,
    info: { singularName, pluralName, displayName: `Webpify ${singularName}` },
    options: { draftAndPublish: false },
    pluginOptions: hidden,
    attributes,
  },
});

export const contentTypes = {
  pair: collection('pair', 'pairs', {
    originalId: { type: 'integer', required: true },
    webpId: { type: 'integer', required: true },
    jobId: { type: 'integer' },
    originalBytes: { type: 'biginteger' },
    webpBytes: { type: 'biginteger' },
  }),
  job: collection('job', 'jobs', {
    status: { type: 'string', required: true, default: 'queued' },
    pauseReason: { type: 'string' },
    owner: { type: 'string' },
    options: { type: 'json' },
  }),
  'job-item': collection('job-item', 'job-items', {
    jobId: { type: 'integer', required: true },
    fileId: { type: 'integer', required: true },
    status: { type: 'string', required: true, default: 'pending' },
    reason: { type: 'text' },
  }),
  lock: collection('lock', 'locks', {
    name: { type: 'string', required: true, unique: true },
    owner: { type: 'string', required: true },
    jobId: { type: 'integer' },
    expiresAt: { type: 'biginteger', required: true },
  }),
};

export const PAIR_UID = 'plugin::webpify.pair';
export const JOB_UID = 'plugin::webpify.job';
export const JOB_ITEM_UID = 'plugin::webpify.job-item';
export const LOCK_UID = 'plugin::webpify.lock';
export const FILE_UID = 'plugin::upload.file';
export const FOLDER_UID = 'plugin::upload.folder';
