# Changelog

All notable changes to `@strapi-plugin-webpify/strapi-v4` (`1.x` track, npm dist-tag `strapi-v4`) and `@strapi-plugin-webpify/strapi-v5` (`2.x` track, npm dist-tag `latest`) are documented in this file.

## v4 `1.2.0` / v5 `2.2.0`

### Features

- **Conversion options (`lossless`, `metadata`, `maxWidth`, `maxHeight`, and config-only `effort`):** Added PNG-only lossless WebP encoding (ignores quality for PNG **Originals** while keeping JPEG lossy), metadata handling (`strip` default or `keep-icc` to preserve ICC colour profiles while always dropping EXIF/GPS), optional aspect-ratio-preserving downscale limits (`maxWidth` / `maxHeight`, never upscaling, with a permanent-resize notice in **Settings → Webpify**), and config-only encoder `effort` (`0`–`6`, default `4`, validated at startup).
- **Per-upload Conversion options menu (⚙):** Extended the upload modal strip's ⚙ menu (Strapi v4 and Strapi v5 legacy modal) with quality, PNG lossless, metadata, maximum dimensions, and "Remember for next upload", carrying the upload-wide choice in `fileInfo.webpify`.
- **Bulk conversion start dialog & persisted job options:** Added a start dialog in the Bulk conversion view so operators can override **Conversion options** per job; chosen options are stored on the job record (`ADR-0005`) and survive pause, resume, and restarts. Bulk-uploaded **WebP copies** bypass Strapi's own `sizeOptimization` so lossless and custom-quality outputs are not re-encoded at quality 80.
- **Comparison dialog & preview endpoint (`POST /webpify/preview`):** Added an on-demand **Comparison** dialog (slider default + side-by-side tab, Fit / 100% / 200% zoom, live option editing, and real converter size, savings, and notice stats) accessible from upload cards marked `WEBP` and from Bulk conversion **Candidates**. Powered by `POST /webpify/preview` (`plugin::upload.assets.create`), supporting uploaded files and existing Media Library `fileId`s without persisting any media.

### Changed

- **Separate `plugin::webpify.delete` permission:** Deleting Pair files (`POST /webpify/pairs/delete` in v4 and v5, and `DELETE /webpify/pairs/:id/files/:side` in v5) now requires `plugin::webpify.delete` instead of `plugin::webpify.convert`, and delete actions in the Pairs view are disabled without it. Revert, Re-migrate, and bulk job actions stay under `plugin::webpify.convert`. **Upgrade note:** Existing roles holding only `plugin::webpify.convert` must be granted `plugin::webpify.delete` to keep deleting Pair files.
- **Bulk conversion size & pixel limits:** Bulk conversion now enforces `maxSyncMB` and `maxSyncMegapixels`, skipping over-threshold **Originals** with reason `threshold` rather than risking OOM.
- **Strapi v5 new Media Library handling:** Skips attaching the legacy upload-modal module when Strapi v5's new Media Library is active (uploads continue using server defaults) and documents the `features.useLegacyMediaLibrary` opt-in.

### Fixed

- **Strapi v5 sidebar icon color:** Resolved Strapi design-system `fill` tokens (such as `neutral500`) via `ThemeContext` with a `currentColor` fallback so the Strapi v5 sidebar icon matches built-in navigation icons in light and dark themes instead of rendering black.
- **Upload-card chip overlap (Strapi v4 and Strapi v5 legacy modal):** Moved the `WEBP`/`ORIGINAL` badge and `Compare` button into a footer row below the card body so they no longer overlap Strapi's checkbox, remove, and edit controls on the thumbnail.

## v4 `1.1.2`

### Changed

- **Quality setting hint (Strapi v4):** Clarified the quality field hint (`1 to 100. Higher keeps more detail and makes larger files.`) in English and Turkish to match Strapi v5.

## v4 `1.1.1` / v5 `2.1.1`

### Changed

