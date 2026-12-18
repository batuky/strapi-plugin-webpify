import { messagesFor } from '../translations';
import { getTranslation } from '../pluginId';
import {
  openComparisonDialog,
  type ComparisonDialogHandle,
  type ComparisonOptions,
  type ComparisonPreviewResult,
} from '../components/comparison-dialog';
import { wrapXhr, type FileChoice, type MetadataMode } from './xhr';

/**
 * Variant A upload UI for the v5 LEGACY Media Library modal (ADR 0004): a strip at the top of the
 * modal body plus a WEBP/ORIGINAL badge on each card, injected through the DOM. The new Media
 * Library has no pre-upload modal, so nothing is injected there and uploads follow the server
 * default. Graceful degradation everywhere: no host element, no UI; no UI, no request changes.
 */
export interface UploadDefaults {
  convertOnUpload: boolean;
  quality: number;
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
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
  renderPreview?: (file: File, options: ComparisonOptions) => Promise<ComparisonPreviewResult>;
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
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
}

interface Session {
  convert: boolean;
  quality: number;
  lossless: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
  remember: boolean;
  choices: Map<File, boolean>;
  touched: boolean;
}

const parsePositiveIntOrNull = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 ? n : null;
};
const validDim = (v: unknown): number | null | undefined => {
  if (v === null) return null;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1) return v;
  return undefined;
};
const validMetadata = (v: unknown): MetadataMode | undefined =>
  v === 'strip' || v === 'keep-icc' ? v : undefined;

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
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          remember: true,
          convert: s.convert,
          quality: s.quality,
          lossless: s.lossless,
          metadata: s.metadata,
          maxWidth: s.maxWidth,
          maxHeight: s.maxHeight,
        }),
      );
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
  let comparisonHandle: ComparisonDialogHandle | undefined;
  let closeActivePopover: (() => void) | undefined;
  let activePopover: HTMLElement | undefined;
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
    return {
      convert,
      quality: session.quality,
      lossless: session.lossless,
      metadata: session.metadata,
      maxWidth: session.maxWidth,
      maxHeight: session.maxHeight,
    };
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

  const buildStrip = (dialog: HTMLElement): HTMLElement => {
    const strip = el('div', 'strip');
    strip.style.cssText =
      'display:flex;align-items:center;gap:12px;flex-wrap:wrap;width:100%;box-sizing:border-box;grid-column:1 / -1;' +
      'margin-bottom:16px;padding:8px 12px;border:1px solid #d9d8ff;border-radius:4px;background:#f0f0ff;font-size:14px;position:relative';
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
    gear.setAttribute('aria-expanded', 'false');
    gear.style.cssText = 'border:0;background:none;cursor:pointer;font-size:16px';
    gear.textContent = '⚙';

    activePopover?.remove();
    const pop = el('div', 'popover', dialog);
    pop.hidden = true;
    pop.style.cssText =
      'position:fixed;right:8px;top:0;z-index:10000;pointer-events:auto;box-sizing:border-box;width:280px;max-height:calc(100vh - 24px);overflow-y:auto;' +
      'padding:12px;background:#fff;border:1px solid #dcdce4;border-radius:4px;box-shadow:0 2px 8px rgba(33,33,52,.15);display:none;flex-direction:column;gap:10px';
    pop.addEventListener('keydown', (e) => e.stopPropagation());
    activePopover = pop;

    let listenersAttached = false;
    const margin = 8;
    const gap = 4;
    const positionPopover = () => {
      const gearRect = gear.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      if (gearRect.width <= 0 || gearRect.height <= 0) return;

      const hasDialogBox = dialogRect.width > 0 && dialogRect.height > 0;
      const containerW = hasDialogBox ? dialogRect.width : window.innerWidth;
      const containerH = hasDialogBox ? dialogRect.height : window.innerHeight;
      if (containerW <= 0 || containerH <= 0) return;

      const originX = hasDialogBox ? dialogRect.left : 0;
      const originY = hasDialogBox ? dialogRect.top : 0;

      const popW = pop.offsetWidth || 280;
      const popH = Math.max(pop.scrollHeight, pop.offsetHeight) || 348;

      const gearTop = gearRect.top - originY;
      const gearBottom = gearRect.bottom - originY;
      const gearRight = gearRect.right - originX;

      const spaceBelow = Math.max(0, containerH - gearBottom - margin - gap);
      const spaceAbove = Math.max(0, gearTop - margin - gap);

      let top: number;
      let maxH: number;
      if (spaceBelow >= popH) {
        top = gearBottom + gap;
        maxH = spaceBelow;
      } else if (spaceAbove >= popH) {
        top = gearTop - gap - popH;
        maxH = spaceAbove;
      } else if (spaceBelow >= spaceAbove) {
        top = gearBottom + gap;
        maxH = spaceBelow;
      } else {
        top = margin;
        maxH = spaceAbove;
      }
      const left = Math.max(margin, Math.min(gearRight - popW, containerW - popW - margin));

      pop.style.position = 'fixed';
      pop.style.left = `${Math.round(left)}px`;
      pop.style.right = 'auto';
      pop.style.top = `${Math.round(top)}px`;
      pop.style.maxHeight = `${Math.round(maxH)}px`;
      pop.style.overflowY = 'auto';
      pop.style.marginTop = '0';
    };
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (target && (pop.contains(target) || gear.contains(target))) return;
      closePopover();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePopover();
      }
    };
    const detachListeners = () => {
      if (!listenersAttached) return;
      listenersAttached = false;
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', positionPopover);
      window.removeEventListener('scroll', positionPopover, true);
    };
    const closePopover = () => {
      if (!pop.hidden) {
        pop.hidden = true;
        pop.style.display = 'none';
        gear.setAttribute('aria-expanded', 'false');
      }
      detachListeners();
    };
    const openPopover = () => {
      pop.hidden = false;
      pop.style.display = 'flex';
      gear.setAttribute('aria-expanded', 'true');
      positionPopover();
      if (!listenersAttached) {
        listenersAttached = true;
        document.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('resize', positionPopover);
        window.addEventListener('scroll', positionPopover, true);
      }
    };
    closeActivePopover = closePopover;

    gear.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (pop.hidden) openPopover();
      else closePopover();
    });
    const qLabel = el('label', 'quality-label', pop);
    qLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:13px';
    const quality = el('input', 'quality', qLabel);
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

    const lGroup = el('div', 'lossless-group', pop);
    const lLabel = el('label', 'lossless-label', lGroup);
    lLabel.style.cssText = 'display:flex;align-items:center;gap:6px;font-weight:600;font-size:13px';
    const lossless = el('input', 'lossless', lLabel);
    lossless.type = 'checkbox';
    el('span', 'lossless-text', lLabel);
    const lHint = el('div', 'lossless-hint', lGroup);
    lHint.style.cssText = 'color:#666687;font-size:11px;margin-top:2px';
    lossless.addEventListener('change', () => {
      if (!session) return;
      session.lossless = lossless.checked;
      writePrefs(session);
      scan();
    });

    const mGroup = el('div', 'metadata-group', pop);
    const mLabel = el('label', 'metadata-label', mGroup);
    mLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:13px';
    el('span', 'metadata-text', mLabel);
    const metadata = el('select', 'metadata', mLabel);
    metadata.style.cssText = 'padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px;background:#fff';
    const optStrip = el('option', 'metadata-strip', metadata);
    optStrip.value = 'strip';
    const optIcc = el('option', 'metadata-keep-icc', metadata);
    optIcc.value = 'keep-icc';
    const mHint = el('div', 'metadata-hint', mGroup);
    mHint.style.cssText = 'color:#666687;font-size:11px;margin-top:2px';
    metadata.addEventListener('change', () => {
      if (!session) return;
      session.metadata = metadata.value === 'keep-icc' ? 'keep-icc' : 'strip';
      writePrefs(session);
      scan();
    });

    const dGroup = el('div', 'dimensions-group', pop);
    const dTitle = el('div', 'dimensions-label', dGroup);
    dTitle.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:4px';
    const dRow = el('div', 'dimensions-row', dGroup);
    dRow.style.cssText = 'display:flex;align-items:center;gap:6px';
    const maxWidth = el('input', 'max-width', dRow);
    maxWidth.type = 'number';
    maxWidth.min = '1';
    maxWidth.step = '1';
    maxWidth.style.cssText = 'width:100%;padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px';
    const times = el('span', 'dimensions-sep', dRow);
    times.textContent = '×';
    times.style.cssText = 'color:#666687;font-size:13px';
    const maxHeight = el('input', 'max-height', dRow);
    maxHeight.type = 'number';
    maxHeight.min = '1';
    maxHeight.step = '1';
    maxHeight.style.cssText = 'width:100%;padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px';
    const dHint = el('div', 'dimensions-hint', dGroup);
    dHint.style.cssText = 'color:#666687;font-size:11px;margin-top:2px';
    maxWidth.addEventListener('input', () => {
      if (!session) return;
      session.maxWidth = parsePositiveIntOrNull(maxWidth.value);
      writePrefs(session);
    });
    maxHeight.addEventListener('input', () => {
      if (!session) return;
      session.maxHeight = parsePositiveIntOrNull(maxHeight.value);
      writePrefs(session);
    });

    const rLabel = el('label', 'remember-label', pop);
    rLabel.style.cssText = 'display:flex;align-items:center;gap:6px;font-weight:600;font-size:13px;border-top:1px solid #eaeaef;padding-top:8px';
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
    const popRoot = activePopover ?? strip;
    const q = popRoot.querySelector<HTMLInputElement>(`[${MARK}="quality"]`)!;
    if (q.value !== String(session.quality)) q.value = String(session.quality);
    const qLabel = popRoot.querySelector(`[${MARK}="quality-label"]`)!;
    const qText = t('upload.strip.quality', { q: session.quality });
    if (qLabel.firstChild?.nodeType !== 3) qLabel.insertBefore(document.createTextNode(qText), qLabel.firstChild);
    else if (qLabel.firstChild.textContent !== qText) qLabel.firstChild.textContent = qText;

    const l = popRoot.querySelector<HTMLInputElement>(`[${MARK}="lossless"]`)!;
    if (l.checked !== session.lossless) l.checked = session.lossless;
    setText(popRoot.querySelector(`[${MARK}="lossless-text"]`)!, t('upload.strip.lossless'));
    setText(popRoot.querySelector(`[${MARK}="lossless-hint"]`)!, t('upload.strip.lossless.hint'));

    setText(popRoot.querySelector(`[${MARK}="metadata-text"]`)!, t('upload.strip.metadata'));
    setText(popRoot.querySelector(`[${MARK}="metadata-strip"]`)!, t('upload.strip.metadata.strip'));
    setText(popRoot.querySelector(`[${MARK}="metadata-keep-icc"]`)!, t('upload.strip.metadata.keepIcc'));
    setText(popRoot.querySelector(`[${MARK}="metadata-hint"]`)!, t('upload.strip.metadata.hint'));
    const m = popRoot.querySelector<HTMLSelectElement>(`[${MARK}="metadata"]`)!;
    if (m.value !== session.metadata) m.value = session.metadata;

    setText(popRoot.querySelector(`[${MARK}="dimensions-label"]`)!, t('upload.strip.maxDimensions'));
    setText(popRoot.querySelector(`[${MARK}="dimensions-hint"]`)!, t('upload.strip.maxDimensions.hint'));
    const mw = popRoot.querySelector<HTMLInputElement>(`[${MARK}="max-width"]`)!;
    setAttr(mw, 'placeholder', t('upload.strip.widthPlaceholder'));
    setAttr(mw, 'aria-label', t('upload.strip.maxWidth'));
    const mwStr = session.maxWidth === null ? '' : String(session.maxWidth);
    if (document.activeElement !== mw && mw.value !== mwStr) mw.value = mwStr;
    const mh = popRoot.querySelector<HTMLInputElement>(`[${MARK}="max-height"]`)!;
    setAttr(mh, 'placeholder', t('upload.strip.heightPlaceholder'));
    setAttr(mh, 'aria-label', t('upload.strip.maxHeight'));
    const mhStr = session.maxHeight === null ? '' : String(session.maxHeight);
    if (document.activeElement !== mh && mh.value !== mhStr) mh.value = mhStr;

    const r = popRoot.querySelector<HTMLInputElement>(`[${MARK}="remember"]`)!;
    if (r.checked !== session.remember) r.checked = session.remember;
    setText(popRoot.querySelector(`[${MARK}="remember-text"]`)!, t('upload.strip.remember'));
  };

  const openComparison = (card: Element, file: File) => {
    closeActivePopover?.();
    if (!session || !options.renderPreview) return;
    comparisonHandle?.close();
    const existingSrc = card.querySelector('img')?.getAttribute('src');
    let createdUrl: string | undefined;
    const originalUrl = existingSrc || (createdUrl = originalCreate.call(URL, file));
    const renderPreview = options.renderPreview;
    comparisonHandle = openComparisonDialog({
      doc: document,
      fileName: file.name,
      originalUrl,
      options: {
        quality: session.quality,
        lossless: session.lossless,
        metadata: session.metadata,
        maxWidth: session.maxWidth,
        maxHeight: session.maxHeight,
      },
      renderPreview: (opts) => renderPreview(file, opts),
      onOptionsChange: (next) => {
        if (!session) return;
        session.quality = next.quality;
        session.lossless = next.lossless;
        session.metadata = next.metadata;
        session.maxWidth = next.maxWidth;
        session.maxHeight = next.maxHeight;
        writePrefs(session);
        scan();
      },
      onClose: () => {
        if (createdUrl && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(createdUrl);
        comparisonHandle = undefined;
      },
      t,
      rootAttr: [MARK, 'comparison'],
    });
  };

  const renderBadge = (card: Element, file: File) => {
    let actions = card.querySelector<HTMLElement>(`[${MARK}="card-actions"]`);
    if (!actions) {
      actions = el('div', 'card-actions', card);
      actions.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 12px 10px;' +
        'border-top:1px solid rgba(128,128,160,.18)';
      const swallow = (e: Event) => e.stopPropagation();
      actions.addEventListener('click', swallow);
      actions.addEventListener('keydown', swallow);
    }
    let badge = actions.querySelector<HTMLButtonElement>(`[${MARK}="badge"]`);
    if (!badge) {
      badge = el('button', 'badge', actions);
      badge.type = 'button';
      badge.style.cssText =
        'border:0;border-radius:4px;padding:2px 8px;font-size:11px;font-weight:700;cursor:pointer;letter-spacing:.02em';
      badge.addEventListener('keydown', (e) => e.stopPropagation());
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const f = cardFiles.get(card);
        if (!session || !f) return;
        session.touched = true;
        session.choices.set(f, !session.choices.get(f));
        scan();
      });
    }
    const convert = session!.choices.get(file) === true;
    setText(badge, t(convert ? 'upload.badge.webp' : 'upload.badge.original'));
    badge.style.background = convert ? '#4945ff' : '#eaeaef';
    badge.style.color = convert ? '#fff' : '#32324d';
    setAttr(badge, 'aria-pressed', String(convert));

    let compare = actions.querySelector<HTMLButtonElement>(`[${MARK}="compare"]`);
    if (!compare) {
      compare = el('button', 'compare', actions);
      compare.type = 'button';
      compare.style.cssText =
        'border:1px solid #dcdce4;border-radius:4px;padding:2px 6px;font-size:11px;font-weight:600;background:#fff;color:#32324d;cursor:pointer';
      compare.addEventListener('keydown', (e) => e.stopPropagation());
      compare.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeActivePopover?.();
        const f = cardFiles.get(card);
        if (!session || !f || session.choices.get(f) !== true) return;
        openComparison(card, f);
      });
    }
    setText(compare, t('comparison.open'));
    compare.disabled = !convert;
    compare.style.opacity = convert ? '1' : '0.5';
    compare.style.cursor = convert ? 'pointer' : 'not-allowed';
  };

  const removeInjected = () => {
    closeActivePopover?.();
    closeActivePopover = undefined;
    activePopover?.remove();
    activePopover = undefined;
    comparisonHandle?.close();
    document.querySelectorAll(`[${MARK}]`).forEach((n) => n.remove());
  };

  const scan = () => {
    scheduled = false;
    if (disposed) return;
    try {
      const dialogs = Array.from(
        document.querySelectorAll<HTMLElement>(`[role="dialog"]:not([${MARK}="comparison"]):not([data-state="closed"])`),
      );
      if (!dialogs.length) {
        if (session) {
          session = undefined;
          captured = [];
          blobFiles.clear();
        }
        removeInjected();
        return;
      }
      const cardsOf = (dlg: Element) => {
        const direct = Array.from(dlg.querySelectorAll<HTMLElement>('article[role="button"]'));
        return {
          direct,
          cards: direct.length ? direct : Array.from(dlg.querySelectorAll<HTMLElement>('article [role="button"]')),
        };
      };
      const match = dialogs.map((d) => ({ dialog: d, ...cardsOf(d) })).find((m) => m.cards.length > 0);
      if (!match || !defaults) {
        closeActivePopover?.();
        closeActivePopover = undefined;
        activePopover?.remove();
        activePopover = undefined;
        dialogs.forEach((d) => d.querySelectorAll(`[${MARK}="strip"]`).forEach((n) => n.remove()));
        return;
      }
      const { dialog, direct: directCards, cards } = match;
      const article = dialog.querySelector('article');
      if (!article) return;
      if (!session) {
        const prefs = readPrefs();
        const folderId = folderIdFromUrl();
        const excludedNow = !!folderId && defaults.excludedFolders.map(String).includes(folderId);
        const s: Session = {
          convert: excludedNow ? false : prefs ? prefs.convert : defaults.convertOnUpload,
          quality: prefs ? prefs.quality : defaults.quality,
          lossless: typeof prefs?.lossless === 'boolean' ? prefs.lossless : !!defaults.lossless,
          metadata: validMetadata(prefs?.metadata) ?? validMetadata(defaults.metadata) ?? 'strip',
          maxWidth: validDim(prefs?.maxWidth) !== undefined ? validDim(prefs?.maxWidth)! : (validDim(defaults.maxWidth) ?? null),
          maxHeight:
            validDim(prefs?.maxHeight) !== undefined ? validDim(prefs?.maxHeight)! : (validDim(defaults.maxHeight) ?? null),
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
        strip = buildStrip(dialog);
        if (directCards.length) {
          let anchor: HTMLElement | null = directCards[0]!.parentElement;
          while (
            anchor &&
            anchor.parentElement &&
            anchor.parentElement !== dialog &&
            anchor.parentElement.tagName !== 'FORM' &&
            !directCards.every((c) => anchor!.contains(c))
          ) {
            anchor = anchor.parentElement;
          }
          const isGridLike = (node: HTMLElement) => {
            const disp = getComputedStyle(node).display;
            if (disp.includes('grid')) return true;
            const kids = Array.from(node.children).filter((c) => c.getAttribute(MARK) !== 'strip');
            return (
              kids.length <= 1 ||
              kids.every((c) => c.matches('article[role="button"]') || !!c.querySelector('article[role="button"]'))
            );
          };
          while (
            anchor &&
            anchor.parentElement &&
            anchor.parentElement !== dialog &&
            anchor.parentElement.tagName !== 'FORM' &&
            isGridLike(anchor)
          ) {
            const parent = anchor.parentElement;
            if (parent === dialog || parent.tagName === 'FORM') break;
            if (!isGridLike(parent)) {
              parent.insertBefore(strip, anchor);
              break;
            }
            anchor = parent;
          }
          if (!strip.isConnected && anchor) anchor.parentElement?.insertBefore(strip, anchor);
        } else {
          article.parentElement?.insertBefore(strip, article);
        }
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
