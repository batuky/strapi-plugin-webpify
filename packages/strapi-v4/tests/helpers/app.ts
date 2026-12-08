/**
 * Seam 1 test harness for Strapi v4: boots the real app in tests/app (SQLite,
 * local upload provider, webpify loaded from the built dist) and exposes
 * external-behaviour helpers (HTTP + Strapi's own services).
 *
 * Usage (one app per test file):
 *   let t: TestApp;
 *   beforeAll(async () => { t = await bootApp({ webpifyConfig: { convertOnUpload: false } }); });
 *   afterAll(() => t.destroy());
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import supertest from 'supertest';

const require_ = createRequire(import.meta.url);
const APP_DIR = path.resolve(__dirname, '../app');

export const ADMIN_EMAIL = 'admin@example.com';
export const PASSWORD = 'Password1!';

export interface BootOptions {
  /** Passed to `plugins.webpify.config` in the test app. */
  webpifyConfig?: Record<string, unknown>;
  /** Reuse another app's SQLite file: simulates a second pod or a restart on the same database. */
  databaseFile?: string;
}

export interface UploadOptions {
  filename: string;
  contentType: string;
  /** Extra `fileInfo` keys (name, folder, alternativeText, caption, webpify...). */
  fileInfo?: Record<string, unknown>;
}

export interface UploadedFile {
  id: number;
  name: string;
  ext: string;
  mime: string;
  url: string;
  hash: string;
  alternativeText: string | null;
  caption: string | null;
  folderPath?: string;
  formats: Record<string, { ext: string; mime: string; name: string; url: string }> | null;
  [key: string]: unknown;
}

export interface TestApp {
  /** SQLite file this app uses; pass to `bootApp({ databaseFile })` to boot a second pod on it. */
  databaseFile: string;
  /** The booted Strapi instance. */
  strapi: any;
  /** supertest agent bound to the app's HTTP server (no listen needed). */
  agent: supertest.Agent;
  /** JWT of the super admin created at boot. */
  adminToken: string;
  /** Admin-route upload (`POST /upload`) as the super admin (or `token`). */
  upload(buffer: Buffer, opts: UploadOptions, token?: string): Promise<{ status: number; body: any }>;
  /** Admin-route replace (`POST /upload?id=`). */
  replace(id: number, buffer: Buffer, opts: UploadOptions, token?: string): Promise<{ status: number; body: any }>;
  /** REST upload (`POST /api/upload`) with a full-access API token. */
  restUpload(buffer: Buffer, opts: UploadOptions): Promise<{ status: number; body: any }>;
  /** Programmatic upload through the upload service. Writes a temp file first. */
  serviceUpload(buffer: Buffer, opts: UploadOptions): Promise<UploadedFile[]>;
  createFolder(name: string, parent?: number): Promise<{ id: number; path: string; pathId: number }>;
  /** Reads a file record back through Strapi's own upload service. */
  findFile(id: number): Promise<UploadedFile>;
  /** Bytes of a stored upload (the file or one of its formats), read from public/. */
  readStored(url: string): Buffer;
  /** Creates an admin user whose role has exactly these permission actions; returns its JWT. */
  createLimitedAdmin(actions: string[], email?: string): Promise<string>;
  /** Messages logged through `strapi.log.info` since boot (skip reasons show up here). */
  logs: string[];
  destroy(opts?: { keepDb?: boolean }): Promise<void>;
}

export interface RemotePod {
  url: string;
  agent: ReturnType<typeof supertest>;
  adminToken: string;
  upload(buffer: Buffer, opts: UploadOptions): Promise<{ status: number; body: any }>;
  kill(): Promise<void>;
}

