import { spawnSync } from 'node:child_process';
import path from 'node:path';

// Strapi require()s the plugin outside vite-node, so TypeScript source is not
// loaded: tests run against the built dist.
export default function setup() {
  const cwd = path.resolve(__dirname, '..');
  const result = spawnSync('pnpm exec tsup', { cwd, shell: true, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('webpify v4 build failed');
}
