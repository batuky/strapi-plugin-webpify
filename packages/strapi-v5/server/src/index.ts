import {
  DEFAULT_SETTINGS,
  readSettingsView,
  resetSettings,
  saveSettings,
  validateSettings,
} from './settings';
import { installUploadHook } from './upload-hook';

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
  },
  config: {
    default: { ...DEFAULT_SETTINGS },
    validator(config: unknown) {
      const errors = validateSettings(config, true);
      if (errors.length) throw new Error(`webpify config invalid: ${errors.join('; ')}`);
    },
  },
  controllers: {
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
        { method: 'GET', path: '/settings', handler: 'settings.get', config: requires('settings') },
        { method: 'PUT', path: '/settings', handler: 'settings.update', config: requires('settings') },
        { method: 'DELETE', path: '/settings', handler: 'settings.reset', config: requires('settings') },
      ],
    },
  },
};