export async function bootApp(options: BootOptions = {}): Promise<TestApp> {
  const ownsDb = !options.databaseFile;
  const dbDir = ownsDb ? fs.mkdtempSync(path.join(os.tmpdir(), 'webpify-v4-')) : path.dirname(options.databaseFile!);
  const databaseFile = options.databaseFile ?? path.join(dbDir, 'data.db');
  process.env.DATABASE_FILENAME = databaseFile;
  process.env.WEBPIFY_TEST_CONFIG = JSON.stringify(options.webpifyConfig ?? {});
  process.env.STRAPI_TELEMETRY_DISABLED = 'true';
  process.chdir(APP_DIR);
  // Strapi refuses to boot without a public folder (git does not track empty dirs).
  fs.mkdirSync(path.join(APP_DIR, 'public', 'uploads'), { recursive: true });

  const signalEvents = ['SIGTERM', 'SIGINT'] as const;
  const preBootSignals = new Map<string, Set<Function>>(
    signalEvents.map((e) => [e, new Set(process.listeners(e))]),
  );

  const strapiModule = require_('@strapi/strapi');
  const createStrapi = strapiModule.createStrapi ?? strapiModule;
  const strapi = await createStrapi({ appDir: APP_DIR, distDir: APP_DIR }).load();

  const strapiSignalListeners = new Set<Function>();
  for (const e of signalEvents) {
    const before = preBootSignals.get(e)!;
    for (const l of process.listeners(e)) {
      if (!before.has(l)) strapiSignalListeners.add(l);
    }
  }

  const logs: string[] = [];
  for (const level of ['info', 'warn', 'debug'] as const) {
    const original = strapi.log[level].bind(strapi.log);
    strapi.log[level] = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
      return original(...args);
    };
  }

  await strapi.server.mount();
  const agent = supertest(strapi.server.httpServer);

  const registered = await agent
    .post('/admin/register-admin')
    .send({ email: ADMIN_EMAIL, password: PASSWORD, firstname: 'Ada', lastname: 'Admin' });
  // A second pod on an existing database finds the admin already registered.
  const adminToken: string = registered.body?.data?.token
    ? registered.body.data.token
    : (await agent.post('/admin/login').send({ email: ADMIN_EMAIL, password: PASSWORD })).body.data.token;

  const send = (
    method: 'post',
    url: string,
    token: string,
    buffer: Buffer,
    opts: UploadOptions,
  ) =>
    agent[method](url)
      .set('Authorization', `Bearer ${token}`)
      .attach('files', buffer, { filename: opts.filename, contentType: opts.contentType })
      .field('fileInfo', JSON.stringify({ name: opts.filename, ...opts.fileInfo }));

  let apiTokenKey: string | undefined;
  const uploadSvc = () => strapi.plugin('upload').service('upload');

  const app: TestApp = {
    databaseFile,
    strapi,
    agent,
    adminToken,
    logs,
    async upload(buffer, opts, token = adminToken) {
      const res = await send('post', '/upload', token, buffer, opts);
      return { status: res.status, body: res.body };
    },
    async replace(id, buffer, opts, token = adminToken) {
      const res = await send('post', `/upload?id=${id}`, token, buffer, opts);
      return { status: res.status, body: res.body };
    },
    async restUpload(buffer, opts) {
      if (!apiTokenKey) {
        const created = await strapi.admin.services['api-token'].create({
          name: 'webpify-test',
          type: 'full-access',
          lifespan: null,
        });
        apiTokenKey = created.accessKey;
      }
      const res = await send('post', '/api/upload', apiTokenKey!, buffer, opts);
      return { status: res.status, body: res.body };
    },
    async serviceUpload(buffer, opts) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'webpify-svc-'));
      const file = path.join(dir, opts.filename);
      fs.writeFileSync(file, buffer);
      try {
        return await uploadSvc().upload({
          data: { fileInfo: { name: opts.filename, ...opts.fileInfo } },
          files: { path: file, name: opts.filename, type: opts.contentType, size: buffer.length },
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    async createFolder(name, parent) {
      const res = await agent
        .post('/upload/folders')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name, parent: parent ?? null });
      return res.body.data;
    },
    async findFile(id) {
      return uploadSvc().findOne(id);
    },
    readStored(url) {
      return fs.readFileSync(path.join(APP_DIR, 'public', url));
    },
    async createLimitedAdmin(actions, email = 'limited@example.com') {
      const roleSvc = strapi.admin.services.role;
      const userSvc = strapi.admin.services.user;
      const role = await roleSvc.create({ name: `limited-${email}`, description: 'test role' });
      await userSvc.create({
        email,
        firstname: 'Lim',
        lastname: 'Ited',
        password: PASSWORD,
        isActive: true,
        roles: [role.id],
        registrationToken: null,
      });
      await roleSvc.assignPermissions(
        role.id,
        actions.map((action) => ({ action, subject: null, conditions: [], properties: {} })),
      );
      const login = await agent.post('/admin/login').send({ email, password: PASSWORD });
      return login.body.data.token;
    },
    async destroy(destroyOpts?: { keepDb?: boolean }) {
      // strapi.destroy() calls process.removeAllListeners(), which kills
      // vitest's worker channel; restore non-Strapi listeners afterwards so
      // Strapi's SIGTERM/SIGINT terminateStrapi handlers do not fire on an
      // already-destroyed instance when vitest shuts down the worker on Linux.
      const saved = process.eventNames().map((e) => [
        e,
        process
          .listeners(e as any)
          .filter((l) => !strapiSignalListeners.has(l) && l.name !== 'terminateStrapi'),
      ] as const);
      try {
        await strapi.destroy();
      } finally {
        for (const [event, listeners] of saved) {
          for (const l of listeners) process.on(event as any, l as any);
        }
        try {
          if (ownsDb && !destroyOpts?.keepDb) fs.rmSync(dbDir, { recursive: true, force: true });
        } catch {
          /* sqlite file may stay locked briefly on Windows */
        }
      }
    },
  };
  return app;
}

