import { describe, expect, it } from 'vitest';
import { buildUrlMap, rewriteUrls } from '../src/rewrite';

const map = {
  '/uploads/hero.png': '/uploads/hero.webp',
  '/uploads/small_hero.png': '/uploads/small_hero.webp',
};

describe('rewriteUrls', () => {
  it('rewrites plain text URLs', () => {
    expect(rewriteUrls('see /uploads/hero.png now', map)).toEqual({
      value: 'see /uploads/hero.webp now',
      changed: true,
    });
  });

  it('rewrites HTML src and srcset', () => {
    const html =
      '<img src="/uploads/hero.png" srcset="/uploads/small_hero.png 500w, /uploads/hero.png 1000w">';
    expect(rewriteUrls(html, map).value).toBe(
      '<img src="/uploads/hero.webp" srcset="/uploads/small_hero.webp 500w, /uploads/hero.webp 1000w">'
    );
  });

  it('rewrites Markdown image syntax', () => {
    expect(rewriteUrls('![alt](/uploads/hero.png "t")', map).value).toBe(
      '![alt](/uploads/hero.webp "t")'
    );
  });

  it('rewrites strings deep in JSON without changing structure', () => {
    const blocks = [
      { type: 'image', image: { url: '/uploads/hero.png', width: 10, ok: true, n: null } },
      { type: 'paragraph', children: [{ type: 'text', text: 'x /uploads/small_hero.png' }] },
    ];
    const res = rewriteUrls(blocks, map);
    expect(res.changed).toBe(true);
    expect(res.value).toEqual([
      { type: 'image', image: { url: '/uploads/hero.webp', width: 10, ok: true, n: null } },
      { type: 'paragraph', children: [{ type: 'text', text: 'x /uploads/small_hero.webp' }] },
    ]);
    expect(blocks[0]?.image?.url).toBe('/uploads/hero.png');
  });

  it('does not touch URLs that merely have a mapped URL as prefix', () => {
    const text = '/uploads/hero.png2 and /uploads/hero.png.bak and /uploads/hero.png-x';
    expect(rewriteUrls(text, map)).toEqual({ value: text, changed: false });
  });

  it('does not touch longer URLs that end with a mapped URL', () => {
    const text = 'https://cdn.example.com/uploads/hero.png';
    expect(rewriteUrls(text, map).changed).toBe(false);
  });

  it('handles a trailing sentence period and query string', () => {
    expect(rewriteUrls('Go to /uploads/hero.png.', map).value).toBe('Go to /uploads/hero.webp.');
    expect(rewriteUrls('/uploads/hero.png?v=1', map).value).toBe('/uploads/hero.webp?v=1');
  });

  it('reports unchanged and returns the same value', () => {
    const v = { a: 'nothing' };
    expect(rewriteUrls(v, map)).toEqual({ value: v, changed: false });
    expect(rewriteUrls(5, map)).toEqual({ value: 5, changed: false });
  });
});

describe('buildUrlMap', () => {
  it('maps main and same-format URLs, falling back to the main URL', () => {
    const m = buildUrlMap(
      {
        url: '/u/a.png',
        formats: { small: { url: '/u/small_a.png' }, thumbnail: { url: '/u/thumbnail_a.png' } },
      },
      { url: '/u/a.webp', formats: { small: { url: '/u/small_a.webp' } } }
    );
    expect(m).toEqual({
      '/u/a.png': '/u/a.webp',
      '/u/small_a.png': '/u/small_a.webp',
      '/u/thumbnail_a.png': '/u/a.webp',
    });
  });
});
