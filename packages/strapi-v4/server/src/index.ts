import { DEFAULT_SETTINGS } from './settings';
import { installUploadHook } from './upload-hook';

export default {
  config: {
    default: DEFAULT_SETTINGS,
    validator() {},
  },
  bootstrap({ strapi }: { strapi: any }) {
    installUploadHook(strapi);
  },
};
