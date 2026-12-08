import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Build core first (the plugin bundles it from dist), then the plugin itself.
export default function setup(): void {
  if (process.env.WEBPIFY_SKIP_BUILD) return;
  execSync('pnpm --filter @strapi-plugin-webpify/core build', { cwd: pkgDir, stdio: 'inherit', shell: true as never });
  execSync('pnpm build', { cwd: pkgDir, stdio: 'inherit', shell: true as never });
}
