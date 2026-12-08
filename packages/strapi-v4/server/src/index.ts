import { DEFAULT_SETTINGS, validateSettings } from './settings';
import { installUploadHook } from './upload-hook';
import { candidatesController, jobsController, settingsController } from './controllers';
import { pairsController } from './pairs-controller';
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
  },
  services: {
    usage: ({ strapi }: { strapi: any }) => ({
      count: (fileId: number) => countUsages(strapi, fileId),
    }),
  },
  routes: { admin: adminRoutes },
  async register({ strapi }: { strapi: any }) {
    await strapi.admin.services.permission.actionProvider.registerMany(permissionActions);
  },
  bootstrap({ strapi }: { strapi: any }) {
    installUploadHook(strapi);
  },
};
