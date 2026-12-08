import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const PUBLISHED_PACKAGE_NAME = 'strapi-plugin-webpify';

export const RELEASE_TRACKS = {
  v4: {
    track: 'v4',
    packageDir: 'packages/strapi-v4',
    expectedMajor: 1,
    distTag: 'strapi-v4',
    requiredBundles: ['dist/server/index.js', 'dist/admin/index.js'],
    expectedExternalPeers: [
      'react',
      'react-intl',
      '@strapi/design-system',
      '@strapi/helper-plugin',
    ],
  },
  v5: {
    track: 'v5',
    packageDir: 'packages/strapi-v5',
    expectedMajor: 2,
    distTag: 'latest',
    requiredBundles: [
      'dist/server/index.js',
      'dist/server/index.mjs',
      'dist/admin/index.js',
      'dist/admin/index.mjs',
    ],
    expectedExternalPeers: [
      'react',
      'react-intl',
      '@strapi/design-system',
      '@strapi/icons',
      '@strapi/strapi/admin',
    ],
  },
};

const FORBIDDEN_BUNDLED_MARKERS = [
  'SECRET_DO_NOT_PASS_THIS_OR_YOU_WILL_BE_FIRED',
  '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED',
  'StyledComponent',
  'react-dom.production.min.js',
];

/**
 * Turns a workspace adapter package.json into the publish-ready manifest of the single
 * npm package `strapi-plugin-webpify` (v4 -> 1.x / dist-tag strapi-v4, v5 -> 2.x / latest).
 *
 * @param {Record<string, any>} rawManifest
 * @param {'v4' | 'v5'} track
 */
export function buildPublishManifest(rawManifest, track) {
  const trackConfig = RELEASE_TRACKS[track];
  if (!trackConfig) {
    throw new Error(`Unknown release track "${String(track)}". Expected "v4" or "v5".`);
  }

  const version = String(rawManifest.version ?? '');
  const majorMatch = /^(\d+)\.\d+\.\d+/.exec(version);
  if (!majorMatch) {
    throw new Error(`Invalid semver version "${version}" for ${track} track.`);
  }
  const major = Number(majorMatch[1]);
  if (major !== trackConfig.expectedMajor) {
    throw new Error(
      `Version "${version}" has major ${major}, but ${track} track requires major ${trackConfig.expectedMajor}.x.`,
    );
  }

  const strapiMeta = rawManifest.strapi;
  if (
    !strapiMeta ||
    strapiMeta.name !== 'webpify' ||
    strapiMeta.kind !== 'plugin' ||
    typeof strapiMeta.displayName !== 'string' ||
    strapiMeta.displayName.trim().length === 0 ||
    typeof strapiMeta.description !== 'string' ||
    strapiMeta.description.trim().length === 0
  ) {
    throw new Error(`Incomplete Strapi Marketplace metadata in ${track} package.json.`);
  }

  const rawDeps = rawManifest.dependencies ?? {};
  for (const [depName, depSpec] of Object.entries(rawDeps)) {
    if (typeof depSpec === 'string' && depSpec.startsWith('workspace:')) {
      throw new Error(
        `Runtime dependency "${depName}": "${depSpec}" uses workspace: protocol and cannot be published.`,
      );
    }
  }

  return {
    name: PUBLISHED_PACKAGE_NAME,
    version,
    description: rawManifest.description,
    license: rawManifest.license,
    author: rawManifest.author,
    repository: rawManifest.repository,
    homepage: rawManifest.homepage,
    bugs: rawManifest.bugs,
    keywords: rawManifest.keywords,
    engines: rawManifest.engines,
    ...(rawManifest.type ? { type: rawManifest.type } : {}),
    ...(rawManifest.main ? { main: rawManifest.main } : {}),
    ...(rawManifest.exports ? { exports: rawManifest.exports } : {}),
    files: rawManifest.files,
    strapi: rawManifest.strapi,
    ...(Object.keys(rawDeps).length > 0 ? { dependencies: rawDeps } : {}),
    peerDependencies: rawManifest.peerDependencies,
    publishConfig: { access: 'public', tag: trackConfig.distTag },
  };
}

