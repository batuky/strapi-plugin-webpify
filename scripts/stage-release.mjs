import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNpmPackDryRun, stageReleasePackage } from './release-packaging.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const verifyOnly = args.includes('--verify');
const trackArgIndex = args.indexOf('--track');
const outArgIndex = args.indexOf('--out');

const tracks =
  trackArgIndex !== -1 && args[trackArgIndex + 1]
    ? [args[trackArgIndex + 1]]
    : ['v4', 'v5'];

for (const track of tracks) {
  if (track !== 'v4' && track !== 'v5') {
    throw new Error(`Invalid --track value "${track}". Expected "v4" or "v5".`);
  }

  const outDir =
    outArgIndex !== -1 && args[outArgIndex + 1]
      ? path.resolve(args[outArgIndex + 1])
      : fs.mkdtempSync(path.join(os.tmpdir(), `webpify-${track}-`));

  try {
    const staged = stageReleasePackage({ repoRoot, track, outDir });
    const tarball = runNpmPackDryRun(outDir);
    console.log(
      `[OK] ${track}: ${tarball.name}@${tarball.version} (tag: ${staged.manifest.publishConfig.tag}) — ${tarball.files.length} files, ${tarball.size} bytes`,
    );
    if (!verifyOnly && outArgIndex !== -1) {
      console.log(`Staged release directory: ${outDir}`);
    }
  } finally {
    if (verifyOnly || outArgIndex === -1) {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }
}
