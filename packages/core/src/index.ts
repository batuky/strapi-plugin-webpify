export const PLUGIN_NAME = 'webpify';

export { buildUrlMap, rewriteUrls } from './rewrite';
export type { RewriteResult, UrlMap, UrlSource } from './rewrite';
export {
  configureSharp,
  convertImage,
  exceedsMaxSyncMB,
  isLosslessForMime,
  readOriginalWithinLimit,
} from './convert';
export type {
  ConvertOptions,
  ConvertResult,
  ConvertedResult,
  MetadataMode,
  OriginalSource,
  ReadOriginalResult,
  SkipReason,
  SkippedResult,
} from './convert';

export { buildSkippedPreview, parsePreviewOptions, renderPreview } from './preview';
export type {
  ParsedPreviewOptions,
  ParsePreviewOptionsResult,
  PreviewConvertedResult,
  PreviewMode,
  PreviewResult,
  PreviewSkippedResult,
} from './preview';

export { createContentTypes, JOB_ITEM_UID, JOB_UID, LOCK_UID, PAIR_UID } from './schemas';
export type {
  ContentTypeAttribute,
  ContentTypeDefinition,
  ContentTypeSchema,
  WebpifyContentTypes,
} from './schemas';

export {
  createBulkConversionJob,
  createLazyBulkConversionJob,
  DEFAULT_JOB_SETTINGS,
  DEFAULT_JOB_TABLES,
  ensurePairUniqueIndex,
  extractJobConversionOptions,
  mergeConversionOptions,
  normalizeMemoryProbe,
  pickConversionOptions,
  resolveBulkJobTables,
  validateConversionOptions,
} from './bulk-job';
export type {
  BulkConversionJob,
  BulkConversionJobOptions,
  BulkJobSettings,
  BulkJobTables,
  ConversionOptionsOverride,
  EnsurePairUniqueIndexOptions,
  JobClock,
  JobControlAction,
  JobCounts,
  JobItemView,
  JobView,
  LazyBulkConversionJobOptions,
  ResolvedConversionOptions,
  TableMetadataEntry,
  TableMetadataPort,
} from './bulk-job';

export { createJobRunner } from './runner';
export type {
  Clock,
  ItemOutcome,
  ItemStatus,
  JobItem,
  JobLock,
  JobRunner,
  JobState,
  JobStatus,
  JobStore,
  MemoryProbe,
  PauseReason,
  RunnerOptions,
} from './runner';
