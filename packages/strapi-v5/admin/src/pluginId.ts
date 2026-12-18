export const PLUGIN_ID = 'webpify';

/** Prefix an id so translation keys are namespaced: `settings.title` -> `webpify.settings.title`. */
export const getTranslation = (id: string) => `${PLUGIN_ID}.${id}`;

export const PERMISSIONS = {
  read: [{ action: `plugin::${PLUGIN_ID}.read`, subject: null }],
  convert: [{ action: `plugin::${PLUGIN_ID}.convert`, subject: null }],
  delete: [{ action: `plugin::${PLUGIN_ID}.delete`, subject: null }],
  settings: [{ action: `plugin::${PLUGIN_ID}.settings`, subject: null }],
};
