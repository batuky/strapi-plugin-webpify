/**
 * jsdom harness for the upload-modal extension. The modal DOM mirrors what
 * Strapi 4.26.2's PendingAssetStep renders (notes/04-admin.md "v4 DOM"); it is
 * hand-built, so fidelity against a real browser is not covered here.
 */
export interface FakeFile {
  file: File;
  blobUrl: string;
}

let blobCounter = 0;

/** Strapi calls URL.createObjectURL(rawFile) for each card thumbnail; jsdom has none. */
export function stubObjectUrls(win: Window & typeof globalThis) {
  const urls = win.URL as any;
  urls.createObjectURL = () => `blob:http://localhost/${++blobCounter}`;
  urls.revokeObjectURL = () => {};
}

export function makeFile(name: string, size: number, type: string): File {
  const file = new File([new Uint8Array(size)], name, { type });
  return file;
}

/** Same call Strapi makes when it builds a pending asset from a picked file. */
export function pickFile(win: Window & typeof globalThis, file: File): FakeFile {
  return { file, blobUrl: (win.URL as any).createObjectURL(file) };
}

/** Renders the pending-step modal with one card per file; returns the dialog. */
export function renderPendingModal(doc: Document, files: FakeFile[]): HTMLElement {
  doc.body.innerHTML = '';
  const dialog = doc.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.innerHTML = `
    <form>
      <div><h2 id="title">Add new assets</h2></div>
      <div data-body>
        <div data-column>
          <div><p>${files.length} assets ready to upload</p><button type="button">Add new assets</button></div>
          <article>
            <div>
              ${files
                .map(
                  (f) => `<div><div role="button" tabindex="-1">
                    <div data-header><img src="${f.blobUrl}" alt=""></div>
                    <div><div><h2>${f.file.name}</h2><div><span>${f.file.name.split('.').pop()}</span></div></div></div>
                  </div></div>`,
                )
                .join('')}
            </div>
          </article>
        </div>
      </div>
      <div><button type="button">Cancel</button><button type="submit">Upload</button></div>
    </form>`;
  doc.body.appendChild(dialog);
  return dialog;
}

/**
 * Renders the Strapi 4.26.2 pending-step modal where each card `<article>`
 * itself carries `role="button"` inside its own grid-item cell.
 */
export function renderPendingModal426(doc: Document, files: FakeFile[]): HTMLElement {
  doc.body.innerHTML = '';
  const dialog = doc.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.innerHTML = `
    <form>
      <div><h2 id="title">Add new assets</h2></div>
      <div data-body>
        <div data-column>
          <div data-header-row><p>${files.length} assets ready to upload</p><button type="button">Add new assets</button></div>
          <div data-grid style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px">
            ${files
              .map(
                (f) => `<div data-grid-item><article role="button" tabindex="-1">
                  <div data-card-header><img src="${f.blobUrl}" alt=""></div>
                  <div><div><h2>${f.file.name}</h2><div><span>${f.file.name.split('.').pop()}</span></div></div></div>
                </article></div>`,
              )
              .join('')}
          </div>
        </div>
      </div>
      <div><button type="button">Cancel</button><button type="submit">Upload</button></div>
    </form>`;
  doc.body.appendChild(dialog);
  return dialog;
}

export interface SentRequest {
  method: string;
  url: string;
  body: unknown;
}

/**
 * Replaces XMLHttpRequest.prototype.open/send with recorders. Call BEFORE
 * installing the extension so that it wraps the recorders, like it wraps the
 * real XHR in the browser.
 */
export function recordXhr(win: Window & typeof globalThis) {
  const sent: SentRequest[] = [];
  const proto = win.XMLHttpRequest.prototype as any;
  const urls = new WeakMap<object, { method: string; url: string }>();
  proto.open = function (method: string, url: string) {
    urls.set(this, { method, url: String(url) });
  };
  proto.send = function (body?: unknown) {
    const meta = urls.get(this) ?? { method: '', url: '' };
    sent.push({ ...meta, body });
  };
  return sent;
}

export function uploadRequest(win: Window & typeof globalThis, file: File, fileInfo: Record<string, unknown> = {}) {
  const form = new win.FormData();
  form.append('files', file);
  form.append('fileInfo', JSON.stringify({ name: file.name, caption: null, alternativeText: null, folder: null, ...fileInfo }));
  const xhr = new win.XMLHttpRequest();
  xhr.open('POST', 'http://localhost:1337/upload');
  xhr.send(form as any);
  return form;
}

export const sentFileInfo = (req: SentRequest | undefined) =>
  JSON.parse(((req?.body as FormData).get('fileInfo') as string) ?? 'null');

/** Lets MutationObserver callbacks and the extension's pending promises settle. */
export const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

export const fakeApi = (routes: Record<string, unknown>) => ({
  async get(path: string) {
    if (!(path in routes)) throw new Error(`404 ${path}`);
    const value = routes[path];
    if (value instanceof Error) throw value;
    return value;
  },
});

export const uploadDefaultsResponse = (overrides: Record<string, unknown> = {}) => ({
  data: {
    convertOnUpload: true,
    quality: 80,
    lossless: false,
    metadata: 'strip',
    maxWidth: null,
    maxHeight: null,
    excludedFolders: [],
    ...overrides,
  },
});

export const settingsResponse = (overrides: Record<string, unknown> = {}) => ({
  data: {
    settings: { convertOnUpload: true, quality: 80, excludedFolders: [], keepIfLarger: false, ...overrides },
    defaults: {},
    overridden: false,
  },
});
