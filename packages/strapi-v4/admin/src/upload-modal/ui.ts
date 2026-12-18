/** Plain-DOM widgets for the upload modal (Strapi's React tree is not ours to touch). */
export type Translate = (key: string, values?: Record<string, string | number>) => string;

export type MetadataMode = 'strip' | 'keep-icc';

export interface StripView {
  converting: number;
  total: number;
  savingBytes: number;
  quality: number;
  lossless: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
  remember: boolean;
  excluded: boolean;
}

export interface StripActions {
  toggleAll(): void;
  setQuality(value: number): void;
  setLossless(value: boolean): void;
  setMetadata(value: MetadataMode): void;
  setMaxWidth(value: number | null): void;
  setMaxHeight(value: number | null): void;
  setRemember(value: boolean): void;
}

const parsePositiveIntOrNull = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 ? n : null;
};

const setText = (el: Element, text: string) => {
  if (el.textContent !== text) el.textContent = text;
};

const setAttr = (el: Element, name: string, value: string) => {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
};

export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} kB`;
}

export interface Strip {
  el: HTMLElement;
  update(view: StripView): void;
  closePopover(): void;
}

export function buildStrip(doc: Document, t: Translate, actions: StripActions): Strip {
  const el = doc.createElement('div');
  el.setAttribute('data-webpify-strip', '');
  el.style.cssText =
    'position:relative;display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;grid-column:1 / -1;' +
    'padding:12px 16px;margin-bottom:16px;background:#f0f0ff;border:1px solid #d9d8ff;border-radius:4px;font-size:14px;color:#32324d;';

  const toggle = doc.createElement('button');
  toggle.type = 'button';
  toggle.setAttribute('data-webpify-toggle', '');
  toggle.setAttribute('role', 'switch');
  toggle.style.cssText = 'display:flex;align-items:center;gap:8px;border:0;background:none;padding:0;cursor:pointer;font:inherit;font-weight:600;color:inherit;';
  const knob = doc.createElement('span');
  knob.style.cssText = 'width:32px;height:18px;border-radius:9px;display:inline-block;position:relative;flex:none;';
  const dot = doc.createElement('i');
  dot.style.cssText = 'position:absolute;top:2px;width:14px;height:14px;border-radius:7px;background:#fff;';
  knob.appendChild(dot);
  const label = doc.createElement('span');
  label.textContent = t('uploadModal.toggle');
  toggle.append(knob, label);

  const info = doc.createElement('span');
  info.setAttribute('data-webpify-count', '');
  info.style.cssText = 'flex:1;color:#666687;font-size:13px;';

  const gear = doc.createElement('button');
  gear.type = 'button';
  gear.setAttribute('data-webpify-gear', '');
  gear.setAttribute('aria-label', t('uploadModal.gear'));
  gear.setAttribute('aria-expanded', 'false');
  gear.textContent = '⚙';
  gear.style.cssText = 'border:1px solid #dcdce4;background:#fff;border-radius:4px;padding:4px 8px;cursor:pointer;font-size:16px;line-height:1;';

  const pop = doc.createElement('div');
  pop.setAttribute('data-webpify-popover', '');
  pop.hidden = true;
  pop.style.cssText =
    'position:absolute;right:16px;top:100%;margin-top:4px;z-index:1000;width:280px;max-height:calc(100vh - 24px);overflow-y:auto;' +
    'padding:16px;background:#fff;border:1px solid #dcdce4;border-radius:4px;box-shadow:0 2px 8px rgba(33,33,52,.15);' +
    'display:none;flex-direction:column;gap:10px;';
  const qualityLabel = doc.createElement('label');
  qualityLabel.style.cssText = 'display:block;font-weight:600;margin-bottom:4px;font-size:13px;';
  const range = doc.createElement('input');
  range.type = 'range';
  range.min = '1';
  range.max = '100';
  range.setAttribute('data-webpify-quality', '');
  range.style.cssText = 'width:100%;';
  const qualityGroup = doc.createElement('div');
  qualityGroup.append(qualityLabel, range);

  const losslessGroup = doc.createElement('div');
  const losslessLabel = doc.createElement('label');
  losslessLabel.style.cssText = 'display:flex;align-items:center;gap:8px;font-weight:600;font-size:13px;';
  const lossless = doc.createElement('input');
  lossless.type = 'checkbox';
  lossless.setAttribute('data-webpify-lossless', '');
  losslessLabel.append(lossless, doc.createTextNode(t('uploadModal.lossless')));
  const losslessHint = doc.createElement('div');
  losslessHint.textContent = t('uploadModal.lossless.hint');
  losslessHint.style.cssText = 'color:#666687;font-size:12px;margin-top:2px;';
  losslessGroup.append(losslessLabel, losslessHint);

  const metadataGroup = doc.createElement('div');
  const metadataLabel = doc.createElement('label');
  metadataLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:13px;';
  metadataLabel.textContent = t('uploadModal.metadata');
  const metadata = doc.createElement('select');
  metadata.setAttribute('data-webpify-metadata', '');
  metadata.style.cssText = 'padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px;background:#fff;';
  const optStrip = doc.createElement('option');
  optStrip.value = 'strip';
  optStrip.textContent = t('uploadModal.metadata.strip');
  const optIcc = doc.createElement('option');
  optIcc.value = 'keep-icc';
  optIcc.textContent = t('uploadModal.metadata.keepIcc');
  metadata.append(optStrip, optIcc);
  metadataLabel.append(metadata);
  const metadataHint = doc.createElement('div');
  metadataHint.textContent = t('uploadModal.metadata.hint');
  metadataHint.style.cssText = 'color:#666687;font-size:12px;margin-top:2px;';
  metadataGroup.append(metadataLabel, metadataHint);

  const dimsGroup = doc.createElement('div');
  const dimsTitle = doc.createElement('div');
  dimsTitle.textContent = t('uploadModal.maxDimensions');
  dimsTitle.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:4px;';
  const dimsRow = doc.createElement('div');
  dimsRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
  const maxWidth = doc.createElement('input');
  maxWidth.type = 'number';
  maxWidth.min = '1';
  maxWidth.step = '1';
  maxWidth.placeholder = t('uploadModal.widthPlaceholder');
  maxWidth.setAttribute('aria-label', t('uploadModal.maxWidth'));
  maxWidth.setAttribute('data-webpify-max-width', '');
  maxWidth.style.cssText = 'width:100%;padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px;';
  const times = doc.createElement('span');
  times.textContent = '×';
  times.style.cssText = 'color:#666687;font-size:13px;';
  const maxHeight = doc.createElement('input');
  maxHeight.type = 'number';
  maxHeight.min = '1';
  maxHeight.step = '1';
  maxHeight.placeholder = t('uploadModal.heightPlaceholder');
  maxHeight.setAttribute('aria-label', t('uploadModal.maxHeight'));
  maxHeight.setAttribute('data-webpify-max-height', '');
  maxHeight.style.cssText = 'width:100%;padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px;';
  dimsRow.append(maxWidth, times, maxHeight);
  const dimsHint = doc.createElement('div');
  dimsHint.textContent = t('uploadModal.maxDimensions.hint');
  dimsHint.style.cssText = 'color:#666687;font-size:12px;margin-top:2px;';
  dimsGroup.append(dimsTitle, dimsRow, dimsHint);

  const rememberGroup = doc.createElement('div');
  rememberGroup.style.cssText = 'border-top:1px solid #eaeaef;padding-top:8px;';
  const rememberLabel = doc.createElement('label');
  rememberLabel.style.cssText = 'display:flex;align-items:center;gap:8px;font-weight:600;font-size:13px;';
  const remember = doc.createElement('input');
  remember.type = 'checkbox';
  remember.setAttribute('data-webpify-remember', '');
  rememberLabel.append(remember, doc.createTextNode(t('uploadModal.remember')));
  const hint = doc.createElement('div');
  hint.textContent = t('uploadModal.remember.hint');
  hint.style.cssText = 'color:#666687;font-size:12px;margin-top:4px;';
  const excludedNote = doc.createElement('div');
  excludedNote.setAttribute('data-webpify-excluded', '');
  excludedNote.textContent = t('uploadModal.excluded');
  excludedNote.style.cssText = 'color:#8e5100;font-size:12px;margin-top:8px;';
  rememberGroup.append(rememberLabel, hint, excludedNote);
  pop.append(qualityGroup, losslessGroup, metadataGroup, dimsGroup, rememberGroup);

  // Everything inside the strip must stay out of Strapi's form (no submit, no card handlers).
  const stop = (e: Event) => e.stopPropagation();
  el.addEventListener('keydown', stop);
  toggle.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    actions.toggleAll();
  });
  const win = doc.defaultView;
  let listenersAttached = false;

  const positionPopover = () => {
    const rect = gear.getBoundingClientRect();
    const vw = win?.innerWidth ?? 0;
    const vh = win?.innerHeight ?? 0;
    if (rect.width > 0 && rect.height > 0 && vw > 0 && vh > 0) {
      pop.style.position = 'fixed';
      pop.style.right = `${Math.max(8, vw - rect.right)}px`;
      pop.style.top = `${Math.min(rect.bottom + 4, Math.max(8, vh - 320))}px`;
      pop.style.marginTop = '0';
    }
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
    doc.removeEventListener('pointerdown', onPointerDown, true);
    win?.removeEventListener('keydown', onKeyDown, true);
    win?.removeEventListener('resize', positionPopover);
    win?.removeEventListener('scroll', positionPopover, true);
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
      doc.addEventListener('pointerdown', onPointerDown, true);
      win?.addEventListener('keydown', onKeyDown, true);
      win?.addEventListener('resize', positionPopover);
      win?.addEventListener('scroll', positionPopover, true);
    }
  };

  gear.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (pop.hidden) openPopover();
    else closePopover();
  });
  range.addEventListener('input', () => {
    const value = Number(range.value);
    setText(qualityLabel, t('uploadModal.quality', { value }));
    actions.setQuality(value);
  });
  lossless.addEventListener('change', () => actions.setLossless(lossless.checked));
  metadata.addEventListener('change', () => actions.setMetadata(metadata.value === 'keep-icc' ? 'keep-icc' : 'strip'));
  maxWidth.addEventListener('input', () => actions.setMaxWidth(parsePositiveIntOrNull(maxWidth.value)));
  maxHeight.addEventListener('input', () => actions.setMaxHeight(parsePositiveIntOrNull(maxHeight.value)));
  remember.addEventListener('change', () => actions.setRemember(remember.checked));

  el.append(toggle, info, gear, pop);

  return {
    el,
    closePopover,
    update(view) {
      const state = view.converting === 0 ? 'off' : view.converting === view.total ? 'on' : 'mixed';
      setAttr(toggle, 'aria-checked', state === 'on' ? 'true' : state === 'off' ? 'false' : 'mixed');
      setAttr(toggle, 'data-state', state);
      knob.style.background = state === 'off' ? '#a5a5ba' : '#4945ff';
      dot.style.left = state === 'off' ? '2px' : state === 'on' ? '16px' : '9px';
      const parts = [t('uploadModal.count', { n: view.converting, total: view.total })];
      if (view.converting > 0 && view.savingBytes > 0) parts.push(t('uploadModal.saving', { size: formatBytes(view.savingBytes) }));
      setText(info, parts.join(' · '));
      setText(qualityLabel, t('uploadModal.quality', { value: view.quality }));
      if (doc.activeElement !== range && range.value !== String(view.quality)) range.value = String(view.quality);
      if (lossless.checked !== view.lossless) lossless.checked = view.lossless;
      if (metadata.value !== view.metadata) metadata.value = view.metadata;
      const mwStr = view.maxWidth === null ? '' : String(view.maxWidth);
      if (doc.activeElement !== maxWidth && maxWidth.value !== mwStr) maxWidth.value = mwStr;
      const mhStr = view.maxHeight === null ? '' : String(view.maxHeight);
      if (doc.activeElement !== maxHeight && maxHeight.value !== mhStr) maxHeight.value = mhStr;
      if (remember.checked !== view.remember) remember.checked = view.remember;
      excludedNote.hidden = !view.excluded;
    },
  };
}

export function buildCardActions(doc: Document): HTMLDivElement {
  const row = doc.createElement('div');
  row.setAttribute('data-webpify-card-actions', '');
  row.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 12px 10px;' +
    'border-top:1px solid rgba(128,128,160,.18);';
  const swallow = (e: Event) => e.stopPropagation();
  row.addEventListener('click', swallow);
  row.addEventListener('keydown', swallow);
  return row;
}

export function buildBadge(doc: Document, onClick: () => void): HTMLButtonElement {
  const badge = doc.createElement('button');
  badge.type = 'button';
  badge.setAttribute('data-webpify-badge', '');
  badge.style.cssText =
    'border:0;border-radius:4px;padding:2px 6px;font-size:11px;' +
    'font-weight:700;cursor:pointer;letter-spacing:.02em;';
  const swallow = (e: Event) => e.stopPropagation();
  badge.addEventListener('keydown', swallow);
  badge.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return badge;
}

export function paintBadge(badge: HTMLElement, converting: boolean, t: Translate) {
  setText(badge, t(converting ? 'uploadModal.badge.webp' : 'uploadModal.badge.original'));
  setAttr(badge, 'title', t('uploadModal.badge.hint'));
  badge.style.background = converting ? '#4945ff' : '#dcdce4';
  badge.style.color = converting ? '#fff' : '#32324d';
}

export function buildCompareButton(doc: Document, onClick: () => void): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.setAttribute('data-webpify-compare', '');
  btn.style.cssText =
    'border:1px solid #dcdce4;border-radius:4px;padding:2px 6px;' +
    'font-size:11px;font-weight:600;background:#fff;color:#32324d;cursor:pointer;';
  const swallow = (e: Event) => e.stopPropagation();
  btn.addEventListener('keydown', swallow);
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!btn.disabled) onClick();
  });
  return btn;
}

export function paintCompareButton(btn: HTMLButtonElement, converting: boolean, t: Translate) {
  setText(btn, t('comparison.open'));
  btn.disabled = !converting;
  btn.style.opacity = converting ? '1' : '0.5';
  btn.style.cursor = converting ? 'pointer' : 'not-allowed';
}
