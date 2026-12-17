# strapi-plugin-webpify

Convert PNG and JPEG images to WebP in **Strapi v5** and **Strapi v4** — both at upload time and across your existing Media Library, while preserving Originals, migrating all Usages (media fields and in-text URLs), and protecting production memory without Redis.

## Version Matrix

Both Strapi major versions are published under the single npm package name `strapi-plugin-webpify` (see [ADR-0001](docs/adr/0001-monorepo-dual-major-version-packaging.md)):

| Strapi Version | Plugin Major | npm Dist-Tag | Install Command |
|---|---|---|---|
| **Strapi v5** (`^5.0.0`) | `2.x` | `latest` | `npm install strapi-plugin-webpify` |
| **Strapi v4** (`^4.20.0`) | `1.x` | `strapi-v4` | `npm install strapi-plugin-webpify@strapi-v4` |

## Installation

### Strapi v5

```bash
npm install strapi-plugin-webpify
# or
yarn add strapi-plugin-webpify
# or
pnpm add strapi-plugin-webpify
```

### Strapi v4

```bash
npm install strapi-plugin-webpify@strapi-v4
# or
yarn add strapi-plugin-webpify@strapi-v4
# or
pnpm add strapi-plugin-webpify@strapi-v4
```

Then rebuild your Strapi admin panel and restart Strapi:

```bash
npm run build
npm run develop
```

## What It Does

