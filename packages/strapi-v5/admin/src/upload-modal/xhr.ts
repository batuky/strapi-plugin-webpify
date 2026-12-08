/**
 * Wraps `XMLHttpRequest` so upload requests carry the per-file choice (ADR 0004). The v5 legacy
 * modal uploads each file with a raw XHR `POST {backendURL}/upload`; the new Media Library uses
 * `/upload/files` and is deliberately left alone. Everything here is best-effort: any failure
 * lets the original request through untouched.
 */
export interface FileChoice {
  convert: boolean;
  quality?: number;
}

export interface XhrWrapOptions {
  choiceFor(file: File): FileChoice | undefined;
}

const URL_KEY = '__webpifyUrl';

/** True for the legacy modal's `/upload` endpoint (not `/upload/files`, not other plugins). */
export function isUploadUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  const path = url.split(/[?#]/)[0]!.replace(/\/+$/, '');
  return /(^|\/)upload$/.test(path);
}

/** Adds `webpify` to each matched file's `fileInfo`; all-or-nothing, so a parse error changes nothing. */
export function annotateFormData(fd: FormData, choiceFor: XhrWrapOptions['choiceFor']): void {
  const files = fd.getAll('files');
  const infos = fd.getAll('fileInfo');
  if (!files.length || infos.length !== files.length) return;
  let changed = false;
  const next = infos.map((raw, i) => {
    const file = files[i];
    const choice = typeof File !== 'undefined' && file instanceof File ? choiceFor(file) : undefined;
    if (!choice || typeof raw !== 'string') return raw;
    const info = JSON.parse(raw);
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('unexpected fileInfo');
    changed = true;
    return JSON.stringify({
      ...info,
      webpify: choice.convert ? { convert: true, quality: choice.quality } : { convert: false },
    });
  });
  if (!changed) return;
  fd.delete('fileInfo');
  next.forEach((v) => fd.append('fileInfo', v));
}

export function wrapXhr(proto: XMLHttpRequest, opts: XhrWrapOptions): () => void {
  const p = proto as any;
  const originalOpen = p.open;
  const originalSend = p.send;

  p.open = function (this: any, ...args: unknown[]) {
    try {
      this[URL_KEY] = String(args[1]);
    } catch {
      /* never interfere */
    }
    return originalOpen.apply(this, args);
  };
  const wrappedOpen = p.open;

  p.send = function (this: any, body?: unknown) {
    try {
      if (typeof FormData !== 'undefined' && body instanceof FormData && isUploadUrl(this[URL_KEY])) {
        annotateFormData(body, opts.choiceFor);
      }
    } catch {
      /* the upload goes through unchanged */
    }
    return originalSend.call(this, body);
  };
  const wrappedSend = p.send;

  return () => {
    if (p.open === wrappedOpen) p.open = originalOpen;
    if (p.send === wrappedSend) p.send = originalSend;
  };
}