/**
 * Boots a second real Strapi v4 pod in a separate Node child process pointing
 * at the same SQLite database file (Strapi v4 has process-level singletons, so
 * two simultaneous pods must run in separate processes — just like production).
 */
export async function bootRemotePod(options: Required<Pick<BootOptions, 'databaseFile'>> & BootOptions): Promise<RemotePod> {
  const workerPath = path.resolve(__dirname, 'pod-worker.cjs');
  const child = spawn(process.execPath, [workerPath], {
    env: {
      ...process.env,
      DATABASE_FILENAME: options.databaseFile,
      WEBPIFY_TEST_CONFIG: JSON.stringify(options.webpifyConfig ?? {}),
      STRAPI_TELEMETRY_DISABLED: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const port = await new Promise<number>((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`Remote pod boot timed out.\nstderr: ${err}\nstdout: ${out}`)), 30000);
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const match = out.match(/WEBPIFY_POD_READY (\{.*\})/);
      if (match) {
        clearTimeout(timer);
        resolve(JSON.parse(match[1]!).port);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString();
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Remote pod exited early with code ${code}.\nstderr: ${err}\nstdout: ${out}`));
    });
  });

  const url = `http://127.0.0.1:${port}`;
  const agent = supertest(url);
  const login = await agent.post('/admin/login').send({ email: ADMIN_EMAIL, password: PASSWORD });
  const adminToken: string = login.body?.data?.token
    ? login.body.data.token
    : (await agent.post('/admin/register-admin').send({ email: ADMIN_EMAIL, password: PASSWORD, firstname: 'Ada', lastname: 'Admin' })).body.data.token;

  return {
    url,
    agent,
    adminToken,
    async upload(buffer, uploadOpts) {
      let req = agent.post('/upload').set('Authorization', `Bearer ${adminToken}`);
      if (uploadOpts.fileInfo) req = req.field('fileInfo', JSON.stringify(uploadOpts.fileInfo));
      return req.attach('files', buffer, { filename: uploadOpts.filename, contentType: uploadOpts.contentType });
    },
    async kill() {
      if (child.exitCode !== null || child.killed) return;
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill('SIGKILL');
      });
    },
  };
}
