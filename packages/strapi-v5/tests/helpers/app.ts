/**
 * Seam 1 test environment: a real Strapi v5 app (SQLite, local upload provider)
 * booted inside the test process with the built webpify plugin loaded.
 * Only externally visible behaviour is asserted: HTTP responses, DB rows, files on disk.
 *
 * Usage:
 *   const app = await bootApp({ webpify: { convertOnUpload: false } });
 *   const res = await app.admin.upload({ buffer, filename: 'a.png', contentType: 'image/png' });
 *   await app.destroy();
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import request from 'supertest';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_DIR = path.resolve(here, '../..');
const FIXTURE_SRC = path.resolve(here, '../fixtures/src');
const require = createRequire(path.join(PLUGIN_DIR, 'package.json'));

export interface UploadInput {
  buffer: Buffer;
  filename: string;
  contentType: string;
  /** Sent as the `fileInfo` multipart field (name, alternativeText, caption, folder, webpify...). */
  fileInfo?: Record<string, unknown>;
}

export interface FileRecord {
  id: number;
  name: string;
  alternativeText: string | null;
  caption: string | null;
  hash: string;
  ext: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  url: string;
  formats: Record<string, { name: string; ext: string; mime: string; url: string; width: number; height: number }> | null;
  folderPath: string | null;
  [key: string]: unknown;
}

export interface ApiResponse<T = any> {
  status: number;
  body: T;
}

/** An HTTP client authenticated as one admin user (or API token). */
export interface Client {
  token: string;
  get(url: string): Promise<ApiResponse>;
  post(url: string, body?: unknown): Promise<ApiResponse>;
  put(url: string, body?: unknown): Promise<ApiResponse>;
  delete(url: string): Promise<ApiResponse>;
  /** Admin `POST /upload` (modal / Media Library). Resolves to the response; files are in `body`. */
  upload(file: UploadInput | UploadInput[], opts?: { path?: string }): Promise<ApiResponse>;
  /** Replace media: `POST /upload?id=<id>`. */
  replace(id: number, file: UploadInput): Promise<ApiResponse>;
  createFolder(name: string, parent?: number | null): Promise<ApiResponse>;
}

export interface BootOptions {
  /** Plugin config (`config/plugins.js` -> `webpify.config`): convertOnUpload, quality, excludedFolders, ... */
  webpify?: Record<string, unknown>;
  /** Extra Strapi plugin config merged over the defaults (e.g. `{ upload: {...} }`). */
  plugins?: Record<string, unknown>;
  /** Reuse an existing temp root (SQLite DB + uploads) to simulate a real Strapi restart. */
  rootDir?: string;
  /** Keep the temp root on destroy() so a follow-up bootApp({ rootDir }) can restart against it. */
  keepRoot?: boolean;
}

export interface TestApp {
  /** The live Strapi instance (for DB / service access; do not assert on internals). */
  strapi: any;
  rootDir: string;
  appDir: string;
  /** Super admin client. */
  admin: Client;
  /** Admin with only the given permissions (e.g. `[{ action: 'plugin::upload.assets.create' }]`). */
  createAdminClient(permissions: Array<{ action: string; subject?: string | null }>): Promise<Client>;
  /** Content API client with a full-access API token (`POST /api/upload`). */
  createApiClient(): Promise<Client>;
  /** Rows of `plugin::upload.file`, ordered by id. */
  files(): Promise<FileRecord[]>;
  /** Bytes of an uploaded file/format by its url (`/uploads/x.webp`). */
  readUpload(url: string): Buffer;
  /** Messages logged through `strapi.log` since boot, e.g. `info: webpify skipped ...`. */
  logs: string[];
  /** Programmatic upload through the upload service (no HTTP). */
  serviceUpload(file: UploadInput): Promise<any[]>;
  destroy(): Promise<void>;
}

