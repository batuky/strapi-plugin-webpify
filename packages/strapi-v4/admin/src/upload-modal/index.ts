/**
 * Upload-modal extension (ADR 0004, "Varyant A"): a strip and per-card badges are
 * added to Strapi's upload modal through the DOM, and `XMLHttpRequest.send` is
 * wrapped so each `/upload` request carries `fileInfo.webpify` for its file.
 *
 * Everything here degrades silently: any failure leaves the request and the
 * modal as Strapi made them, so the server default applies.
 */
import en from '../translations/en.json';
import tr from '../translations/tr.json';
import {
  buildPreviewFormData,
  openComparisonDialog,
  type ComparisonDialogHandle,
  type ComparisonPreviewResult,
} from '../components/comparison-dialog';
import {
  buildBadge,
  buildCardActions,
  buildCompareButton,
  buildStrip,
  paintBadge,
  paintCompareButton,
  type MetadataMode,
  type Strip,
  type StripView,
  type Translate,
} from './ui';

export interface UploadModalApi {
  /** Resolves with the parsed JSON body (Strapi's `{ data: ... }` envelope). */
  get(path: string): Promise<any>;
  /** POSTs JSON or FormData to an admin-API path; resolves with the parsed JSON body. */
  post?(path: string, body: FormData | Record<string, unknown>): Promise<any>;
}

export interface UploadModalDeps {
  win?: Window & typeof globalThis;
  api: UploadModalApi;
  getLocale?: () => string;
  storage?: Storage | null;
}

interface Settings {
  convertOnUpload: boolean;
  quality: number;
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
  excludedFolders: Array<number | string>;
}

interface Session {
  dialog: HTMLElement;
  files: Set<File>;
  /** Per-file choice made by clicking a badge; everything else follows `defaultConvert`. */
  overrides: Map<File, boolean>;
  strip?: Strip;
  /** null until the settings are known: requests are then left to the server default. */
  defaultConvert: boolean | null;
  quality: number | undefined;
  lossless: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
  remember: boolean;
  excluded: boolean;
  touchedConvert: boolean;
  touchedQuality: boolean;
  touchedLossless: boolean;
  touchedMetadata: boolean;
  touchedMaxWidth: boolean;
  touchedMaxHeight: boolean;
  /** Settings could not be read: strip and badges are removed and requests are left alone. */
  unavailable?: boolean;
}

interface Prefs {
  remember?: boolean;
  convert?: boolean;
  quality?: number;
  lossless?: boolean;
  metadata?: MetadataMode;
  maxWidth?: number | null;
  maxHeight?: number | null;
}

const validDim = (v: unknown): number | null | undefined => {
  if (v === null) return null;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1) return v;
  return undefined;
};
const validMetadata = (v: unknown): MetadataMode | undefined => (v === 'strip' || v === 'keep-icc' ? v : undefined);

const PREFS_KEY = 'webpify.uploadModal';

const CONVERTIBLE = /\.(png|jpe?g)$/i;
const CONVERTIBLE_MIME = /^image\/(png|jpe?g)$/i;
export const isConvertible = (file: File) => CONVERTIBLE_MIME.test(file.type) || (!file.type && CONVERTIBLE.test(file.name));

const UPLOAD_PATH = /\/upload(\/files)?\/?$/;

/** Never lets an extension error reach Strapi. */
function guard<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

