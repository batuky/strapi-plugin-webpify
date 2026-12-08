import v8 from 'node:v8';
import {
  createBulkConversionJob,
  type BulkConversionJob,
  type BulkJobTables,
} from '@strapi-plugin-webpify/core';
import { isCandidate } from './candidates';
import { FILE_UID, JOB_ITEM_UID, JOB_UID, LOCK_UID } from './content-types';
import { migrateFile } from './migrate';
import { resolveSettings } from './settings';

const tableOf = (strapi: any, uid: string): string => strapi.db.metadata.get(uid).tableName;
const colOf = (strapi: any, uid: string, attr: string, fallback: string): string =>
  strapi.db.metadata.get(uid)?.attributes?.[attr]?.columnName ?? fallback;

function resolveStrapiTables(strapi: any): BulkJobTables {
  return {
    jobs: {
      table: tableOf(strapi, JOB_UID),
      columns: {
        id: colOf(strapi, JOB_UID, 'id', 'id'),
        status: colOf(strapi, JOB_UID, 'status', 'status'),
        pauseReason: colOf(strapi, JOB_UID, 'pauseReason', 'pause_reason'),
        params: colOf(strapi, JOB_UID, 'params', 'params'),
      },
    },
    jobItems: {
      table: tableOf(strapi, JOB_ITEM_UID),
      columns: {
        id: colOf(strapi, JOB_ITEM_UID, 'id', 'id'),
        jobId: colOf(strapi, JOB_ITEM_UID, 'jobId', 'job_id'),
        fileId: colOf(strapi, JOB_ITEM_UID, 'fileId', 'file_id'),
        status: colOf(strapi, JOB_ITEM_UID, 'status', 'status'),
        reason: colOf(strapi, JOB_ITEM_UID, 'reason', 'reason'),
      },
    },
    locks: {
      table: tableOf(strapi, LOCK_UID),
      columns: {
        name: colOf(strapi, LOCK_UID, 'name', 'name'),
        ownerId: colOf(strapi, LOCK_UID, 'ownerId', 'owner_id'),
        heartbeatAt: colOf(strapi, LOCK_UID, 'heartbeatAt', 'heartbeat_at'),
        expiresAt: colOf(strapi, LOCK_UID, 'expiresAt', 'expires_at'),
      },
    },
    files: {
      table: tableOf(strapi, FILE_UID),
      columns: {
        id: colOf(strapi, FILE_UID, 'id', 'id'),
        name: colOf(strapi, FILE_UID, 'name', 'name'),
      },
    },
  };
}

/** Thin Strapi v4 adapter over core's Bulk conversion job module (ADR 0006). */
export function createBulkJob(strapi: any): BulkConversionJob {
  let instance: BulkConversionJob | null = null;
  const get = (): BulkConversionJob => {
    if (!instance) {
      const injectedProbe = strapi.config.get('plugin.webpify.memoryProbe');
      const readInjected =
        typeof injectedProbe === 'function'
          ? () => injectedProbe()
          : injectedProbe && typeof injectedProbe.read === 'function'
            ? () => injectedProbe.read()
            : undefined;
      const memoryProbe = readInjected
        ? {
            read() {
              const reading = readInjected();
              if (
                reading &&
                typeof reading.used === 'number' &&
                typeof reading.limit === 'number' &&
                reading.limit > 0
              ) {
                return reading;
              }
              const s = v8.getHeapStatistics();
              return { used: s.used_heap_size, limit: s.heap_size_limit };
            },
          }
        : undefined;

      instance = createBulkConversionJob({
        knex: strapi.db.connection,
        tables: resolveStrapiTables(strapi),
        processItem: (fileId, jobId) => migrateFile(strapi, fileId, jobId),
        isCandidate: (fileId) => isCandidate(strapi, fileId),
        settings: () => resolveSettings(strapi),
        memoryProbe,
        onError: (jobId, err) => {
          const message = err instanceof Error ? err.message : String(err);
          strapi.log.error(`[webpify] job ${jobId} crashed: ${message}`);
        },
      });
    }
    return instance;
  };

  return {
    create: (fileIds, params) => get().create(fileIds, params),
    control: (jobId, action) => get().control(jobId, action),
    view: (jobId) => get().view(jobId),
    list: (limit) => get().list(limit),
    start: () => get().start(),
    stop: (opts) => (instance ? instance.stop(opts) : Promise.resolve()),
  };
}
