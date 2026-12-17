import {
  ensurePairUniqueIndex,
  pickConversionOptions,
  validateConversionOptions,
  type BulkConversionJob,
} from '@strapi-plugin-webpify/core';
import { createBulkJob } from './bulk';
import { allCandidateIds, listCandidates, parseFilter, parsePage } from './candidates';
import { contentTypes } from './content-types';
import { deletePairFile, deletePairFiles, listPairs, remigratePair, revertPair } from './pairs';
import { handlePreview } from './preview';
import {
  DEFAULT_SETTINGS,
  readSettingsView,
  readUploadDefaults,
  resetSettings,
  saveSettings,
  validateSettings,
} from './settings';
import { installUploadHook } from './upload-hook';
import { countUsages } from './usage';

const ACTIONS = ['read', 'convert', 'delete', 'settings'] as const;

const requires = (action: (typeof ACTIONS)[number]) => ({
  policies: [{ name: 'admin::hasPermissions', config: { actions: [`plugin::webpify.${action}`] } }],
});

export default {
  async register({ strapi }: { strapi: any }) {
    await strapi.service('admin::permission').actionProvider.registerMany(
      ACTIONS.map((uid) => ({
        section: 'plugins',
        displayName: uid[0]!.toUpperCase() + uid.slice(1),
        uid,
        pluginName: 'webpify',
      })),
    );
  },
  async bootstrap({ strapi }: { strapi: any }) {
    await ensurePairUniqueIndex(strapi.db.connection, { metadata: strapi.db.metadata });
    installUploadHook(strapi);
    void strapi.plugin('webpify').service('bulk').start();
  },
  async destroy({ strapi }: { strapi: any }) {
    await strapi.plugin('webpify').service('bulk').stop();
  },
  config: {
    default: { ...DEFAULT_SETTINGS },
    validator(config: unknown) {
      const errors = validateSettings(config, true);
      if (errors.length) throw new Error(`webpify config invalid: ${errors.join('; ')}`);
    },
  },
  contentTypes,
  services: {
    usage: ({ strapi }: { strapi: any }) => ({
      count: (fileId: number) => countUsages(strapi, fileId),
    }),
    bulk: ({ strapi }: { strapi: any }): BulkConversionJob => createBulkJob(strapi),
  },
  controllers: {
    bulk: ({ strapi }: { strapi: any }) => {
      const bulk = (): BulkConversionJob => strapi.plugin('webpify').service('bulk');
      return {
        async candidates(ctx: any) {
          ctx.body = await listCandidates(strapi, parseFilter(ctx.query), parsePage(ctx.query));
        },
        async startJob(ctx: any) {
          const body = ctx.request.body ?? {};
          const fileIds = body.fileIds;
          const validIds = Array.isArray(fileIds) && fileIds.every((n: unknown) => Number.isInteger(n));
          if (body.all !== true && !validIds) return ctx.badRequest('Provide fileIds (integers) or all: true');
          let options: Record<string, unknown> | undefined;
          if (body.options !== undefined) {
            const errors = validateConversionOptions(body.options);
            if (errors.length) return ctx.badRequest('Invalid conversion options', { errors });
            options = pickConversionOptions(body.options) as Record<string, unknown>;
          }
          const filter = parseFilter(body.filter ?? {});
          const ids = body.all === true ? await allCandidateIds(strapi, filter) : (fileIds as number[]);
          const id = await bulk().create(ids, {
            all: body.all === true,
            fileIds: validIds ? fileIds : undefined,
            filter,
            ...(options !== undefined ? { options } : {}),
          });
          ctx.status = 202;
          ctx.body = { data: await bulk().view(id) };
        },
        async listJobs(ctx: any) {
          ctx.body = { data: await bulk().list() };
        },
        async getJob(ctx: any) {
          const job = await bulk().view(Number(ctx.params.id));
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
        async pauseJob(ctx: any) {
          const job = await bulk().control(Number(ctx.params.id), 'pause');
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
        async resumeJob(ctx: any) {
          const job = await bulk().control(Number(ctx.params.id), 'resume');
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
        async cancelJob(ctx: any) {
          const job = await bulk().control(Number(ctx.params.id), 'cancel');
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
      };
    },
    settings: ({ strapi }: { strapi: any }) => ({
      async uploadDefaults(ctx: any) {
        ctx.body = { data: await readUploadDefaults(strapi) };
      },
      async get(ctx: any) {
        ctx.body = { data: await readSettingsView(strapi) };
      },
      async update(ctx: any) {
        const body = ctx.request.body ?? {};
        const errors = validateSettings(body);
        if (errors.length) return ctx.badRequest('Invalid settings', { errors });
        await saveSettings(strapi, body);
        ctx.body = { data: await readSettingsView(strapi) };
      },
      async reset(ctx: any) {
        await resetSettings(strapi);
        ctx.body = { data: await readSettingsView(strapi) };
      },
    }),
    preview: ({ strapi }: { strapi: any }) => ({
      async render(ctx: any) {
        await handlePreview(strapi, ctx);
      },
    }),
    pairs: ({ strapi }: { strapi: any }) => ({
      async list(ctx: any) {
        ctx.body = await listPairs(strapi, parsePage(ctx.query));
      },
      async deleteFile(ctx: any) {
        const res = await deletePairFile(strapi, Number(ctx.params.id), String(ctx.params.side));
        if (!res.ok) {
          ctx.status = res.status;
          ctx.body = { error: { status: res.status, message: res.message }, data: res.inUse ? { inUse: res.inUse } : undefined };
          return;
        }
        ctx.body = { data: { deletedFileIds: res.deletedFileIds, removedPairIds: res.removedPairIds } };
      },
      async deleteSelected(ctx: any) {
        const fileIds = ctx.request.body?.fileIds;
        if (!Array.isArray(fileIds) || !fileIds.every((n: unknown) => Number.isInteger(n))) {
          return ctx.badRequest('Provide fileIds (array of integers)');
        }
        const res = await deletePairFiles(strapi, fileIds);
        if (!res.ok) {
          ctx.status = res.status;
          ctx.body = { error: { status: res.status, message: res.message }, data: res.inUse ? { inUse: res.inUse } : undefined };
          return;
        }
        ctx.body = { data: { deletedFileIds: res.deletedFileIds, removedPairIds: res.removedPairIds } };
      },
      async revert(ctx: any) {
        const res = await revertPair(strapi, Number(ctx.params.id));
        if (!res.ok) return ctx.notFound(res.message);
        ctx.body = { data: { pairId: res.pairId, originalId: res.originalId, webpId: res.webpId, entries: res.entries } };
      },
      async remigrate(ctx: any) {
        const res = await remigratePair(strapi, Number(ctx.params.id));
        if (!res.ok) return ctx.notFound(res.message);
        ctx.body = { data: { pairId: res.pairId, originalId: res.originalId, webpId: res.webpId, entries: res.entries } };
      },
    }),
  },
  routes: {
    admin: {
      type: 'admin',
      routes: [
        { method: 'GET', path: '/candidates', handler: 'bulk.candidates', config: requires('read') },
        { method: 'GET', path: '/jobs', handler: 'bulk.listJobs', config: requires('read') },
        { method: 'POST', path: '/jobs', handler: 'bulk.startJob', config: requires('convert') },
        { method: 'GET', path: '/jobs/:id', handler: 'bulk.getJob', config: requires('read') },
        { method: 'POST', path: '/jobs/:id/pause', handler: 'bulk.pauseJob', config: requires('convert') },
        { method: 'POST', path: '/jobs/:id/resume', handler: 'bulk.resumeJob', config: requires('convert') },
        { method: 'POST', path: '/jobs/:id/cancel', handler: 'bulk.cancelJob', config: requires('convert') },
        { method: 'GET', path: '/pairs', handler: 'pairs.list', config: requires('read') },
        { method: 'POST', path: '/pairs/delete', handler: 'pairs.deleteSelected', config: requires('delete') },
        { method: 'DELETE', path: '/pairs/:id/files/:side', handler: 'pairs.deleteFile', config: requires('delete') },
        { method: 'POST', path: '/pairs/:id/revert', handler: 'pairs.revert', config: requires('convert') },
        { method: 'POST', path: '/pairs/:id/remigrate', handler: 'pairs.remigrate', config: requires('convert') },
        {
          method: 'GET',
          path: '/upload-defaults',
          handler: 'settings.uploadDefaults',
          config: { policies: [{ name: 'admin::hasPermissions', config: { actions: ['plugin::upload.read'] } }] },
        },
        {
          method: 'POST',
          path: '/preview',
          handler: 'preview.render',
          config: { policies: [{ name: 'admin::hasPermissions', config: { actions: ['plugin::upload.assets.create'] } }] },
        },
        { method: 'GET', path: '/settings', handler: 'settings.get', config: requires('settings') },
        { method: 'PUT', path: '/settings', handler: 'settings.update', config: requires('settings') },
        { method: 'DELETE', path: '/settings', handler: 'settings.reset', config: requires('settings') },
      ],
    },
  },
};
