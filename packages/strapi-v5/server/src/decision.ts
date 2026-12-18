import type { MetadataMode } from '@strapi-plugin-webpify/core';

export interface UploadChoice {
  convert?: boolean;
  quality?: number;
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
}

export type KeepReason = 'replace' | 'disabled' | 'excluded-folder';

export interface UploadDecision {
  convert: boolean;
  reason?: KeepReason;
}

/**
 * Should this upload be converted? Precedence:
 * replace (never) > explicit per-file choice > excluded folder > convertOnUpload default.
 */
export function decideUpload(input: {
  replace: boolean;
  choice?: UploadChoice;
  folderExcluded: boolean;
  convertOnUpload: boolean;
}): UploadDecision {
  if (input.replace) return { convert: false, reason: 'replace' };
  if (typeof input.choice?.convert === 'boolean') {
    return input.choice.convert ? { convert: true } : { convert: false, reason: 'disabled' };
  }
  if (input.folderExcluded) return { convert: false, reason: 'excluded-folder' };
  return input.convertOnUpload ? { convert: true } : { convert: false, reason: 'disabled' };
}
