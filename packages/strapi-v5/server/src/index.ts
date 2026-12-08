import { createBulkService, type BulkService } from './bulk';
import { listCandidates, parseFilter, parsePage } from './candidates';
import { contentTypes } from './content-types';
import {
  DEFAULT_SETTINGS,
  readSettingsView,
  resetSettings,
  saveSettings,
  validateSettings,
} from './settings';
import { installUploadHook } from './upload-hook';
import { countUsages } from './usage';

const ACTIONS = ['read', 'convert', 'settings'] as const;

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
  bootstrap({ strapi }: { strapi: any }) {
    installUploadHook(strapi);
    void strapi.plugin('webpify').service('bulk').recover();
  },
  async destroy({ strapi }: { strapi: any }) {
    await strapi.plugin('webpify').service('bulk').shutdown();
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
    bulk: ({ strapi }: { strapi: any }): BulkService => createBulkService(strapi),
  },
  controllers: {
    bulk: ({ strapi }: { strapi: any }) => {
      const bulk = (): BulkService => strapi.plugin('webpify').service('bulk');
      return {
        async candidates(ctx: any) {
          ctx.body = await listCandidates(strapi, parseFilter(ctx.query), parsePage(ctx.query));
        },
        async startJob(ctx: any) {
          const body = ctx.request.body ?? {};
          const fileIds = body.fileIds;
          const validIds = Array.isArray(fileIds) && fileIds.every((n: unknown) => Number.isInteger(n));
          if (body.all !== true && !validIds) return ctx.badRequest('Provide fileIds (integers) or all: true');
          const id = await bulk().start({
            all: body.all === true,
            fileIds: validIds ? fileIds : undefined,
            filter: parseFilter(body.filter ?? {}),
          });
          ctx.status = 202;
          ctx.body = { data: await bulk().view(id) };
        },
        async getJob(ctx: any) {
          const job = await bulk().view(Number(ctx.params.id));
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
        async pauseJob(ctx: any) {
          const job = await bulk().pause(Number(ctx.params.id));
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
        async resumeJob(ctx: any) {
          const job = await bulk().resume(Number(ctx.params.id));
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
        async cancelJob(ctx: any) {
          const job = await bulk().cancel(Number(ctx.params.id));
          if (!job) return ctx.notFound('Job not found');
          ctx.body = { data: job };
        },
      };
    },
    settings: ({ strapi }: { strapi: any }) => ({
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
  },
  routes: {
    admin: {
      type: 'admin',
      routes: [
        { method: 'GET', path: '/candidates', handler: 'bulk.candidates', config: requires('read') },
        { method: 'POST', path: '/jobs', handler: 'bulk.startJob', config: requires('convert') },
        { method: 'GET', path: '/jobs/:id', handler: 'bulk.getJob', config: requires('read') },
        { method: 'POST', path: '/jobs/:id/pause', handler: 'bulk.pauseJob', config: requires('convert') },
        { method: 'POST', path: '/jobs/:id/resume', handler: 'bulk.resumeJob', config: requires('convert') },
        { method: 'POST', path: '/jobs/:id/cancel', handler: 'bulk.cancelJob', config: requires('convert') },
        { method: 'GET', path: '/settings', handler: 'settings.get', config: requires('settings') },
        { method: 'PUT', path: '/settings', handler: 'settings.update', config: requires('settings') },
        { method: 'DELETE', path: '/settings', handler: 'settings.reset', config: requires('settings') },
      ],
    },
  },
};
