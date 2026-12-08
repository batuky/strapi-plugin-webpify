# Strapi v4 ve v5 için tek npm adı altında monorepo

Plugin hem Strapi v4 hem v5'i destekler. `strapi-plugin-component-copier` ile aynı düzeni kullanırız: pnpm monorepo, `packages/core` (Strapi'den bağımsız dönüştürme, URL değiştirme, tarama), `packages/strapi-v4`, `packages/strapi-v5`. Tek npm adı `strapi-plugin-webpify`; `1.x` v4 için (dist-tag `strapi-v4`), `2.x` v5 için (dist-tag `latest`). Gerekçe ve alternatifler: component-copier `docs/adr/0002-monorepo-dual-major-version-packaging.md`.
