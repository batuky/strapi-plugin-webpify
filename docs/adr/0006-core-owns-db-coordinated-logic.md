# Core owns database-coordinated logic; version packages are thin adapters

Refines ADR 0001. `packages/core` stays Strapi-agnostic but is no longer limited to pure logic: the bulk conversion job (job store, heartbeat lock, pause/resume/cancel, restart recovery) lives in core behind a knex-shaped port, with knex as a type-only/peer dependency. `strapi-v4` and `strapi-v5` only supply what Strapi forces to differ (how to reach knex, config key prefix, plugin-store calls, upload file shape, v5 `documentId`). Everything else behaves identically in both majors. The two near-identical copies had already drifted (lock timings, control responses, Candidate check timing) and carried a cross-pod cancel bug in both; one implementation tested against in-memory SQLite removes the drift and the multi-boot Strapi tests it needed.

## Considered Options

- **Keep DB logic per version, share only pure functions** (the ADR 0001 status quo): every fix is written twice and drifts. Rejected.
- **Support only v5 from core, freeze v4**: without a second adapter the seam is hypothetical and core bends toward v5. Rejected.
