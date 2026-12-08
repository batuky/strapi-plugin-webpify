import { DEFAULT_SETTINGS } from './settings';
import { installUploadHook } from './upload-hook';

export default {
  register() {},
  bootstrap({ strapi }: { strapi: any }) {
    installUploadHook(strapi);
  },
  config: { default: { ...DEFAULT_SETTINGS } },
};
