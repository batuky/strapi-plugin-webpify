import { DEFAULT_SETTINGS, validateSettings } from './settings';
import { installUploadHook } from './upload-hook';
import { candidatesController, jobsController, settingsController } from './controllers';
import { pairsController } from './pairs-controller';
import { contentTypes, ensurePairUniqueIndex } from './content-types';
import { adminRoutes } from './routes';
import { permissionActions } from './permissions';
import { countUsages } from './usage';
import { startJobPoller, stopJobPoller } from './jobs';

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
  },
  services: {
    usage: ({ strapi }: { strapi: any }) => ({
      count: (fileId: number) => countUsages(strapi, fileId),
    }),
  },
  routes: { admin: adminRoutes },
  async register({ strapi }: { strapi: any }) {
    const provider = strapi.admin.services.permission.actionProvider;
    const pending = permissionActions.filter((a) => !provider.has?.(`plugin::webpify.${a.uid}`) && !provider.get?.(`plugin::webpify.${a.uid}`));
    if (pending.length) await provider.registerMany(pending);
  },
  async bootstrap({ strapi }: { strapi: any }) {
    await ensurePairUniqueIndex(strapi);
    installUploadHook(strapi);
    await startJobPoller(strapi);
  },
  destroy({ strapi }: { strapi: any }) {
    stopJobPoller(strapi);
  },
};
