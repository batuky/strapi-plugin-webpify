export const PUBLISHED_PACKAGE_NAME = 'strapi-plugin-webpify';

export const RELEASE_TRACKS = {
  v4: { track: 'v4', packageDir: 'packages/strapi-v4', expectedMajor: 1, distTag: 'strapi-v4' },
  v5: { track: 'v5', packageDir: 'packages/strapi-v5', expectedMajor: 2, distTag: 'latest' },
};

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
