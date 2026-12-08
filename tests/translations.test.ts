import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '..');

function readJson(rel: string): Record<string, string> {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')) as Record<string, string>;
}

function listFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{([a-zA-Z0-9_]+)\}/g) ?? [];
  return [...new Set(matches)].sort();
}

function extractStaticTranslationKeys(adminSrcDir: string): string[] {
  const keys = new Set<string>();
  const files = listFiles(adminSrcDir, ['.ts', '.tsx']);
  const patterns = [
    /\bgetTrad\(\s*['"]([a-zA-Z0-9_.-]+)['"]\s*\)/g,
    /\bgetTranslation\(\s*['"]([a-zA-Z0-9_.-]+)['"]\s*\)/g,
    /\b(?:t|notify)\(\s*['"]([a-zA-Z0-9_.-]+)['"]\s*[,)]/g,
  ];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const pattern of patterns) {
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(src)) !== null) {
        const key = match[1]!;
        if (key.includes('.')) keys.add(key);
      }
    }
  }
  return [...keys].sort();
}

describe('Admin translation completeness (en + tr)', () => {
  for (const pkg of ['packages/strapi-v4', 'packages/strapi-v5'] as const) {
    describe(pkg, () => {
      const en = readJson(`${pkg}/admin/src/translations/en.json`);
      const tr = readJson(`${pkg}/admin/src/translations/tr.json`);

      it('has identical keys in en.json and tr.json with non-empty strings', () => {
        const enKeys = Object.keys(en).sort();
        const trKeys = Object.keys(tr).sort();
        expect(enKeys.length).toBeGreaterThan(0);
        expect(trKeys).toEqual(enKeys);

        for (const key of enKeys) {
          expect(typeof en[key], `en.${key} must be a string`).toBe('string');
          expect(en[key]!.trim().length, `en.${key} must not be empty`).toBeGreaterThan(0);
          expect(typeof tr[key], `tr.${key} must be a string`).toBe('string');
          expect(tr[key]!.trim().length, `tr.${key} must not be empty`).toBeGreaterThan(0);
        }
      });

      it('preserves interpolation placeholders between en.json and tr.json', () => {
        for (const key of Object.keys(en)) {
          expect(
            extractPlaceholders(tr[key]!),
            `placeholder mismatch for key "${key}"`,
          ).toEqual(extractPlaceholders(en[key]!));
        }
      });

      it('defines every static translation key referenced in admin source files', () => {
        const referenced = extractStaticTranslationKeys(path.join(REPO_ROOT, pkg, 'admin/src'));
        expect(referenced.length).toBeGreaterThan(0);
        const missingEn = referenced.filter((k) => !(k in en));
        const missingTr = referenced.filter((k) => !(k in tr));
        expect(missingEn, `missing in ${pkg} en.json`).toEqual([]);
        expect(missingTr, `missing in ${pkg} tr.json`).toEqual([]);
      });
    });
  }
});
