import { createLazyBulkConversionJob, type BulkConversionJob } from '@strapi-plugin-webpify/core';
import { isCandidate } from './candidates';
import { FILE_UID } from './content-types';
import { migrateFile } from './migrate';
import { resolveSettings } from './settings';

/** Thin Strapi v4 adapter over core's Bulk conversion job module (ADR 0006). */
export function createBulkJob(strapi: any): BulkConversionJob {
  return createLazyBulkConversionJob({
    getKnex: () => strapi.db.connection,
    getMetadata: () => strapi.db.metadata,
    fileUid: FILE_UID,
    processItem: (fileId, jobId, params) => migrateFile(strapi, fileId, jobId, params),
    isCandidate: (fileId) => isCandidate(strapi, fileId),
    settings: () => resolveSettings(strapi),
    getMemoryProbe: () => strapi.config.get('plugin.webpify.memoryProbe'),
    logError: (message) => strapi.log.error(message),
  });
}
