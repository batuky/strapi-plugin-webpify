import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    // Strapi reads process.cwd(): needs real processes (no worker threads) and one app at a time.
    pool: 'forks',
    // Design-system ships ESM that named-imports CJS lodash; let vite-node transform it.
    server: { deps: { inline: [/@strapi\/design-system/, /@strapi\/icons/, /@strapi\/ui-primitives/] } },
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Strapi require()s the plugin outside vite-node, so tests run against the built dist.
    globalSetup: ['./tests/global-setup.ts'],
  },
});
