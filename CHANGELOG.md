# Changelog

All notable changes to `@strapi-plugin-webpify/strapi-v4` (`1.x` track, npm dist-tag `strapi-v4`) and `@strapi-plugin-webpify/strapi-v5` (`2.x` track, npm dist-tag `latest`) are documented in this file.

## Unreleased

### Changed

- **Separate `plugin::webpify.delete` permission:** Deleting Pair files (`POST /webpify/pairs/delete` in v4 and v5, and `DELETE /webpify/pairs/:id/files/:side` in v5) now requires `plugin::webpify.delete` instead of `plugin::webpify.convert`, and delete actions in the Pairs view are disabled without it. Revert, Re-migrate, and bulk job actions stay under `plugin::webpify.convert`. **Upgrade note:** Existing roles holding only `plugin::webpify.convert` must be granted `plugin::webpify.delete` to keep deleting Pair files.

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
