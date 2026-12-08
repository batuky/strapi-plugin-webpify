import { describe, expect, it } from 'vitest';
import {
  createContentTypes,
  JOB_ITEM_UID,
  JOB_UID,
  LOCK_UID,
  PAIR_UID,
} from '../src/index';

describe('shared content-type schemas', () => {
  it('exports the plugin content-type UIDs', () => {
    expect(PAIR_UID).toBe('plugin::webpify.pair');
    expect(JOB_UID).toBe('plugin::webpify.job');
    expect(JOB_ITEM_UID).toBe('plugin::webpify.job-item');
    expect(LOCK_UID).toBe('plugin::webpify.lock');
  });

  it('defines pair, job, job-item, and lock schemas with unified attributes and table names', () => {
    const ct = createContentTypes();
    expect(Object.keys(ct).sort()).toEqual(['job', 'job-item', 'lock', 'pair']);

    for (const [key, entry] of Object.entries(ct)) {
      expect(entry.schema.kind).toBe('collectionType');
      expect(entry.schema.options).toEqual({ draftAndPublish: false });
      expect(entry.schema.pluginOptions).toEqual({
        'content-manager': { visible: false },
        'content-type-builder': { visible: false },
      });
      expect(entry.schema.info.singularName).toBe(key);
    }

    expect(ct.pair.schema.collectionName).toBe('webpify_pairs');
    expect(ct.pair.schema.attributes).toEqual({
      originalId: { type: 'integer', required: true, unique: true },
      webpId: { type: 'integer', required: true },
      jobId: { type: 'integer' },
      originalBytes: { type: 'biginteger' },
      webpBytes: { type: 'biginteger' },
      migratedUsageCount: { type: 'integer', default: 0 },
    });

    expect(ct.job.schema.collectionName).toBe('webpify_jobs');
    expect(ct.job.schema.attributes).toEqual({
      status: { type: 'string', required: true, default: 'queued' },
      pauseReason: { type: 'string' },
      params: { type: 'json' },
    });

    expect(ct['job-item'].schema.collectionName).toBe('webpify_job_items');
    expect(ct['job-item'].schema.attributes).toEqual({
      jobId: { type: 'integer', required: true },
      fileId: { type: 'integer', required: true },
      status: { type: 'string', required: true, default: 'pending' },
      reason: { type: 'text' },
    });

    expect(ct.lock.schema.collectionName).toBe('webpify_locks');
    expect(ct.lock.schema.attributes).toEqual({
      name: { type: 'string', required: true, unique: true },
      ownerId: { type: 'string', required: true },
      heartbeatAt: { type: 'biginteger', required: true },
      expiresAt: { type: 'biginteger', required: true },
    });
  });

  it('returns fresh schema objects on each call so Strapi mutations do not leak across instances', () => {
    const a = createContentTypes();
    const b = createContentTypes();
    (a.pair.schema.attributes as Record<string, unknown>).extra = { type: 'string' };
    expect((b.pair.schema.attributes as Record<string, unknown>).extra).toBeUndefined();
  });
});
