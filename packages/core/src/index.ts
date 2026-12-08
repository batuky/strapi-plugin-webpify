export const PLUGIN_NAME = 'webpify';

export { buildUrlMap, rewriteUrls } from './rewrite';
export type { RewriteResult, UrlMap, UrlSource } from './rewrite';
export { convertImage } from './convert';
export type {
  ConvertOptions,
  ConvertResult,
  ConvertedResult,
  SkipReason,
  SkippedResult,
} from './convert';
