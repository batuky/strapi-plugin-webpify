import { candidateIds, listCandidates, onlyCandidates, type CandidateFilters } from './candidates';
import { controlJob, jobView, listJobs, startJob, type JobAction } from './jobs';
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
  const act = (action: JobAction) => async (ctx: any) => {
    const res = await controlJob(strapi, Number(ctx.params.id), action);
    if (res.status !== 200) return res.status === 404 ? ctx.notFound(res.message) : ctx.conflict(res.message);
    ctx.body = { data: res.data };
  };
  return {
    async find(ctx: any) {
      ctx.body = { data: await listJobs(strapi) };
    },
    async create(ctx: any) {
      const body = ctx.request.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) return ctx.badRequest('Body must be an object');
      const filters = parseFilters(body.filters);
      let requested: number[];
      if (body.all === true) {
        requested = await candidateIds(strapi, filters);
      } else if (Array.isArray(body.fileIds) && body.fileIds.every((i: unknown) => Number.isInteger(i))) {
        requested = await onlyCandidates(strapi, body.fileIds);
      } else {
        return ctx.badRequest('Send `fileIds` (array of file ids) or `all: true`');
      }
      if (!requested.length) return ctx.badRequest('No candidates to convert');
      const job = await startJob(strapi, requested, { all: body.all === true, filters });
      ctx.status = 202;
      ctx.body = { data: { id: job.id, status: job.status } };
    },
    async findOne(ctx: any) {
      const view = await jobView(strapi, Number(ctx.params.id));
      if (!view) return ctx.notFound('Job not found');
      ctx.body = { data: view };
    },
    pause: act('pause'),
    resume: act('resume'),
    cancel: act('cancel'),
  };
};
