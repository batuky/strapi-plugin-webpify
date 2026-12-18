/** Admin RBAC actions. Later tickets append here. */
export const permissionActions = [
  { section: 'plugins', displayName: 'Read', uid: 'read', pluginName: 'webpify' },
  { section: 'plugins', displayName: 'Convert', uid: 'convert', pluginName: 'webpify' },
  { section: 'plugins', displayName: 'Delete', uid: 'delete', pluginName: 'webpify' },
  { section: 'plugins', displayName: 'Settings', uid: 'settings', pluginName: 'webpify' },
];

/** Route policy requiring one of the plugin's actions. */
export const requires = (...uids: string[]) => ({
  policies: [
    { name: 'admin::hasPermissions', config: { actions: uids.map((u) => `plugin::webpify.${u}`) } },
  ],
});