function writeConfig(appDir: string, dbFile: string, opts: BootOptions): void {
  const cfg = path.join(appDir, 'config');
  fs.mkdirSync(cfg, { recursive: true });
  const w = (name: string, content: string) => fs.writeFileSync(path.join(cfg, name), content);
  w('server.js', `module.exports = { host: '127.0.0.1', port: 0, app: { keys: ['k1', 'k2'] } };`);
  w(
    'admin.js',
    `module.exports = { auth: { secret: 'adminsecret' }, apiToken: { salt: 'apisalt' }, transfer: { token: { salt: 'transfersalt' } }, secrets: { encryptionKey: 'enckey1234567890' }, serveAdminPanel: false, autoOpen: false };`,
  );
  w('api.js', `module.exports = { rest: { defaultLimit: 25, maxLimit: 100 } };`);
  w(
    'database.js',
    `module.exports = { connection: { client: 'sqlite', connection: { filename: ${JSON.stringify(dbFile)} }, useNullAsDefault: true } };`,
  );
  w(
    'middlewares.js',
    `module.exports = ['strapi::errors','strapi::security','strapi::cors','strapi::poweredBy','strapi::logger','strapi::query','strapi::body','strapi::session','strapi::favicon','strapi::public'];`,
  );
  const plugins = {
    upload: { config: { provider: 'local', providerOptions: {}, sizeLimit: 50 * 1024 * 1024 } },
    webpify: { enabled: true, resolve: path.join(PLUGIN_DIR, 'package.json'), config: opts.webpify ?? {} },
    ...(opts.plugins ?? {}),
  };
  w('plugins.js', `module.exports = () => (${JSON.stringify(plugins)});`);
}

