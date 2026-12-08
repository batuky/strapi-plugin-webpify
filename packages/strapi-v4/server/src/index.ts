import { DEFAULT_SETTINGS, validateSettings } from './settings';
import { installUploadHook } from './upload-hook';
import { settingsController } from './controllers';
import { adminRoutes } from './routes';
import { permissionActions } from './permissions';

export default {
  config: {
    default: DEFAULT_SETTINGS,
    validator(config: Record<string, unknown>) {
      const errors = validateSettings(config ?? {});
      if (errors.length) throw new Error(`Invalid webpify config: ${errors.join('; ')}`);
    },
  },
  controllers: { settings: settingsController },
  routes: { admin: adminRoutes },
  async register({ strapi }: { strapi: any }) {
    await strapi.admin.services.permission.actionProvider.registerMany(permissionActions);
  },
  bootstrap({ strapi }: { strapi: any }) {
    installUploadHook(strapi);
  },
};
