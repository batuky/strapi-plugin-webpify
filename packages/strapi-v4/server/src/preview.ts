import fs from 'node:fs';
import {
  buildSkippedPreview,
  mergeConversionOptions,
  parsePreviewOptions,
  renderPreview,
} from '@strapi-plugin-webpify/core';
import { FILE_UID } from './content-types';
import { readOriginalChecked } from './migrate';
import { resolveSettings } from './settings';

const filepathOf = (f: any): string | undefined => f && (f.filepath || f.path);
const mimeOf = (f: any): string => (f && (f.mimetype || f.type)) || 'application/octet-stream';

function extractSingleFile(files: any): { ok: true; file?: any } | { ok: false; message: string } {
  if (!files || typeof files !== 'object') return { ok: true };
  const raw = files.file;
  if (raw === undefined || raw === null) return { ok: true };
  if (Array.isArray(raw)) {
    if (raw.length === 0) return { ok: true };
    if (raw.length > 1) return { ok: false, message: 'Provide a single file or a fileId' };
    return { ok: true, file: raw[0] };
  }
  return { ok: true, file: raw };
}

/**
 * Renders a Comparison preview from either one uploaded file (multipart `file`)
 * or an existing Media Library file (`fileId`), persisting nothing.
 */
export async function handlePreview(strapi: any, ctx: any): Promise<void> {
  const parsed = parsePreviewOptions(ctx.request.body);
  if (!parsed.ok) {
    ctx.badRequest(parsed.errors.join('; '), { errors: parsed.errors });
    return;
  }

  const extracted = extractSingleFile(ctx.request.files);
  if (!extracted.ok) {
    ctx.badRequest(extracted.message);
    return;
  }

  const uploaded = extracted.file;
  const fileId = parsed.options.fileId;
  if (Boolean(uploaded) === (fileId !== undefined)) {
    ctx.badRequest('Provide either a single file or a fileId');
    return;
  }

  const settings = await resolveSettings(strapi);
  const effective = mergeConversionOptions(settings, parsed.options);
  let input: Buffer;
  let mime: string;

  if (uploaded) {
    const filepath = filepathOf(uploaded);
    if (!filepath) {
      ctx.badRequest('Uploaded file is missing a temporary path');
      return;
    }
    try {
      input = await fs.promises.readFile(filepath);
    } finally {
      await fs.promises.unlink(filepath).catch(() => {});
    }
    mime = mimeOf(uploaded);
  } else {
    const existing = await strapi.db.query(FILE_UID).findOne({ where: { id: fileId } });
    if (!existing) {
      ctx.notFound('Media file not found');
      return;
    }
    mime = existing.mime;
    const loaded = await readOriginalChecked(strapi, existing, settings.maxSyncMB);
    if (loaded.status === 'threshold') {
      ctx.body = {
        data: buildSkippedPreview(loaded.bytes, 'threshold', {
          mime,
          lossless: effective.lossless,
          quality: effective.quality,
        }),
      };
      return;
    }
    input = loaded.buffer;
  }

  const result = await renderPreview(input, {
    mime,
    quality: effective.quality,
    lossless: effective.lossless,
    metadata: effective.metadata,
    maxWidth: effective.maxWidth ?? undefined,
    maxHeight: effective.maxHeight ?? undefined,
    effort: settings.effort,
    keepIfLarger: settings.keepIfLarger,
    maxSyncMB: settings.maxSyncMB,
    maxSyncMegapixels: settings.maxSyncMegapixels,
  });

  ctx.body = { data: result };
}

export const previewController = ({ strapi }: { strapi: any }) => ({
  async render(ctx: any) {
    await handlePreview(strapi, ctx);
  },
});
