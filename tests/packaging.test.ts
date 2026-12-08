import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PUBLISHED_PACKAGE_NAME,
  RELEASE_TRACKS,
  buildPublishManifest,
} from '../scripts/release-packaging.mjs';

const REPO_ROOT = path.resolve(__dirname, '..');

function readJson(rel: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));
}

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
});
