import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PUBLISHED_PACKAGE_NAME,
  RELEASE_TRACKS,
  buildPublishManifest,
  runNpmPackDryRun,
  stageReleasePackage,
  verifyBuiltBundles,
} from '../scripts/release-packaging.mjs';

const REPO_ROOT = path.resolve(__dirname, '..');
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function readJson(rel: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Single npm name, dual major packaging (ADR-0001)', () => {
  it('publishes under the single name strapi-plugin-webpify', () => {
    expect(PUBLISHED_PACKAGE_NAME).toBe('strapi-plugin-webpify');
    for (const track of ['v4', 'v5'] as const) {
      const manifest = buildPublishManifest(
        readJson(RELEASE_TRACKS[track].packageDir + '/package.json'),
        track,
      );
      expect(manifest.name).toBe('strapi-plugin-webpify');
    }
  });

  it('maps 1.x to the strapi-v4 dist-tag with a Strapi v4 peer', () => {
    const raw = readJson('packages/strapi-v4/package.json');
    const manifest = buildPublishManifest(raw, 'v4');
    expect(manifest.version).toMatch(/^1\.\d+\.\d+/);
    expect(manifest.publishConfig).toEqual({ access: 'public', tag: 'strapi-v4' });
    expect(manifest.peerDependencies['@strapi/strapi']).toBe('^4.15.0');
  });

  it('maps 2.x to the latest dist-tag with a Strapi v5 peer', () => {
    const raw = readJson('packages/strapi-v5/package.json');
    const manifest = buildPublishManifest(raw, 'v5');
    expect(manifest.version).toMatch(/^2\.\d+\.\d+/);
    expect(manifest.publishConfig).toEqual({ access: 'public', tag: 'latest' });
    expect(manifest.peerDependencies['@strapi/strapi']).toBe('^5.0.0');
  });

  it('is MIT licensed with Strapi Marketplace metadata, and drops dev-only fields', () => {
    expect(fs.readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8')).toMatch(/^MIT License/);
    for (const track of ['v4', 'v5'] as const) {
      const manifest = buildPublishManifest(
        readJson(RELEASE_TRACKS[track].packageDir + '/package.json'),
        track,
      );
      expect(manifest.license).toBe('MIT');
      expect(manifest.strapi).toMatchObject({ name: 'webpify', kind: 'plugin', displayName: 'Webpify' });
      expect(manifest.devDependencies).toBeUndefined();
      expect(manifest.scripts).toBeUndefined();
    }
  });

  it('rejects workspace: runtime dependencies and a wrong major for the track', () => {
    const raw = readJson('packages/strapi-v4/package.json');
    expect(() =>
      buildPublishManifest(
        { ...raw, dependencies: { '@strapi-plugin-webpify/core': 'workspace:*' } },
        'v4',
      ),
    ).toThrow(/workspace:/);
    expect(() => buildPublishManifest({ ...raw, version: '2.0.0' }, 'v4')).toThrow(/major/i);
    expect(() => buildPublishManifest(raw, 'v6' as never)).toThrow(/track/i);
  });

  it('verifies compiled v4 and v5 bundles inline core cleanly without bundling Strapi or React peer dependencies', () => {
    const v4Result = verifyBuiltBundles(path.join(REPO_ROOT, RELEASE_TRACKS.v4.packageDir), 'v4');
    expect(v4Result.ok, v4Result.errors.join('\n')).toBe(true);
    expect(v4Result.checkedFiles).toEqual(
      expect.arrayContaining(['dist/server/index.js', 'dist/admin/index.js']),
    );

    const v5Result = verifyBuiltBundles(path.join(REPO_ROOT, RELEASE_TRACKS.v5.packageDir), 'v5');
    expect(v5Result.ok, v5Result.errors.join('\n')).toBe(true);
    expect(v5Result.checkedFiles).toEqual(
      expect.arrayContaining([
        'dist/server/index.js',
        'dist/server/index.mjs',
        'dist/admin/index.js',
        'dist/admin/index.mjs',
      ]),
    );
  });

  it('stages both v4 (1.x) and v5 (2.x) release packages and produces clean npm pack --dry-run tarballs', () => {
    for (const track of ['v4', 'v5'] as const) {
      const stageDir = createTempDir(`webpify-pack-${track}-`);
      const staged = stageReleasePackage({
        repoRoot: REPO_ROOT,
        track,
        outDir: stageDir,
      });

      expect(staged.manifest.name).toBe(PUBLISHED_PACKAGE_NAME);
      expect(fs.existsSync(path.join(stageDir, 'README.md'))).toBe(true);
      expect(fs.existsSync(path.join(stageDir, 'LICENSE'))).toBe(true);

      const tarball = runNpmPackDryRun(stageDir) as {
        name: string;
        version: string;
        files: Array<{ path: string }>;
      };

      expect(tarball.name).toBe(PUBLISHED_PACKAGE_NAME);
      const expectedMajor = track === 'v4' ? '1.' : '2.';
      expect(tarball.version.startsWith(expectedMajor)).toBe(true);

      const filePaths = tarball.files.map((f) => f.path);
      expect(filePaths).toContain('package.json');
      expect(filePaths).toContain('README.md');
      expect(filePaths).toContain('LICENSE');

      if (track === 'v4') {
        expect(filePaths).toContain('strapi-server.js');
        expect(filePaths).toContain('strapi-admin.js');
        expect(filePaths).toContain('dist/server/index.js');
        expect(filePaths).toContain('dist/server/index.d.ts');
        expect(filePaths).toContain('dist/admin/index.js');
      } else {
        expect(filePaths).toContain('dist/server/index.js');
        expect(filePaths).toContain('dist/server/index.mjs');
        expect(filePaths).toContain('dist/server/index.d.ts');
        expect(filePaths).toContain('dist/admin/index.js');
        expect(filePaths).toContain('dist/admin/index.mjs');
      }

      // No source, tests, or config leaks
      for (const filePath of filePaths) {
        expect(filePath).not.toMatch(/^(server|admin|tests)\//);
        expect(filePath).not.toMatch(/tsconfig|vitest|tsup/);
      }
    }
  }, 30_000);
});
