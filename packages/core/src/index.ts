export const PLUGIN_NAME = 'webpify';

export { convertImage } from './convert';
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
