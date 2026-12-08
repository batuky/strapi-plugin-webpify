export type UrlMap = Record<string, string>;

export interface UrlSource {
  url: string;
  formats?: Record<string, { url: string }> | null;
}

export interface RewriteResult<T = unknown> {
  value: T;
  changed: boolean;
}

/** Maps source main + format URLs to target URLs; a format missing on the target falls back to its main URL. */
export function buildUrlMap(from: UrlSource, to: UrlSource): UrlMap {
  const map: UrlMap = { [from.url]: to.url };
  for (const [key, format] of Object.entries(from.formats ?? {})) {
    map[format.url] = to.formats?.[key]?.url ?? to.url;
  }
  return map;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function buildPattern(map: UrlMap): RegExp | null {
  const keys = Object.keys(map)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (keys.length === 0) return null;
  // Exact URL match: not embedded in a longer URL on either side.
  return new RegExp(
    `(?<![\\w%~./-])(?:${keys.map(escapeRegExp).join('|')})(?![\\w%~-]|\\.\\w)`,
    'g'
  );
}

/** Rewrites exact URL occurrences in strings, nested at any depth in arrays/objects. Pure. */
export function rewriteUrls<T>(value: T, map: UrlMap): RewriteResult<T> {
  const pattern = buildPattern(map);
  if (!pattern) return { value, changed: false };
  let changed = false;

  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const out = v.replace(pattern, (m) => map[m] ?? m);
      if (out !== v) changed = true;
      return out;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x);
      return out;
    }
    return v;
  };

  const result = walk(value) as T;
  return changed ? { value: result, changed } : { value, changed };
}
