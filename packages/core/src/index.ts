export const PLUGIN_NAME = 'webpify';

export { buildUrlMap, rewriteUrls } from './rewrite';
export type { RewriteResult, UrlMap, UrlSource } from './rewrite';
export { configureSharp, convertImage } from './convert';
export type {
  ConvertOptions,
  ConvertResult,
  ConvertedResult,
  SkipReason,
  SkippedResult,
} from './convert';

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
