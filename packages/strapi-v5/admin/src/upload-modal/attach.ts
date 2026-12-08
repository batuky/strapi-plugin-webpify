import { messagesFor } from '../translations';
import { getTranslation } from '../pluginId';
import { wrapXhr, type FileChoice } from './xhr';

/**
 * Variant A upload UI for the v5 LEGACY Media Library modal (ADR 0004): a strip at the top of the
 * modal body plus a WEBP/ORIGINAL badge on each card, injected through the DOM. The new Media
 * Library has no pre-upload modal, so nothing is injected there and uploads follow the server
 * default. Graceful degradation everywhere: no host element, no UI; no UI, no request changes.
 */
export interface UploadDefaults {
  convertOnUpload: boolean;
  quality: number;
  excludedFolders: string[];
}

export interface FolderInfo {
  id?: number | string;
  pathId?: number | string;
  name?: string;
  path?: string;
  parent?: FolderInfo | null;
}

export interface UploadModalOptions {
  locale: string;
  loadDefaults: () => Promise<UploadDefaults>;
  loadFolder?: (id: string) => Promise<FolderInfo | null>;
}

export interface UploadModalHandle {
  dispose(): void;
}

const SAVED_FRACTION = { png: 0.5, jpeg: 0.25 };
const formatBytes = (n: number) =>
  n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${Math.round(n)} B`;
const PREFS_KEY = 'webpify:upload-prefs';
const MAX_CAPTURED = 200;
const SUPPORTED = ['image/png', 'image/jpeg'];
const MARK = 'data-webpify';

interface Prefs {
  remember: boolean;
  convert: boolean;
  quality: number;
}

interface Session {
  convert: boolean;
  quality: number;
  remember: boolean;
  choices: Map<File, boolean>;
  touched: boolean;
}

const readPrefs = (): Prefs | undefined => {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    return p && p.remember === true ? p : undefined;
  } catch {
    return undefined;
  }
};
const writePrefs = (s: Session) => {
  try {
    if (s.remember) {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ remember: true, convert: s.convert, quality: s.quality }));
    } else {
      localStorage.removeItem(PREFS_KEY);
    }
  } catch {
    /* storage unavailable */
  }
};

const stem = (name: string) => name.replace(/\.[^./\\]+$/, '');
const isSupported = (f: File) => SUPPORTED.includes(f.type);

function folderIdFromUrl(): string | null {
  try {
    return new URLSearchParams(window.location.search).get('folder');
  } catch {
    return null;
  }
}

function folderMatchesExcluded(
  folderId: string,
  folder: FolderInfo | null | undefined,
  excludedFolders: string[],
): boolean {
  const excluded = excludedFolders.map(String);
  if (excluded.includes(folderId)) return true;
  if (!folder) return false;
  const segments = String(folder.path ?? `/${folderId}`).split('/').filter(Boolean);
  if (segments.some((s) => excluded.includes(s))) return true;
  let cur: FolderInfo | null | undefined = folder;
  while (cur) {
    if (cur.id !== undefined && excluded.includes(String(cur.id))) return true;
    if (cur.pathId !== undefined && excluded.includes(String(cur.pathId))) return true;
    if (cur.name !== undefined && excluded.includes(String(cur.name))) return true;
    cur = cur.parent;
  }
  return false;
}

export function attachUploadModal(options: UploadModalOptions): UploadModalHandle {
  const messages = messagesFor(options.locale);
  const t = (id: string, vars: Record<string, string | number> = {}) =>
    Object.entries(vars).reduce(
      (text, [k, v]) => text.replace(`{${k}}`, String(v)),
      messages[getTranslation(id)] ?? id,
    );

  let defaults: UploadDefaults | undefined;
  let session: Session | undefined;
  let captured: File[] = [];
  const blobFiles = new Map<string, File>();
  const cardFiles = new WeakMap<Element, File>();
  let disposed = false;
  let scheduled = false;

  // --- capturing the picked File objects -------------------------------------------------
  const capture = (list: FileList | File[] | null | undefined) => {
    if (!list) return;
    for (const f of Array.from(list)) if (!captured.includes(f)) captured.push(f);
    if (captured.length > MAX_CAPTURED) captured = captured.slice(-MAX_CAPTURED);
    schedule();
  };
  const onChange = (e: Event) => {
    const el = e.target as HTMLInputElement | null;
    if (el && el.tagName === 'INPUT' && el.type === 'file') capture(el.files);
  };
  const onDrop = (e: Event) => capture((e as DragEvent).dataTransfer?.files);
  document.addEventListener('change', onChange, true);
  document.addEventListener('drop', onDrop, true);

  const originalCreate = URL.createObjectURL;
  const wrappedCreate = function (this: unknown, obj: Blob | MediaSource) {
    const url = originalCreate.call(URL, obj as Blob);
    try {
      if (typeof File !== 'undefined' && obj instanceof File) blobFiles.set(url, obj);
    } catch {
      /* ignore */
    }
    return url;
  };
  if (typeof originalCreate === 'function') URL.createObjectURL = wrappedCreate;

  // --- XHR -----------------------------------------------------------------------------
  const choiceFor = (file: File): FileChoice | undefined => {
    if (!session) return undefined;
    const convert = session.choices.get(file);
    if (convert === undefined) return undefined;
    return convert ? { convert: true, quality: session.quality } : { convert: false };
  };
  const unwrapXhr = wrapXhr(XMLHttpRequest.prototype, { choiceFor });

  // --- matching cards to files ---------------------------------------------------------
  const fileForCard = (card: Element): File | undefined => {
    const known = cardFiles.get(card);
    if (known && captured.includes(known)) return known;
    const src = card.querySelector('img')?.getAttribute('src');
    const byBlob = src ? blobFiles.get(src) : undefined;
    if (byBlob) return byBlob;
    const name = card.querySelector('h2')?.textContent?.trim();
    if (!name) return undefined;
    const candidates = captured.filter((f) => f.name === name || stem(f.name) === name);
    return candidates.length === 1 ? candidates[0] : undefined;
  };

  // --- DOM -----------------------------------------------------------------------------
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, kind: string, parent?: Element) => {
    const node = document.createElement(tag);
    node.setAttribute(MARK, kind);
    parent?.appendChild(node);
    return node;
  };
  const setText = (node: Element, text: string) => {
    if (node.textContent !== text) node.textContent = text;
  };
  const setAttr = (node: Element, name: string, value: string) => {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  };

  const supportedFiles = () => (session ? Array.from(session.choices.keys()) : []);

  const setAll = (value: boolean) => {
    if (!session) return;
    session.touched = true;
    for (const f of session.choices.keys()) session.choices.set(f, value);
    session.convert = value;
    writePrefs(session);
    scan();
  };

  const buildStrip = (): HTMLElement => {
    const strip = el('div', 'strip');
    strip.style.cssText =
      'display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px;padding:8px 12px;border:1px solid #d9d8ff;border-radius:4px;background:#f0f0ff;font-size:14px;position:relative';
    const label = el('span', 'label', strip);
    label.style.cssText = 'font-size:11px;font-weight:700;letter-spacing:.04em';
    label.textContent = 'WEBPIFY';

    const toggle = el('button', 'toggle', strip);
    toggle.type = 'button';
    toggle.setAttribute('role', 'switch');
    toggle.style.cssText = 'border:0;background:none;cursor:pointer;font-weight:600;font-size:14px';
    toggle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!session) return;
      const files = supportedFiles();
      const on = files.filter((f) => session!.choices.get(f)).length;
      setAll(on !== files.length || files.length === 0);
    });

    el('span', 'count', strip);

    const gear = el('button', 'gear', strip);
    gear.type = 'button';
    gear.style.cssText = 'border:0;background:none;cursor:pointer;font-size:16px';
    gear.textContent = '⚙';
    gear.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pop = strip.querySelector<HTMLElement>(`[${MARK}="popover"]`)!;
      pop.hidden = !pop.hidden;
    });

    const pop = el('div', 'popover', strip);
    pop.hidden = true;
    pop.style.cssText =
      'position:absolute;right:8px;top:100%;z-index:10;padding:12px;background:#fff;border:1px solid #dcdce4;border-radius:4px;display:flex;flex-direction:column;gap:8px';
    const qLabel = el('label', 'quality-label', pop);
    const quality = el('input', 'quality', pop);
    quality.type = 'range';
    quality.min = '1';
    quality.max = '100';
    quality.addEventListener('input', () => {
      if (!session) return;
      const q = Math.min(100, Math.max(1, Math.round(Number(quality.value)) || session.quality));
      session.quality = q;
      writePrefs(session);
      scan();
    });
    qLabel.appendChild(quality);
    const rLabel = el('label', 'remember-label', pop);
    const remember = el('input', 'remember', rLabel);
    remember.type = 'checkbox';
    el('span', 'remember-text', rLabel);
    remember.addEventListener('change', () => {
      if (!session) return;
      session.remember = remember.checked;
      writePrefs(session);
    });
    // `click()` on a checkbox fires change in browsers and jsdom alike; nothing else needed.
    return strip;
  };

  const renderStrip = (strip: HTMLElement) => {
    if (!session) return;
    const files = supportedFiles();
    const on = files.filter((f) => session!.choices.get(f)).length;
    const toggle = strip.querySelector<HTMLElement>(`[${MARK}="toggle"]`)!;
    setText(toggle, t('upload.strip.toggle'));
    setAttr(toggle, 'aria-checked', on === 0 ? 'false' : on === files.length ? 'true' : 'mixed');
    const saved = files
      .filter((f) => session!.choices.get(f))
      .reduce((sum, f) => sum + f.size * (f.type === 'image/png' ? SAVED_FRACTION.png : SAVED_FRACTION.jpeg), 0);
    const count = t('upload.strip.count', { on, total: files.length });
    setText(
      strip.querySelector(`[${MARK}="count"]`)!,
      saved > 0 ? `${count} · ${t('upload.strip.saving', { size: formatBytes(saved) })}` : count,
    );
    strip.querySelector(`[${MARK}="gear"]`)!.setAttribute('aria-label', t('upload.strip.settings'));
    const q = strip.querySelector<HTMLInputElement>(`[${MARK}="quality"]`)!;
    if (q.value !== String(session.quality)) q.value = String(session.quality);
    const qLabel = strip.querySelector(`[${MARK}="quality-label"]`)!;
    const qText = t('upload.strip.quality', { q: session.quality });
    if (qLabel.firstChild?.nodeType !== 3) qLabel.insertBefore(document.createTextNode(qText), qLabel.firstChild);
    else if (qLabel.firstChild.textContent !== qText) qLabel.firstChild.textContent = qText;
    const r = strip.querySelector<HTMLInputElement>(`[${MARK}="remember"]`)!;
    if (r.checked !== session.remember) r.checked = session.remember;
    setText(strip.querySelector(`[${MARK}="remember-text"]`)!, t('upload.strip.remember'));
  };

  const renderBadge = (card: Element, file: File) => {
    let badge = card.querySelector<HTMLButtonElement>(`[${MARK}="badge"]`);
    if (!badge) {
      badge = el('button', 'badge', card);
      badge.type = 'button';
      badge.style.cssText =
        'position:absolute;top:4px;right:4px;z-index:2;border:0;border-radius:4px;padding:2px 8px;font-size:11px;font-weight:700;cursor:pointer';
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const f = cardFiles.get(card);
        if (!session || !f) return;
        session.touched = true;
        session.choices.set(f, !session.choices.get(f));
        scan();
      });
      if (!card.getAttribute('style')?.includes('position')) (card as HTMLElement).style.position = 'relative';
    }
    const convert = session!.choices.get(file) === true;
    setText(badge, t(convert ? 'upload.badge.webp' : 'upload.badge.original'));
    badge.style.background = convert ? '#4945ff' : '#eaeaef';
    badge.style.color = convert ? '#fff' : '#32324d';
    setAttr(badge, 'aria-pressed', String(convert));
  };

  const removeInjected = () => document.querySelectorAll(`[${MARK}]`).forEach((n) => n.remove());

  const scan = () => {
    scheduled = false;
    if (disposed) return;
    try {
      const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      if (!dialog) {
        if (session) {
          session = undefined;
          captured = [];
          blobFiles.clear();
        }
        removeInjected();
        return;
      }
      const article = dialog.querySelector('article');
      const cards = article ? Array.from(article.querySelectorAll('[role="button"]')) : [];
      if (!article || !cards.length || !defaults) {
        dialog.querySelectorAll(`[${MARK}="strip"]`).forEach((n) => n.remove());
        return;
      }
      if (!session) {
        const prefs = readPrefs();
        const folderId = folderIdFromUrl();
        const excludedNow = !!folderId && defaults.excludedFolders.map(String).includes(folderId);
        const s: Session = {
          convert: excludedNow ? false : prefs ? prefs.convert : defaults.convertOnUpload,
          quality: prefs ? prefs.quality : defaults.quality,
          remember: !!prefs,
          choices: new Map(),
          touched: false,
        };
        session = s;
        if (folderId && !excludedNow && defaults.excludedFolders.length && options.loadFolder) {
          options
            .loadFolder(folderId)
            .then((folder) => {
              if (disposed || session !== s || s.touched) return;
              if (folderMatchesExcluded(folderId, folder, defaults!.excludedFolders)) {
                s.convert = false;
                for (const f of s.choices.keys()) s.choices.set(f, false);
                schedule();
              }
            })
            .catch(() => {
              /* ignore folder lookup errors */
            });
        }
      }
      for (const card of cards) {
        const file = fileForCard(card);
        if (!file || !isSupported(file)) continue;
        cardFiles.set(card, file);
        if (!session.choices.has(file)) session.choices.set(file, session.convert);
        renderBadge(card, file);
      }
      let strip = dialog.querySelector<HTMLElement>(`[${MARK}="strip"]`);
      if (!strip) {
        strip = buildStrip();
        article.parentElement?.insertBefore(strip, article);
      }
      renderStrip(strip);
    } catch {
      /* the plugin must never break the modal */
    }
  };

  function schedule() {
    if (scheduled || disposed) return;
    scheduled = true;
    queueMicrotask(scan);
  }

  const observer = new MutationObserver((records) => {
    const foreign = records.some((r) => {
      const target = r.target instanceof Element ? r.target : r.target.parentElement;
      return !target?.closest(`[${MARK}]`);
    });
    if (foreign) schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  options
    .loadDefaults()
    .then((d) => {
      defaults = d;
      schedule();
    })
    .catch(() => {
      /* no settings (e.g. missing permission): no strip, no badges, requests stay untouched */
    });

  return {
    dispose() {
      disposed = true;
      observer.disconnect();
      document.removeEventListener('change', onChange, true);
      document.removeEventListener('drop', onDrop, true);
      if (URL.createObjectURL === wrappedCreate) URL.createObjectURL = originalCreate;
      unwrapXhr();
      removeInjected();
      session = undefined;
    },
  };
}