export function installUploadModal(deps: UploadModalDeps): () => void {
  const win = deps.win ?? (window as Window & typeof globalThis);
  const doc = win.document;
  const blobFiles = new Map<string, File>();
  let session: Session | null = null;
  let comparisonHandle: ComparisonDialogHandle | undefined;
  const cleanups: Array<() => void> = [];
  cleanups.push(() => {
    comparisonHandle?.close();
    session?.strip?.closePopover();
  });

  // --- blob URL -> File, so a card thumbnail identifies its File -------------
  const urlApi = win.URL as any;
  const origCreate = urlApi.createObjectURL;
  const origRevoke = urlApi.revokeObjectURL;
  if (typeof origCreate === 'function') {
    urlApi.createObjectURL = function (this: unknown, obj: unknown) {
      const url = origCreate.call(this, obj);
      guard(() => {
        if (typeof File !== 'undefined' && obj instanceof win.File) blobFiles.set(url, obj as File);
      });
      return url;
    };
    cleanups.push(() => (urlApi.createObjectURL = origCreate));
  }
  if (typeof origRevoke === 'function') {
    urlApi.revokeObjectURL = function (this: unknown, url: string) {
      guard(() => blobFiles.delete(url));
      return origRevoke.call(this, url);
    };
    cleanups.push(() => (urlApi.revokeObjectURL = origRevoke));
  }

  // --- modal discovery --------------------------------------------------------
  const cardsOf = (dialog: Element) => {
    const direct = Array.from(dialog.querySelectorAll<HTMLElement>('article[role="button"]'));
    return direct.length ? direct : Array.from(dialog.querySelectorAll<HTMLElement>('article [role="button"]'));
  };
  const isCardGridOrCell = (node: HTMLElement): boolean => {
    const display = guard(() => win.getComputedStyle(node).display) ?? '';
    if (display.includes('grid')) return true;
    const kids = Array.from(node.children).filter((c) => !c.hasAttribute('data-webpify-strip'));
    if (kids.length <= 1) return true;
    return kids.every((c) => c.matches('article[role="button"]') || !!c.querySelector('article[role="button"]'));
  };
  const stripHost = (dialog: HTMLElement, cards: HTMLElement[]): HTMLElement | null => {
    if (cards.length && cards[0]!.matches('article[role="button"]')) {
      let node: HTMLElement | null = cards[0]!.parentElement;
      while (node && node !== dialog && node.tagName !== 'FORM' && !cards.every((c) => node!.contains(c))) {
        node = node.parentElement;
      }
      while (node && node.parentElement && node.parentElement !== dialog && node.parentElement.tagName !== 'FORM' && isCardGridOrCell(node)) {
        node = node.parentElement;
      }
      return node;
    }
    return dialog.querySelector('article')?.parentElement ?? null;
  };
  const fileOfCard = (card: HTMLElement): File | undefined => {
    const src = card.querySelector('img')?.getAttribute('src');
    return src ? blobFiles.get(src) : undefined;
  };

  const t: Translate = (key, values) => {
    const lang = guard(() => deps.getLocale?.() ?? '') ?? '';
    const table = lang.toLowerCase().startsWith('tr') ? tr : en;
    let text = (table as Record<string, string>)[key] ?? (en as Record<string, string>)[key] ?? key;
    for (const [k, v] of Object.entries(values ?? {})) text = text.replace(`{${k}}`, String(v));
    return text;
  };

  const effective = (s: Session, file: File): boolean | null => s.unavailable ? null : s.overrides.get(file) ?? s.defaultConvert;

  // --- remembered choice (per browser, "Seçimimi hatırla") ----------------------
  const storage = (): Storage | null => guard(() => (deps.storage === undefined ? win.localStorage : deps.storage)) ?? null;
  const readPrefs = (): Prefs => guard(() => JSON.parse(storage()?.getItem(PREFS_KEY) ?? '{}') as Prefs) ?? {};
  const writePrefs = (s: Session) =>
    guard(() => {
      const value: Prefs = s.remember
        ? {
            remember: true,
            convert: s.defaultConvert ?? undefined,
            quality: s.quality,
            lossless: s.lossless,
            metadata: s.metadata,
            maxWidth: s.maxWidth,
            maxHeight: s.maxHeight,
          }
        : { remember: false };
      storage()?.setItem(PREFS_KEY, JSON.stringify(value));
    });

  const folderIdFromUrl = (): string | null => guard(() => new win.URLSearchParams(win.location.search).get('folder')) ?? null;

  const isExcluded = async (settings: Settings): Promise<boolean> => {
    const id = folderIdFromUrl();
    if (!id || !settings.excludedFolders?.length) return false;
    const folder = (await deps.api.get(`/upload/folders/${encodeURIComponent(id)}`)).data;
    const excluded = settings.excludedFolders.map(String);
    const ids = String(folder?.path ?? `/${id}`).split('/').filter(Boolean);
    return ids.some((x) => excluded.includes(x)) || excluded.includes(String(folder?.name));
  };

  /** Resolves the starting state from settings, folder and remembered choice, unless the user already chose. */
  const loadContext = async (s: Session) => {
    let settings: Settings | null = null;
    try {
      settings = (await deps.api.get('/webpify/upload-defaults')).data;
    } catch {
      /* unreachable or no permission: do not guess, the server default applies */
      s.unavailable = true;
      s.defaultConvert = null;
      s.overrides.clear();
      guard(() => sync(s));
      return;
    }
    let excluded = false;
    if (settings) excluded = await isExcluded(settings).catch(() => false);
    const prefs = s.remember ? readPrefs() : {};
    if (!s.touchedConvert) {
      s.defaultConvert = excluded ? false : prefs.convert ?? settings?.convertOnUpload ?? true;
      s.excluded = excluded;
    }
    if (!s.touchedQuality) s.quality = prefs.quality ?? settings?.quality;
    if (!s.touchedLossless) s.lossless = typeof prefs.lossless === 'boolean' ? prefs.lossless : !!settings?.lossless;
    if (!s.touchedMetadata) s.metadata = validMetadata(prefs.metadata) ?? validMetadata(settings?.metadata) ?? 'strip';
    if (!s.touchedMaxWidth) {
      s.maxWidth = validDim(prefs.maxWidth) !== undefined ? validDim(prefs.maxWidth)! : (validDim(settings?.maxWidth) ?? null);
    }
    if (!s.touchedMaxHeight) {
      s.maxHeight = validDim(prefs.maxHeight) !== undefined ? validDim(prefs.maxHeight)! : (validDim(settings?.maxHeight) ?? null);
    }
    guard(() => sync(s));
  };

  const SAVED_FRACTION = { png: 0.5, jpeg: 0.25 };
  const estimateSaving = (file: File) => file.size * (/png/i.test(file.type) || /\.png$/i.test(file.name) ? SAVED_FRACTION.png : SAVED_FRACTION.jpeg);

  const strip = (s: Session) => {
    const view = (): StripView => {
      const files = Array.from(s.files);
      const on = files.filter((f) => effective(s, f) !== false);
      return {
        converting: on.length,
        total: files.length,
        savingBytes: on.reduce((sum, f) => sum + estimateSaving(f), 0),
        quality: s.quality ?? 80,
        lossless: s.lossless,
        metadata: s.metadata,
        maxWidth: s.maxWidth,
        maxHeight: s.maxHeight,
        remember: s.remember,
        excluded: s.excluded,
      };
    };
    return { view };
  };

  const openComparison = (s: Session, card: HTMLElement, file: File) => {
    s.strip?.closePopover();
    if (!deps.api.post) return;
    comparisonHandle?.close();
    const existingSrc = card.querySelector('img')?.getAttribute('src');
    let createdUrl: string | undefined;
    const originalUrl = existingSrc || (typeof origCreate === 'function' ? (createdUrl = origCreate.call(urlApi, file)) : '');
    const post = deps.api.post;
    comparisonHandle = openComparisonDialog({
      doc,
      fileName: file.name,
      originalUrl,
      options: {
        quality: s.quality ?? 80,
        lossless: s.lossless,
        metadata: s.metadata,
        maxWidth: s.maxWidth,
        maxHeight: s.maxHeight,
      },
      renderPreview: async (opts) => {
        const res = await post('/webpify/preview', buildPreviewFormData(file, opts));
        return res.data as ComparisonPreviewResult;
      },
      onOptionsChange: (next) => {
        s.quality = next.quality;
        s.touchedQuality = true;
        s.lossless = next.lossless;
        s.touchedLossless = true;
        s.metadata = next.metadata;
        s.touchedMetadata = true;
        s.maxWidth = next.maxWidth;
        s.touchedMaxWidth = true;
        s.maxHeight = next.maxHeight;
        s.touchedMaxHeight = true;
        writePrefs(s);
        sync(s);
      },
      onClose: () => {
        if (createdUrl && typeof origRevoke === 'function') origRevoke.call(urlApi, createdUrl);
        comparisonHandle = undefined;
      },
      t,
    });
  };

  /** Brings strip, badges and counters of the session in line with the current DOM. */
  const sync = (s: Session) => {
    if (s.unavailable) {
      comparisonHandle?.close();
      s.strip?.closePopover();
      s.strip?.el.remove();
      s.dialog.querySelectorAll('[data-webpify-card-actions], [data-webpify-badge], [data-webpify-compare]').forEach((b) => b.remove());
      return;
    }
    const cards = cardsOf(s.dialog);
    if (cards.length) {
      s.files = new Set(cards.map(fileOfCard).filter((f): f is File => !!f && isConvertible(f)));
    }
    const view = strip(s).view();
    const column = stripHost(s.dialog, cards);
    if (!s.strip) {
      if (!column) return;
      s.strip = buildStrip(doc, t, {
        toggleAll: () => {
          const files = Array.from(s.files);
          const all = files.length > 0 && files.every((f) => effective(s, f) !== false);
          s.overrides.clear();
          s.defaultConvert = !all;
          s.touchedConvert = true;
          writePrefs(s);
          sync(s);
        },
        setQuality: (value) => {
          s.quality = value;
          s.touchedQuality = true;
          writePrefs(s);
          sync(s);
        },
        setLossless: (value) => {
          s.lossless = value;
          s.touchedLossless = true;
          writePrefs(s);
          sync(s);
        },
        setMetadata: (value) => {
          s.metadata = value;
          s.touchedMetadata = true;
          writePrefs(s);
          sync(s);
        },
        setMaxWidth: (value) => {
          s.maxWidth = value;
          s.touchedMaxWidth = true;
          writePrefs(s);
        },
        setMaxHeight: (value) => {
          s.maxHeight = value;
          s.touchedMaxHeight = true;
          writePrefs(s);
        },
        setRemember: (value) => {
          s.remember = value;
          writePrefs(s);
          sync(s);
        },
      });
    }
    if (column && s.strip.el.parentElement !== column) column.prepend(s.strip.el);
    else if (column && column.firstElementChild !== s.strip.el) column.prepend(s.strip.el);
    s.strip.update(view);
    for (const card of cards) {
      const file = fileOfCard(card);
      if (!file || !isConvertible(file)) continue;
      guard(() => {
        let actions = card.querySelector<HTMLElement>('[data-webpify-card-actions]');
        if (!actions) {
          actions = buildCardActions(doc);
          card.appendChild(actions);
        }
        let badge = actions.querySelector<HTMLElement>('[data-webpify-badge]');
        if (!badge) {
          badge = buildBadge(doc, () => {
            s.overrides.set(file, effective(s, file) === false);
            sync(s);
          });
          actions.appendChild(badge);
        }
        paintBadge(badge, effective(s, file) !== false, t);
        let compareBtn = actions.querySelector<HTMLButtonElement>('[data-webpify-compare]');
        if (!compareBtn) {
          compareBtn = buildCompareButton(doc, () => {
            s.strip?.closePopover();
            if (effective(s, file) !== false) openComparison(s, card, file);
          });
          actions.appendChild(compareBtn);
        }
        paintCompareButton(compareBtn, effective(s, file) !== false, t);
      });
    }
  };

  const reconcile = () => {
    if (session && !session.dialog.isConnected) {
      comparisonHandle?.close();
      session.strip?.closePopover();
      session = null;
    }
    if (session) return sync(session);
    for (const dialog of Array.from(doc.querySelectorAll<HTMLElement>('[role="dialog"]:not([data-webpify-comparison])'))) {
      const files = cardsOf(dialog).map(fileOfCard).filter((f): f is File => !!f && isConvertible(f));
      if (!files.length) continue;
      const s: Session = {
        dialog,
        files: new Set(files),
        overrides: new Map(),
        defaultConvert: null,
        quality: undefined,
        lossless: false,
        metadata: 'strip',
        maxWidth: null,
        maxHeight: null,
        remember: readPrefs().remember !== false,
        excluded: false,
        touchedConvert: false,
        touchedQuality: false,
        touchedLossless: false,
        touchedMetadata: false,
        touchedMaxWidth: false,
        touchedMaxHeight: false,
      };
      session = s;
      sync(s);
      loadContext(s).catch(() => {});
      return;
    }
  };

  const observer = new win.MutationObserver(() => guard(reconcile));
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  cleanups.push(() => observer.disconnect());
  guard(reconcile);

  // --- XHR wrapper -------------------------------------------------------------
  const proto = win.XMLHttpRequest.prototype as any;
  const origOpen = proto.open;
  const origSend = proto.send;
  const requestUrls = new WeakMap<object, string>();
  proto.open = function (this: object, method: string, url: string | URL, ...rest: unknown[]) {
    guard(() => requestUrls.set(this, String(url)));
    return origOpen.call(this, method, url, ...rest);
  };
  proto.send = function (this: object, body?: unknown) {
    guard(() => annotate(requestUrls.get(this), body));
    return origSend.call(this, body);
  };
  cleanups.push(() => {
    proto.open = origOpen;
    proto.send = origSend;
  });

  const annotate = (url: string | undefined, body: unknown) => {
    const s = session;
    if (!s || !s.dialog.isConnected || !url || !(body instanceof win.FormData)) return;
    const path = url.split('?')[0] ?? '';
    if (!UPLOAD_PATH.test(path) || /[?&]id=/.test(url)) return;
    const files = body.getAll('files');
    if (!files.length) return;
    const infos = body.getAll('fileInfo');
    const next = infos.map((raw, i) => {
      const file = files[i];
      if (typeof raw !== 'string' || !(file instanceof win.File) || !isConvertible(file)) return raw;
      const info = JSON.parse(raw);
      const webpify = choiceFor(s, file);
      if (!webpify) return raw;
      return JSON.stringify({ ...info, webpify });
    });
    if (next.every((v, i) => v === infos[i])) return;
    body.delete('fileInfo');
    next.forEach((v) => body.append('fileInfo', v));
  };

  const choiceFor = (s: Session, file: File) => {
    const convert = effective(s, file);
    if (convert === null) return null;
    const choice: {
      convert: boolean;
      quality?: number;
      lossless: boolean;
      metadata: MetadataMode;
      maxWidth: number | null;
      maxHeight: number | null;
    } = {
      convert,
      lossless: s.lossless,
      metadata: s.metadata,
      maxWidth: s.maxWidth,
      maxHeight: s.maxHeight,
    };
    if (s.quality !== undefined) choice.quality = s.quality;
    return choice;
  };

  return () => {
    while (cleanups.length) guard(() => cleanups.pop()!());
  };
}