export async function bootApp(opts: BootOptions = {}): Promise<TestApp> {
  const root = opts.rootDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'webpify-v5-'));
  const appDir = path.join(root, 'app');
  if (!fs.existsSync(appDir)) {
    fs.mkdirSync(appDir, { recursive: true });
    fs.cpSync(FIXTURE_SRC, path.join(appDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'webpify-test-app', version: '0.0.0', private: true }),
    );
    fs.mkdirSync(path.join(appDir, 'public', 'uploads'), { recursive: true });
  }
  writeConfig(appDir, path.join(root, 'data.db'), opts);

  process.env.STRAPI_TELEMETRY_DISABLED = 'true';
  process.env.NODE_ENV = 'test';
  const previousCwd = process.cwd();
  process.chdir(appDir);
  const { createStrapi } = require('@strapi/strapi');
  const strapi = await createStrapi({ appDir, distDir: appDir }).load();
  await strapi.server.mount();
  await new Promise<void>((resolve, reject) => {
    const httpServer = strapi.server.httpServer;
    const onError = (err: Error) => reject(err);
    httpServer.once('error', onError);
    httpServer.listen(0, '127.0.0.1', () => {
      httpServer.off('error', onError);
      resolve();
    });
  });

  const logs: string[] = [];
  for (const level of ['info', 'warn', 'error', 'debug'] as const) {
    const original = strapi.log[level].bind(strapi.log);
    strapi.log[level] = (...args: unknown[]) => {
      logs.push(`${level}: ${args.map(String).join(' ')}`);
      return original(...args);
    };
  }

  const server = strapi.server.httpServer;
  const makeClient = (token: string): Client => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    const attach = (r: request.Test, f: UploadInput) => {
      r.attach('files', f.buffer, { filename: f.filename, contentType: f.contentType });
      if (f.fileInfo) r.field('fileInfo', JSON.stringify(f.fileInfo));
      return r;
    };
    const wrap = async (r: request.Test): Promise<ApiResponse> => {
      const res = await r;
      return { status: res.status, body: res.body };
    };
    return {
      token,
      get: (url) => wrap(auth(request(server).get(url))),
      post: (url, body) => wrap(auth(request(server).post(url)).send(body as object | undefined)),
      put: (url, body) => wrap(auth(request(server).put(url)).send(body as object | undefined)),
      delete: (url) => wrap(auth(request(server).delete(url))),
      upload: (file, o) => {
        const r = auth(request(server).post(o?.path ?? '/upload'));
        const list = Array.isArray(file) ? file : [file];
        for (const f of list) r.attach('files', f.buffer, { filename: f.filename, contentType: f.contentType });
        const infos = list.map((f) => f.fileInfo ?? {});
        if (list.some((f) => f.fileInfo)) r.field('fileInfo', JSON.stringify(list.length === 1 ? infos[0] : infos));
        return wrap(r);
      },
      replace: (id, file) => wrap(attach(auth(request(server).post(`/upload?id=${id}`)), file)),
      createFolder: (name, parent = null) => wrap(auth(request(server).post('/upload/folders')).send({ name, parent })),
    };
  };

  const adminLogin = async (email: string, password: string): Promise<Client> => {
    const res = await request(server).post('/admin/login').send({ email, password });
    if (!res.body?.data?.token) throw new Error(`admin login failed: ${JSON.stringify(res.body)}`);
    return makeClient(res.body.data.token);
  };

  const password = 'Password1!';
  const reg = await request(server)
    .post('/admin/register-admin')
    .send({ email: 'admin@test.local', password, firstname: 'Admin', lastname: 'User' });
  const admin = reg.body?.data?.token
    ? makeClient(reg.body.data.token)
    : await adminLogin('admin@test.local', password);

  let userCounter = 0;
  const readUpload = (url: string) => fs.readFileSync(path.join(appDir, 'public', url));

  const app: TestApp = {
    strapi,
    rootDir: root,
    appDir,
    admin,
    logs,
    async createAdminClient(permissions) {
      const roleSvc = strapi.service('admin::role');
      const userSvc = strapi.service('admin::user');
      const n = ++userCounter;
      const role = await roleSvc.create({ name: `limited-${n}`, description: 'test role' });
      await userSvc.create({
        email: `limited${n}@test.local`,
        firstname: 'Limited',
        lastname: 'User',
        password,
        isActive: true,
        roles: [role.id],
        registrationToken: null,
      });
      await roleSvc.assignPermissions(
        role.id,
        permissions.map((p) => ({ action: p.action, subject: p.subject ?? null, conditions: [], properties: {} })),
      );
      return adminLogin(`limited${n}@test.local`, password);
    },
    async createApiClient() {
      const t = await strapi.service('admin::api-token').create({
        name: `test-${++userCounter}`,
        type: 'full-access',
        lifespan: null,
      });
      return makeClient(t.accessKey);
    },
    async files() {
      return (await strapi.db.query('plugin::upload.file').findMany({ orderBy: { id: 'asc' } })) as FileRecord[];
    },
    readUpload,
    async serviceUpload(f) {
      const dir = fs.mkdtempSync(path.join(root, 'in-'));
      const filepath = path.join(dir, f.filename);
      fs.writeFileSync(filepath, f.buffer);
      return strapi.plugin('upload').service('upload').upload({
        data: { fileInfo: f.fileInfo ?? {} },
        files: { filepath, originalFilename: f.filename, mimetype: f.contentType, size: f.buffer.length },
      });
    },
    async destroy() {
      // strapi.destroy() calls process.removeAllListeners(), which kills vitest's IPC channel.
      const saved = process.eventNames().map((e) => [e, [...process.listeners(e as NodeJS.Signals)]] as const);
      try {
        await strapi.destroy();
      } finally {
        if (strapi.server.httpServer.listening) {
          await new Promise<void>((resolve) => strapi.server.httpServer.close(() => resolve()));
        }
        for (const [e, ls] of saved) for (const l of ls) process.on(e as never, l as never);
        process.chdir(previousCwd);
        if (!opts.keepRoot) {
          try {
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
          } catch {
            /* Windows may keep the sqlite file locked briefly */
          }
        }
      }
    },
  };
  return app;
}