- **Admin sidebar icon:** Added a custom Webpify SVG icon for the plugin menu link in both Strapi v4 (previously missing) and Strapi v5.
- **Consistent admin labels:** Renamed the sidebar link and plugin page title to `Webpify`, aligned the Strapi v4 settings link (`WebP` → `Webpify`), and labeled the first tab `Bulk conversion` (`Toplu dönüşüm`) in both versions.

## v4 `1.1.0` / v5 `2.1.0`

### Changed

- **Unified bulk conversion job in core:** Moved the Bulk conversion job (job store, heartbeat lock, pause/resume/cancel, heap pause, scheduling, and restart recovery) into `@strapi-plugin-webpify/core` behind a knex port (`ADR-0006`) so Strapi v4 and v5 share one implementation.
- **Control on finished jobs:** `POST /webpify/jobs/:id/{pause,resume,cancel}` on a `completed` or `cancelled` job now returns `200` with the unchanged job view in both versions (previously `409` in Strapi v4).
- **Lock and scheduling settings:** Removed `jobPollMs` from Strapi v4 in favour of event-driven scheduling with retry; unified lock defaults to `lockTtlMs: 30000`, `lockHeartbeatMs: 10000`, and `lockRetryMs: 15000` in both versions (previously `60000`/`15000` in v4 and `lockRetryMs: 1000` in v5).
- **Unified Pair schema:** Renamed `usageCount` to `migratedUsageCount` and unified `jobId`, `originalBytes`, and `webpBytes` across v4 and v5.
- **Empty Candidate job creation:** Creating a bulk conversion job when no Candidates match now creates an empty job (`202`) in both versions instead of returning `400` in Strapi v4.

### Fixed

- **Cross-pod job control and lock-loss handover:** Pause, resume, and cancel sent to any pod now propagate to the running pod within one file, final status writes never overwrite `cancelled` or user-`paused`, and a pod that loses its DB lock stops without writing a final status so another pod can take over cleanly.
- **At most one Pair per Original:** Enforced a database-level unique index on `webpify_pairs(original_id)` in both versions; a competing attempt skips with reason `paired` and removes its duplicate WebP copy.

## v4 `1.0.0` / v5 `2.0.0`

Initial releases of `strapi-plugin-webpify` for Strapi v4 (`1.0.0`) and Strapi v5 (`2.0.0`).

### Features

- **Upload-time conversion:** Converts PNG, JPG, and JPEG uploads to WebP before persistence via `sharp` (`keepIfLarger`, `maxSyncMB`, `maxSyncMegapixels`, `excludedFolders`, and Replace media skip with `replace` reason).
- **Upload modal controls:** Adds a conversion strip and per-file card badges (`WEBP` / `ORIGINAL`) in the Strapi v4 upload modal and Strapi v5 legacy upload modal, carrying per-file choices in `fileInfo.webpify` with graceful degradation when the UI or settings endpoint is unavailable.
- **Settings & RBAC:** Admin settings page (`/settings/webpify`, `en` + `tr`) with plugin-store overrides and reset-to-defaults, plus `plugin::webpify.read`, `plugin::webpify.convert`, and `plugin::webpify.settings` permissions (`GET /webpify/upload-defaults` requires only `plugin::upload.read`).
- **Bulk conversion & Usage migration:** Background job creating WebP copies for existing Candidates, moving media field relations (`files_related_morphs` / `files_related_mph`, including components, dynamic zones, and Strapi v5 draft + published rows) and paginated inline text/blocks/JSON URLs directly in the database, with per-file rollback on failure and `afterMigrate` / `webpify.migrated` notifications.
- **Job durability:** Pause, resume, and cancel controls, heap-usage pause/resume guard, multi-pod database heartbeat lock (`ADR-0005`), and automatic resume after restart without duplicate WebP copies.
- **Pairs view, guarded delete & Revert:** Lists plugin-recorded Pairs with sizes and media + text usage counts, blocks deleting in-use files (`409`), supports optional `deleteWarning(pair)` (plus Strapi v5 Content History warning when deleting an Original), Revert (`direction: 'revert'`), and Re-migrate.
