import { ensurePairUniqueIndex, type BulkConversionJob } from '@strapi-plugin-webpify/core';
import { createBulkJob } from './bulk';
import { DEFAULT_SETTINGS, validateSettings } from './settings';
import { installUploadHook } from './upload-hook';
import { candidatesController, jobsController, settingsController } from './controllers';
import { pairsController } from './pairs-controller';
import { previewController } from './preview';
import { contentTypes } from './content-types';
import { adminRoutes } from './routes';
import { permissionActions } from './permissions';
import { countUsages } from './usage';

export default {
  config: {
    default: DEFAULT_SETTINGS,
    validator(config: Record<string, unknown>) {
      const errors = validateSettings(config ?? {});
      if (errors.length) throw new Error(`Invalid webpify config: ${errors.join('; ')}`);
    },
  },
  contentTypes,
  controllers: {
    settings: settingsController,
    candidates: candidatesController,
    jobs: jobsController,
    pairs: pairsController,
    preview: previewController,
  },
  services: {
    usage: ({ strapi }: { strapi: any }) => ({
      count: (fileId: number) => countUsages(strapi, fileId),
    }),
    bulk: ({ strapi }: { strapi: any }): BulkConversionJob => createBulkJob(strapi),
  },
  routes: { admin: adminRoutes },
  async register({ strapi }: { strapi: any }) {
    const provider = strapi.admin.services.permission.actionProvider;
    const pending = permissionActions.filter((a) => !provider.has?.(`plugin::webpify.${a.uid}`) && !provider.get?.(`plugin::webpify.${a.uid}`));
    if (pending.length) await provider.registerMany(pending);
  },
  async bootstrap({ strapi }: { strapi: any }) {
    await ensurePairUniqueIndex(strapi.db.connection, { metadata: strapi.db.metadata });
    installUploadHook(strapi);
    void strapi.plugin('webpify').service('bulk').start();
  },
  async destroy({ strapi }: { strapi: any }) {
    await strapi.plugin('webpify').service('bulk').stop();
  },
};
