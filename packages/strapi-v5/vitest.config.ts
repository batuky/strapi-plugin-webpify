import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Strapi reads process.cwd(): needs real processes (no worker threads) and one app at a time.
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Strapi require()s the plugin outside vite-node, so tests run against the built dist.
    globalSetup: ['./tests/global-setup.ts'],
  },
});