/**
 * Verifies compiled bundles in `dist/` inline `@strapi-plugin-webpify/core`
 * without bundling React/Strapi peer dependencies.
 *
 * @param {string} packageDir
 * @param {'v4' | 'v5'} track
 */
export function verifyBuiltBundles(packageDir, track) {
  const trackConfig = RELEASE_TRACKS[track];
  const errors = [];
  const checkedFiles = [];

  for (const relFile of trackConfig.requiredBundles) {
    const absFile = path.join(packageDir, relFile);
    if (!fs.existsSync(absFile)) {
      errors.push(`Missing compiled bundle: ${relFile}`);
      continue;
    }
    checkedFiles.push(relFile);
    const content = fs.readFileSync(absFile, 'utf8');

    if (
      /require\(["']@strapi-plugin-webpify\/core["']\)/.test(content) ||
      /from\s+["']@strapi-plugin-webpify\/core["']/.test(content)
    ) {
      errors.push(`Unresolved @strapi-plugin-webpify/core import in ${relFile}`);
    }

    for (const marker of FORBIDDEN_BUNDLED_MARKERS) {
      if (content.includes(marker)) {
        errors.push(`Detected bundled peer dependency marker "${marker}" in ${relFile}`);
      }
    }

    // Check external peer imports on the CJS admin entry (v5 ESM splits lazy pages into chunks)
    if (relFile === 'dist/admin/index.js') {
      for (const peer of trackConfig.expectedExternalPeers) {
        const escaped = peer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const hasExternalRef = new RegExp(
          `(?:require\\(["']${escaped}["']\\)|from\\s+["']${escaped}["'])`,
        ).test(content);
        if (!hasExternalRef) {
          errors.push(`Expected external peer import "${peer}" not found in ${relFile}`);
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    checkedFiles,
    errors,
  };
}

/**
 * Stages a publish-ready package directory for `strapi-plugin-webpify`
 * on the chosen release track (`v4` -> `1.x` / `strapi-v4`, `v5` -> `2.x` / `latest`).
 *
 * @param {{ repoRoot: string; track: 'v4' | 'v5'; outDir: string }} options
 */
export function stageReleasePackage({ repoRoot, track, outDir }) {
  const trackConfig = RELEASE_TRACKS[track];
  if (!trackConfig) {
    throw new Error(`Unknown release track "${String(track)}".`);
  }

  const sourcePackageDir = path.join(repoRoot, trackConfig.packageDir);
  const rawManifest = JSON.parse(
    fs.readFileSync(path.join(sourcePackageDir, 'package.json'), 'utf8'),
  );
  const manifest = buildPublishManifest(rawManifest, track);

  const bundleCheck = verifyBuiltBundles(sourcePackageDir, track);
  if (!bundleCheck.ok) {
    throw new Error(
      `Bundle verification failed for ${track}:\n${bundleCheck.errors.join('\n')}`,
    );
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const allowEntry of manifest.files ?? []) {
    const srcPath = path.join(sourcePackageDir, allowEntry);
    const destPath = path.join(outDir, allowEntry);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Allowlisted release entry "${allowEntry}" does not exist at ${srcPath}`);
    }
    fs.cpSync(srcPath, destPath, { recursive: true });
  }

  for (const rootDoc of ['README.md', 'LICENSE']) {
    const srcDoc = path.join(repoRoot, rootDoc);
    if (fs.existsSync(srcDoc)) {
      fs.copyFileSync(srcDoc, path.join(outDir, rootDoc));
    }
  }

  fs.writeFileSync(
    path.join(outDir, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );

  return {
    track,
    outDir,
    manifest,
  };
}

/**
 * Runs `npm pack --dry-run --json` inside a directory without triggering Node DEP0190
 * shell-argument deprecation warnings on Windows.
 *
 * @param {string} cwd
 */
export function runNpmPackDryRun(cwd) {
  const output =
    process.platform === 'win32'
      ? execFileSync(process.env['ComSpec'] || 'cmd.exe', ['/d', '/s', '/c', 'npm pack --dry-run --json'], {
          cwd,
          encoding: 'utf8',
        })
      : execFileSync('npm', ['pack', '--dry-run', '--json'], {
          cwd,
          encoding: 'utf8',
        });

  const parsed = JSON.parse(output);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('Unexpected npm pack --dry-run --json output.');
  }
  return parsed[0];
}
