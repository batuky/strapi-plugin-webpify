export const PLUGIN_ID = 'webpify';

/** Same actions the server registers (server/src/permissions.ts). */
export const PERMISSIONS = {
  settings: [{ action: `plugin::${PLUGIN_ID}.settings`, subject: null }],
};

export const getTrad = (id: string) => `${PLUGIN_ID}.${id}`;
