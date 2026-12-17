import {
  pickConversionOptions,
  validateConversionOptions,
  type BulkConversionJob,
  type JobControlAction,
} from '@strapi-plugin-webpify/core';
import { candidateIds, listCandidates, type CandidateFilters } from './candidates';
import { getAdminView, getUploadDefaults, resetAdminSettings, saveAdminSettings, validateSettings } from './settings';

export const settingsController = ({ strapi }: { strapi: any }) => ({
  async get(ctx: any) {
    ctx.body = { data: await getAdminView(strapi) };
  },
  async uploadDefaults(ctx: any) {
    ctx.body = { data: await getUploadDefaults(strapi) };
  },
  async update(ctx: any) {
    const body = ctx.request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return ctx.badRequest('Body must be an object');
    const errors = validateSettings(body);
    if (errors.length) return ctx.badRequest(errors.join('; '));
    await saveAdminSettings(strapi, body);
    ctx.body = { data: await getAdminView(strapi) };
  },
  async reset(ctx: any) {
    await resetAdminSettings(strapi);
    ctx.body = { data: await getAdminView(strapi) };
  },
});

const num = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const parseFilters = (raw: any): CandidateFilters => ({
  folder: num(raw?.folder),
  type: raw?.type === 'png' || raw?.type === 'jpg' ? raw.type : undefined,
  minSize: num(raw?.minSize),
  maxSize: num(raw?.maxSize),
});

export const candidatesController = ({ strapi }: { strapi: any }) => ({
  async list(ctx: any) {
    const page = Math.max(1, Math.floor(num(ctx.query.page) ?? 1));
    const pageSize = Math.min(200, Math.max(1, Math.floor(num(ctx.query.pageSize) ?? 20)));
    const { data, pagination } = await listCandidates(strapi, parseFilters(ctx.query), { page, pageSize });
    ctx.body = { data, pagination };
  },
});

export const jobsController = ({ strapi }: { strapi: any }) => {
  const bulk = (): BulkConversionJob => strapi.plugin('webpify').service('bulk');
  const act = (action: JobControlAction) => async (ctx: any) => {
    const job = await bulk().control(Number(ctx.params.id), action);
    if (!job) return ctx.notFound('Job not found');
    ctx.body = { data: job };
  };
  return {
    async find(ctx: any) {
      ctx.body = { data: await bulk().list() };
    },
    async create(ctx: any) {
      const body = ctx.request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return ctx.badRequest('Body must be an object');
      const fileIds = body.fileIds;
      const validIds = Array.isArray(fileIds) && fileIds.every((i: unknown) => Number.isInteger(i));
      if (body.all !== true && !validIds) {
        return ctx.badRequest('Send `fileIds` (array of file ids) or `all: true`');
      }
      let options: Record<string, unknown> | undefined;
      if (body.options !== undefined) {
        const errors = validateConversionOptions(body.options);
        if (errors.length) return ctx.badRequest(errors.join('; '));
        options = pickConversionOptions(body.options) as Record<string, unknown>;
      }
      const filters = parseFilters(body.filters);
      const ids = body.all === true ? await candidateIds(strapi, filters) : (fileIds as number[]);
      const id = await bulk().create(ids, {
        all: body.all === true,
        fileIds: validIds ? fileIds : undefined,
        filters,
        ...(options !== undefined ? { options } : {}),
      });
      ctx.status = 202;
      ctx.body = { data: await bulk().view(id) };
    },
    async findOne(ctx: any) {
      const view = await bulk().view(Number(ctx.params.id));
      if (!view) return ctx.notFound('Job not found');
      ctx.body = { data: view };
    },
    pause: act('pause'),
    resume: act('resume'),
    cancel: act('cancel'),
  };
};
