const path = require('node:path');

// The test helper passes the webpify plugin config as JSON so each test file
// can boot the same app with different defaults.
module.exports = () => ({
  i18n: { enabled: true },
  upload: {
    config: { provider: 'local', providerOptions: {}, sizeLimit: 50 * 1024 * 1024 },
  },
  webpify: {
    enabled: true,
    resolve: path.resolve(__dirname, '../../..'),
    config: {
      ...JSON.parse(process.env.WEBPIFY_TEST_CONFIG || '{}'),
      // Lets tests observe hooks (functions cannot travel through JSON).
      afterMigrate: (ctx) =>
        globalThis.__webpifyAfterMigrate ? globalThis.__webpifyAfterMigrate(ctx) : undefined,
      // Lets tests inject the heap reading ({ used, limit }); undefined falls back to v8.
      memoryProbe: () => (globalThis.__webpifyMemory ? globalThis.__webpifyMemory() : undefined),
      deleteWarning: (pair) =>
        globalThis.__webpifyDeleteWarning ? globalThis.__webpifyDeleteWarning(pair) : undefined,
    },
  },
});
