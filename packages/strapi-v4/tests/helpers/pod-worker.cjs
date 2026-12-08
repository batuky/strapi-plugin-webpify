const path = require('node:path');
const { createRequire } = require('node:module');

const appDir = path.resolve(__dirname, '..', 'app');
process.chdir(appDir);

const require_ = createRequire(path.join(appDir, 'package.json'));
const strapiModule = require_('@strapi/strapi');
const createStrapi = strapiModule.createStrapi ?? strapiModule;

(async () => {
  const strapi = await createStrapi({ appDir, distDir: appDir }).load();
  strapi.server.mount();
  await new Promise((resolve, reject) => {
    strapi.server.httpServer.once('error', reject);
    strapi.server.httpServer.listen(0, '127.0.0.1', resolve);
  });
  const addr = strapi.server.httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  process.stdout.write(`WEBPIFY_POD_READY ${JSON.stringify({ port })}\n`);
})().catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : String(err)}\n`);
  process.exit(1);
});
