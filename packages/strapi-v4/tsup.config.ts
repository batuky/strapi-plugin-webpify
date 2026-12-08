import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: { 'server/index': 'server/src/index.ts' },
    format: ['cjs'],
    dts: true,
    sourcemap: true,
    target: 'node18',
    noExternal: ['@strapi-plugin-webpify/core'],
    external: ['@strapi/strapi', 'sharp'],
  },
  {
    // Admin bundle, consumed by strapi-admin.js and compiled again by Strapi's admin build.
    entry: { 'admin/index': 'admin/src/index.tsx' },
    format: ['cjs'],
    sourcemap: true,
    target: 'es2020',
    external: [
      'react',
      'react-dom',
      'react-intl',
      'react-router-dom',
      'styled-components',
      /^@strapi\//,
    ],
  },
]);
