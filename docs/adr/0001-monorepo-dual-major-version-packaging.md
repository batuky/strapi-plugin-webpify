# Single npm package name with a monorepo for Strapi v4 and v5

The plugin supports both Strapi v4 and v5 using the same layout as `strapi-plugin-component-copier`: a pnpm monorepo with `packages/core` (Strapi-agnostic conversion, URL rewriting, and job runner), `packages/strapi-v4`, and `packages/strapi-v5`. Both tracks publish under the single npm name `strapi-plugin-webpify` — `1.x` for v4 (dist-tag `strapi-v4`) and `2.x` for v5 (dist-tag `latest`). Rationale and considered alternatives follow `strapi-plugin-component-copier`'s `docs/adr/0002-monorepo-dual-major-version-packaging.md`.
