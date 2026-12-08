import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: { 'server/index': 'server/src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    clean: true,
    sourcemap: true,
    target: 'node18',
    noExternal: ['@strapi-plugin-webpify/core'],
    external: ['@strapi/strapi', 'sharp'],
  },
  {
    // Admin bundle loaded by the Strapi admin panel; the host provides react, router and the design system.
    entry: { 'admin/index': 'admin/src/index.ts' },
    format: ['cjs', 'esm'],
    dts: false,
    clean: false,
    sourcemap: true,
    target: 'es2020',
    platform: 'browser',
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