1. **Upload-time conversion & ⚙ menu:** Converts uploaded PNG/JPEG images to WebP before Strapi persists them (including generated responsive formats like `thumbnail`, `small`, `medium`, `large`). No Original is kept and no Pair is created. On Strapi v5, the new Media Library is the default: it shows no strip, menu, or **Comparison**, and its uploads (Media Library, Content Manager media fields, Blocks drop zone, crop "save as copy") use server defaults. In the upload modal (Strapi v4, or Strapi v5 when opting into the legacy modal with `features.useLegacyMediaLibrary`), editors get a top strip (`Convert to WebP` toggle, file count, estimated savings), per-file `WEBP` / `ORIGINAL` badges, and an extended **⚙ menu** to override **Conversion options** (quality, PNG lossless, metadata handling, maximum dimensions) for the whole upload with an optional "Remember for next upload" preference.
2. **Comparison:** Available from any upload card marked `WEBP` and from any Bulk conversion **Candidate**. Opens an on-demand **Comparison** dialog rendered by the real server converter with a slider view (default) and side-by-side tab, Fit / 100% / 200% zoom, real size/savings/resolution/notice stats, and live **Conversion options** controls. It saves nothing.
3. **Bulk conversion & Pairs:** Lists existing Media Library **Candidates** (PNG/JPEG files not in excluded folders and not yet paired). Clicking **Start** opens a **bulk start dialog** where operators can override **Conversion options** for that job (stored with the job record so they survive pause, resume, and restarts). For each selected **Original**, the job creates a separate **WebP copy** (bypassing Strapi's own `sizeOptimization` so lossless VP8L and custom-quality WebP outputs are not re-encoded at quality 80) and performs **Usage migration** across media fields (single/multiple, components, dynamic zones, i18n, draft & publish) and in-text URLs (richtext HTML/Markdown, Strapi v5 `blocks`, JSON). Originals stay intact as **Pairs** so editors can inspect usages, **Re-migrate**, **Revert**, or delete unused files when ready.
4. **Production-safe execution:** Enforces `maxSyncMB` / `maxSyncMegapixels` limits on upload-time conversion, Bulk conversion, and Comparison previews, and runs bulk jobs with `concurrency: 1`, V8 heap-usage pause/resume guard, and database-backed single-runner locking across multiple pods — no Redis required (see [ADR-0005](docs/adr/0005-db-only-coordination-no-redis.md)).

## Configuration

Configure the plugin in `config/plugins.ts` (or `config/plugins.js`).

```ts
export default () => ({
  webpify: {
    enabled: true,
    config: {
      // --- Admin-editable defaults (can be overridden in Settings -> Webpify) ---
      convertOnUpload: true,
      quality: 80,
      lossless: false,
      metadata: 'strip',
      maxWidth: null,
      maxHeight: null,
      excludedFolders: [],
      keepIfLarger: false,

      // --- Ops limits & encoder settings (config-only, never exposed or editable in Admin) ---
      effort: 4,
      maxSyncMB: 10,
      maxSyncMegapixels: 40,
      concurrency: 1,
      delayBetweenFilesMs: 200,
      heapPauseRatio: 0.7,
      heapResumeRatio: 0.5,
      heapPollMs: 1000,
      lockTtlMs: 30_000,
      lockHeartbeatMs: 10_000,
      lockRetryMs: 15_000,

      // --- Hooks (config-only) ---
      afterMigrate: async ({ pair, direction, entries }) => {
        // Optional: invalidate cache or reindex search for migrated entries
      },
      deleteWarning: async (pair) => {
        // Optional: return a warning string shown before deleting a Pair's file
        return null;
      },
    },
  },
});
```

### Admin-Editable Options

Values saved from **Settings → Webpify** are stored in Strapi's plugin store and override `config/plugins.*`. Clicking **Reset to default** removes the stored overrides so your config values apply again.

| Option | Type | Default | Description |
|---|---|---|---|
| `convertOnUpload` | `boolean` | `true` | Convert PNG/JPEG uploads to WebP by default when no per-file override is provided. |
| `quality` | `number` (`1`–`100`) | `80` | Integer WebP encoding quality passed to `sharp`. Ignored for PNG **Originals** when `lossless` is `true`. |
| `lossless` | `boolean` | `false` | When `true`, encodes PNG **Originals** as lossless WebP (ignoring `quality`). JPEG **Originals** always stay lossy. |
| `metadata` | `'strip' \| 'keep-icc'` | `'strip'` | Metadata handling. `'strip'` removes all metadata; `'keep-icc'` preserves the ICC colour profile (e.g. Display P3) while always stripping EXIF and GPS data. |
| `maxWidth` | `number \| null` (integer `>= 1`) | `null` | Optional maximum output width in pixels. Keeps aspect ratio and never enlarges smaller images. At upload time, resizing is permanent because no Original is kept. |
| `maxHeight` | `number \| null` (integer `>= 1`) | `null` | Optional maximum output height in pixels. Keeps aspect ratio and never enlarges smaller images. At upload time, resizing is permanent because no Original is kept. |
| `excludedFolders` | `Array<string \| number>` | `[]` | Media Library folder names or numeric IDs. Subfolders of an excluded folder are automatically excluded as well. |
| `keepIfLarger` | `boolean` | `false` | When `false`, keeps the original format if the final WebP output would be larger than the input. |

### Ops Limits & Encoder Settings (Config-Only)

Config-only options are validated at Strapi startup and cannot be viewed or modified from the Admin panel.

| Option | Type | Default | Description |
|---|---|---|---|
| `effort` | `number` (integer `0`–`6`) | `4` | WebP encoder compression effort passed to `sharp` (`0` = fastest, `6` = smallest/slowest). Config-only so CPU cost stays an operator decision. |
| `maxSyncMB` | `number` | `10` | Maximum file size (MB) allowed for upload-time conversion, Bulk conversion (skipped with reason `threshold`), and Comparison previews. Larger files are skipped without failing. |
| `maxSyncMegapixels` | `number` | `40` | Maximum image pixel count (megapixels) allowed for upload-time conversion, Bulk conversion (skipped with reason `threshold`), and Comparison previews. Larger images are skipped cleanly. |
| `concurrency` | `number` (integer `>= 1`) | `1` | Number of files processed concurrently inside a bulk conversion job. |
| `delayBetweenFilesMs` | `number` (`>= 0`) | `200` | Pause in milliseconds between bulk-converted files to keep the event loop responsive. |
| `heapPauseRatio` | `number` (`0`–`1`) | `0.7` | V8 heap usage ratio (`used / heap_size_limit`) at which a running bulk job automatically pauses (`pauseReason: 'heap'`). |
| `heapResumeRatio` | `number` (`0`–`1`, `< heapPauseRatio`) | `0.5` | V8 heap usage ratio below which a heap-paused bulk job automatically resumes. |
| `heapPollMs` | `number` (`> 0`) | `1000` | Interval in milliseconds between memory checks while a job is heap-paused. |
| `lockTtlMs` | `number` (`> 0`) | `30000` | Database lock TTL in milliseconds before another pod may take over an abandoned job. |
| `lockHeartbeatMs` | `number` (`> 0`) | `10000` | Interval in milliseconds at which the active pod renews its database lock heartbeat. |
| `lockRetryMs` | `number` (`> 0`) | `15000` | Interval in milliseconds for retrying DB lock acquisition across pods. |

### Hooks (Config-Only)

| Option | Signature | Description |
|---|---|---|
| `afterMigrate` | `(report: { pair, direction, entries }) => void \| Promise<void>` | Called after every forward Usage migration (bulk conversion or re-migrate) and after every Revert. Errors are logged and never roll back the completed migration. |
| `deleteWarning` | `(pair) => string \| null \| undefined \| Promise<string \| null \| undefined>` | Evaluated when listing Pairs; non-empty strings are displayed to editors as an extra warning before deleting a Pair's file. |

## RBAC Permissions

Webpify registers four Admin RBAC actions under **Settings → Roles → Plugins → Webpify**:

| Action UID | Access Granted |
|---|---|
| `plugin::webpify.read` | View Bulk conversion **Candidates**, job progress, and **Pairs** (`GET /candidates`, `GET /jobs`, `GET /jobs/:id`, `GET /pairs`). |
| `plugin::webpify.convert` | Start, pause, resume, and cancel bulk jobs; **Re-migrate** and **Revert** Pairs (`POST /jobs`, `POST /jobs/:id/*`, `POST /pairs/:id/revert`, `POST /pairs/:id/remigrate`). |
| `plugin::webpify.delete` | Permanently delete unused **Pair** files (`POST /pairs/delete`, and `DELETE /pairs/:id/files/:side` in Strapi v5). Without this permission, delete actions in the Pairs view are disabled. |
| `plugin::webpify.settings` | View, update, and reset plugin settings in **Settings → Webpify** (`GET /settings`, `PUT /settings`, `DELETE /settings`). |

## Preview Endpoint (Comparison)

Both Strapi v4 and Strapi v5 expose the same Admin route for rendering a **Comparison** preview without saving any media record, file, or **Pair**:

- **Route:** `POST /webpify/preview`
- **Permission:** `plugin::upload.assets.create` (returns `403` without it)
- **Limits:** Enforces the same `maxSyncMB` and `maxSyncMegapixels` limits as upload-time conversion.

### Request

Provide **either** one uploaded file **or** an existing Media Library file ID (providing both or neither returns `400`):

- **File mode** (`multipart/form-data`):
  - `file`: single image file
  - Optional **Conversion options** as form fields: `quality` (`1`–`100`), `lossless` (`true` | `false`), `metadata` (`"strip"` | `"keep-icc"`), `maxWidth` (positive integer or empty/`null`), `maxHeight` (positive integer or empty/`null`), `keepIfLarger` (`true` | `false`)
- **ID mode** (`application/json` or `multipart/form-data`):
  - `fileId`: positive integer ID of an existing Media Library file (read through the same local/HTTP path used by bulk conversion; returns `404` if not found)
  - Optional **Conversion options**: `quality` (`1`–`100`), `lossless` (`boolean`), `metadata` (`"strip"` | `"keep-icc"`), `maxWidth` (`number | null`), `maxHeight` (`number | null`), `keepIfLarger` (`boolean`)

Omitted Conversion options fall back to the resolved plugin settings.

### Response (`200 OK`, `application/json`)

When converted:

```json
{
  "data": {
    "status": "converted",
    "image": "data:image/webp;base64,...",
    "mime": "image/webp",
    "originalBytes": 48210,
    "outputBytes": 14320,
    "width": 1200,
    "height": 900,
    "mode": "lossy",
    "quality": 80,
    "skipReason": null
  }
}
```

When skipped (`skipReason` is `"larger"`, `"threshold"`, or `"unsupported"`):

```json
{
  "data": {
    "status": "skipped",
    "image": null,
    "mime": null,
    "originalBytes": 48210,
    "outputBytes": null,
    "width": null,
    "height": null,
    "mode": "lossy",
    "quality": 80,
    "skipReason": "threshold"
  }
}
```

## Usage Migration, Lifecycle Hooks & `afterMigrate`

> **Important:** Bulk conversion, **Re-migrate**, and **Revert** update media relations and in-text URLs directly in the database inside a transaction (see [ADR-0003](docs/adr/0003-direct-db-usage-migration.md)). This preserves `updatedAt` / `updatedBy`, avoids corrupting draft/published states, and keeps bulk jobs fast — **it intentionally does NOT trigger Strapi content-type lifecycle hooks (`beforeUpdate`, `afterUpdate`).**

If your application relies on lifecycles for search indexing (e.g., Meilisearch, Algolia), webhook triggers, or CDN/ISR cache invalidation, subscribe via the `afterMigrate` config hook or the `webpify.migrated` event on `strapi.eventHub`.

### Using `afterMigrate` in `config/plugins.ts`

```ts
export default () => ({
  webpify: {
    enabled: true,
    config: {
      afterMigrate: async ({ pair, direction, entries }) => {
        // direction: 'forward' (Original -> WebP copy) | 'revert' (WebP copy -> Original)
        // pair: { id, originalId, webpId }
        // entries: array of affected entries ({ uid, id } on v4; { uid, id, documentId } on v5)
        for (const entry of entries) {
          strapi.log.info(
            `[webpify] ${direction} migrated pair #${pair.id} on ${entry.uid}#${entry.id}`,
          );
        }
        // Example: reindex affected entries in Meilisearch or purge CDN cache
        // await reindexEntries(entries);
      },
    },
  },
});
```

### Listening to `webpify.migrated` via `strapi.eventHub`

```ts
// src/index.ts
export default {
  bootstrap({ strapi }) {
    strapi.eventHub.on('webpify.migrated', async ({ pair, direction, entries }) => {
      // Trigger cache invalidation or downstream sync
      await strapi.service('api::search.reindex').enqueue(entries);
    });
  },
};
```

## `deleteWarning(pair)` Example

Use `deleteWarning` to show a domain-specific warning in the **Pairs** delete confirmation dialog — for example, reminding editors not to delete an Original until your static site / CDN has been rebuilt with the new WebP URLs:

```ts
export default () => ({
  webpify: {
    enabled: true,
    config: {
      deleteWarning: async (pair) => {
        const lastBuild = await strapi
          .store({ type: 'core', name: 'deploy' })
          .get({ key: 'lastFrontendBuildAt' });

        if (!lastBuild) {
          return 'A frontend build has not run yet. Deleting the Original may break cached pages until the next deploy.';
        }
        return null;
      },
    },
  },
});
```

> **Strapi v5 Content History:** Older snapshots in Strapi v5 Content History reference files by ID. Migrating usages to the WebP copy does not break Content History, but permanently deleting the Original will leave missing images in historical snapshots. The v5 Pairs UI displays a built-in warning before deletion.

## Graceful Degradation

Webpify is designed so it **never blocks or breaks uploads**:

- **Unsupported formats:** GIF, SVG, WebP, PDF, video, and other non-PNG/JPEG files pass through untouched.
- **Excluded folders:** Files uploaded into an excluded folder (or any of its subfolders) are not converted at upload time and are excluded from Bulk conversion Candidates.
- **Missing `plugin::webpify.settings` permission:** Editors without settings permission cannot view or change global defaults, while upload-time conversion continues to apply the server-configured defaults cleanly.
- **Strapi v5 new Media Library vs. legacy modal:** Strapi v5's new Media Library is the default and has no pre-upload modal. Webpify skips attaching its upload-modal module while the new Media Library is active: it shows no strip, menu, or **Comparison**, and its uploads (Media Library, Content Manager media fields, Blocks drop zone, crop "save as copy") use server defaults. Teams that want the upload modal UI on Strapi v5 can opt into the legacy modal with `features.useLegacyMediaLibrary`. In Strapi v4 and Strapi v5's legacy upload modal, if a card cannot be matched to its picked `File`, its badge is omitted; if the strip cannot attach, the server default applies.
- **REST `/api/upload` and programmatic uploads:** Strapi's REST `/api/upload` schema strips unknown `fileInfo` keys, so REST and programmatic uploads follow the configured/saved `convertOnUpload` and **Conversion options** defaults. Per-file overrides apply to Admin UI uploads only (see [ADR-0004](docs/adr/0004-upload-choice-via-request-interception.md)).
- **Replace media:** Replacing an existing file in the Media Library is **never** converted; the replacement keeps its own format and logs skip reason `replace`.
- **Size and pixel limits:** Uploads exceeding `maxSyncMB` or `maxSyncMegapixels` are uploaded in their original format rather than failing or risking OOM; Bulk conversion skips over-threshold **Originals** with reason `threshold`.

## Out of Scope

The following are intentionally out of scope (see [spec #2](https://github.com/batuky/strapi-plugin-webpify/issues/2) and [spec #31](https://github.com/batuky/strapi-plugin-webpify/issues/31)):

- Content-hash duplicate detection.
- AVIF or target formats other than WebP.
- Converting GIF, TIFF, or SVG files.
- Separate quality values per input format (`pngQuality` / `jpegQuality`) or near-lossless mode.
- Keeping full EXIF / GPS metadata (only ICC colour profiles can be kept via `metadata: 'keep-icc'`).
- Upload modal UI, preference store, or request interception in Strapi v5's new Media Library.
- Streaming or file-path based conversion, job retention/cleanup, cron or CLI triggers, Content-API (API token) routes, and job-finished notifications.
- Additional admin languages beyond English and Turkish.
- Intercepting or blocking Strapi's built-in Media Library delete flow.
- Automatic deletion of Originals (deletion is always an explicit user action).
- Redis or external queue/lock infrastructure.
- Queuing oversized synchronous uploads for background conversion automatically.
- Pessimistic locking between concurrent content editing and Usage migration (live usage detection + **Re-migrate** are provided instead).
- Triggering Strapi content-type lifecycle hooks during Usage migration (use `afterMigrate` / `webpify.migrated` instead).
- Treating manually uploaded same-named files as plugin **Pairs**.

See [GLOSSARY.md](GLOSSARY.md) and [`docs/adr/`](docs/adr/) for canonical domain terminology and architecture decision records.

## Contributing & Local Development

This repository is a `pnpm` monorepo (Node 22 — see [`.nvmrc`](.nvmrc)):

- `packages/core` (`@strapi-plugin-webpify/core`, private) — Strapi-agnostic WebP converter (`sharp`), URL rewriter (HTML, Markdown, Strapi v5 `blocks`, JSON), and heap-guarded bulk job runner.
- `packages/strapi-v4` (`1.x` / `strapi-v4` release track) — Strapi v4 server & admin adapter (`@strapi/design-system` v1, `@strapi/helper-plugin`, SQLite integration tests).
- `packages/strapi-v5` (`2.x` / `latest` release track) — Strapi v5 server & admin adapter (`@strapi/design-system` v2, `@strapi/strapi/admin`, SQLite integration tests).

### Commands

```bash
# Install dependencies
pnpm install

# Build all packages
pnpm build

# Typecheck all packages
pnpm typecheck

# Run all workspace tests (core, v4, v5) + packaging & translation tests
pnpm test

# Run packaging & npm pack dry-run verification for both 1.x (v4) and 2.x (v5)
pnpm run test:packaging
pnpm run test:translations
pnpm run pack:verify
```

### Staging a 1.x / 2.x Release

```bash
# Verify both v4 (1.x, dist-tag: strapi-v4) and v5 (2.x, dist-tag: latest) tarballs
pnpm run pack:verify

# Stage publish-ready directories for npm publish
node scripts/stage-release.mjs --track v4 --out ./release-v4
node scripts/stage-release.mjs --track v5 --out ./release-v5
```

## License

[MIT](LICENSE) © Batuhan Kaya
