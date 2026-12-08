# Changelog

All notable changes to `@strapi-plugin-webpify/strapi-v4` (`1.x` track, npm dist-tag `strapi-v4`) and `@strapi-plugin-webpify/strapi-v5` (`2.x` track, npm dist-tag `latest`) are documented in this file.

## v4 `1.0.0` / v5 `2.0.0`

Initial releases of `strapi-plugin-webpify` for Strapi v4 (`1.0.0`) and Strapi v5 (`2.0.0`).

### Features

- **Upload-time conversion:** Converts PNG, JPG, and JPEG uploads to WebP before persistence via `sharp` (`keepIfLarger`, `maxSyncMB`, `maxSyncMegapixels`, `excludedFolders`, and Replace media skip with `replace` reason).
- **Upload modal controls:** Adds a conversion strip and per-file card badges (`WEBP` / `ORIGINAL`) in the Strapi v4 upload modal and Strapi v5 legacy upload modal, carrying per-file choices in `fileInfo.webpify` with graceful degradation when the UI or settings endpoint is unavailable.
- **Settings & RBAC:** Admin settings page (`/settings/webpify`, `en` + `tr`) with plugin-store overrides and reset-to-defaults, plus `plugin::webpify.read`, `plugin::webpify.convert`, and `plugin::webpify.settings` permissions (`GET /webpify/upload-defaults` requires only `plugin::upload.read`).
- **Bulk conversion & Usage migration:** Background job creating WebP copies for existing Candidates, moving media field relations (`files_related_morphs` / `files_related_mph`, including components, dynamic zones, and Strapi v5 draft + published rows) and paginated inline text/blocks/JSON URLs directly in the database, with per-file rollback on failure and `afterMigrate` / `webpify.migrated` notifications.
- **Job durability:** Pause, resume, and cancel controls, heap-usage pause/resume guard, multi-pod database heartbeat lock (`ADR-0005`), and automatic resume after restart without duplicate WebP copies.
- **Pairs view, guarded delete & Revert:** Lists plugin-recorded Pairs with sizes and media + text usage counts, blocks deleting in-use files (`409`), supports optional `deleteWarning(pair)` (plus Strapi v5 Content History warning when deleting an Original), Revert (`direction: 'revert'`), and Re-migrate.
