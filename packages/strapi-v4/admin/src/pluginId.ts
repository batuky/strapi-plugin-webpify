export const PLUGIN_ID = 'webpify';

/** Same actions the server registers (server/src/permissions.ts). */
export const PERMISSIONS = {
  read: [{ action: `plugin::${PLUGIN_ID}.read`, subject: null }],
  convert: [{ action: `plugin::${PLUGIN_ID}.convert`, subject: null }],
  delete: [{ action: `plugin::${PLUGIN_ID}.delete`, subject: null }],
  settings: [{ action: `plugin::${PLUGIN_ID}.settings`, subject: null }],
};

export const getTrad = (id: string) => `${PLUGIN_ID}.${id}`;
