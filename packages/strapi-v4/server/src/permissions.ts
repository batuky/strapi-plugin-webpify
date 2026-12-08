/** Admin RBAC actions. Later tickets append (read, convert...) here. */
export const permissionActions = [
  { section: 'plugins', displayName: 'Settings', uid: 'settings', pluginName: 'webpify' },
];

/** Route policy requiring one of the plugin's actions. */
export const requires = (...uids: string[]) => ({
  policies: [
    { name: 'admin::hasPermissions', config: { actions: uids.map((u) => `plugin::webpify.${u}`) } },
  ],
});
