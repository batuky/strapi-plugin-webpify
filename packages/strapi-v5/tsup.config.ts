import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { 'server/index': 'server/src/index.ts' },
  format: ['cjs', 'esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'node18',
  noExternal: ['@strapi-plugin-webpify/core'],
  external: ['@strapi/strapi', 'sharp'],
});
