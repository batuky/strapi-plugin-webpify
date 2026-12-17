/**
 * Shared Comparison dialog for both the upload modal (#41) and bulk Candidates (#42).
 * Built with plain DOM so it mounts cleanly from both DOM-injected upload modals and React views.
 */
export type MetadataMode = 'strip' | 'keep-icc';
export type PreviewMode = 'lossy' | 'lossless';
export type PreviewSkipReason = 'larger' | 'threshold' | 'unsupported';
export type ComparisonViewMode = 'slider' | 'side-by-side';
export type ComparisonZoom = 'fit' | '100' | '200';

export interface ComparisonOptions {
  quality: number;
  lossless: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
}

export interface ComparisonPreviewResult {
  status: 'converted' | 'skipped';
  image: string | null;
  mime: 'image/webp' | null;
  originalBytes: number;
  outputBytes: number | null;
  width: number | null;
  height: number | null;
  mode: PreviewMode;
  quality: number | null;
  skipReason: PreviewSkipReason | null;
}

export type ComparisonTranslate = (key: string, values?: Record<string, string | number>) => string;

export interface ComparisonDialogProps {
  doc?: Document;
  fileName: string;
  originalUrl: string;
  options: ComparisonOptions;
  renderPreview: (options: ComparisonOptions) => Promise<ComparisonPreviewResult>;
  onOptionsChange?: (options: ComparisonOptions) => void;
  onClose?: () => void;
  t: ComparisonTranslate;
  debounceMs?: number;
  /** Optional custom attribute on the root element so host MutationObservers can ignore it. */
  rootAttr?: [string, string];
}

export interface ComparisonDialogHandle {
  el: HTMLElement;
  close(): void;
}

export function buildPreviewFormData(file: File, options: ComparisonOptions): FormData {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('quality', String(options.quality));
  fd.append('lossless', String(options.lossless));
  fd.append('metadata', options.metadata);
  fd.append('maxWidth', options.maxWidth === null ? '' : String(options.maxWidth));
  fd.append('maxHeight', options.maxHeight === null ? '' : String(options.maxHeight));
  return fd;
}

const formatBytes = (n: number): string =>
  n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${Math.round(n)} B`;

const parsePositiveIntOrNull = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 1 ? n : null;
};

export function openComparisonDialog(props: ComparisonDialogProps): ComparisonDialogHandle {
  const doc = props.doc ?? document;
  const win = doc.defaultView ?? window;
  const t = props.t;
  const debounceMs = props.debounceMs ?? 250;

  let currentOptions: ComparisonOptions = { ...props.options };
  let viewMode: ComparisonViewMode = 'slider';
  let zoom: ComparisonZoom = 'fit';
  let splitPct = 50;
  let closed = false;
  let reqSeq = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const backdrop = doc.createElement('div');
  backdrop.setAttribute('data-webpify-comparison', '');
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', t('comparison.title', { name: props.fileName }));
  if (props.rootAttr) backdrop.setAttribute(props.rootAttr[0], props.rootAttr[1]);
  backdrop.style.cssText =
    'position:fixed;inset:0;z-index:9999;pointer-events:auto;background:rgba(33,33,52,.65);display:flex;align-items:center;' +
    'justify-content:center;padding:24px;box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif;color:#32324d;';

  const modal = doc.createElement('div');
  modal.style.cssText =
    'background:#fff;border-radius:6px;width:min(1040px,96vw);max-height:92vh;display:flex;flex-direction:column;' +
    'box-shadow:0 12px 32px rgba(33,33,52,.3);overflow:hidden;';
  backdrop.appendChild(modal);

  // --- Header ----------------------------------------------------------------
  const header = doc.createElement('div');
  header.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px;' +
    'border-bottom:1px solid #eaeaef;background:#f6f6f9;';
  const title = doc.createElement('h2');
  title.textContent = t('comparison.title', { name: props.fileName });
  title.style.cssText = 'margin:0;font-size:15px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.setAttribute('data-webpify-comparison-close', '');
  closeBtn.setAttribute('aria-label', t('comparison.close'));
  closeBtn.textContent = '✕';
  closeBtn.style.cssText =
    'border:1px solid #dcdce4;background:#fff;border-radius:4px;padding:4px 10px;cursor:pointer;font-size:14px;color:#32324d;';
  header.append(title, closeBtn);
  modal.appendChild(header);

  // --- Toolbar (tabs + zoom) -------------------------------------------------
  const toolbar = doc.createElement('div');
  toolbar.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;padding:10px 18px;' +
    'border-bottom:1px solid #eaeaef;background:#fff;';

  const tablist = doc.createElement('div');
  tablist.setAttribute('role', 'tablist');
  tablist.style.cssText = 'display:flex;gap:6px;';
  const sliderTab = doc.createElement('button');
  sliderTab.type = 'button';
  sliderTab.setAttribute('role', 'tab');
  sliderTab.setAttribute('data-webpify-comparison-tab', 'slider');
  sliderTab.textContent = t('comparison.tab.slider');
  const sideTab = doc.createElement('button');
  sideTab.type = 'button';
  sideTab.setAttribute('role', 'tab');
  sideTab.setAttribute('data-webpify-comparison-tab', 'side-by-side');
  sideTab.textContent = t('comparison.tab.sideBySide');
  tablist.append(sliderTab, sideTab);

  const zoomGroup = doc.createElement('div');
  zoomGroup.setAttribute('role', 'group');
  zoomGroup.style.cssText = 'display:flex;gap:6px;';
  const zoomBtns: Record<ComparisonZoom, HTMLButtonElement> = {
    fit: doc.createElement('button'),
    '100': doc.createElement('button'),
    '200': doc.createElement('button'),
  };
  for (const level of ['fit', '100', '200'] as const) {
    const btn = zoomBtns[level];
    btn.type = 'button';
    btn.setAttribute('data-webpify-comparison-zoom', level);
    btn.textContent = t(`comparison.zoom.${level}`);
    zoomGroup.appendChild(btn);
  }
  toolbar.append(tablist, zoomGroup);
  modal.appendChild(toolbar);

  // --- Body (viewport + sidebar) ---------------------------------------------
  const body = doc.createElement('div');
  body.style.cssText = 'display:flex;flex:1;min-height:0;overflow:hidden;';
  modal.appendChild(body);

  const viewport = doc.createElement('div');
  viewport.setAttribute('data-webpify-comparison-viewport', '');
  viewport.style.cssText =
    'flex:1;min-width:0;display:flex;flex-direction:column;gap:10px;padding:16px;overflow:auto;' +
    'background:#f6f6f9;position:relative;';
  body.appendChild(viewport);

  const loadingEl = doc.createElement('div');
  loadingEl.setAttribute('data-webpify-comparison-loading', '');
  loadingEl.textContent = t('comparison.loading');
  loadingEl.style.cssText = 'font-size:13px;color:#666687;';
  viewport.appendChild(loadingEl);

  const noticeEl = doc.createElement('div');
  noticeEl.setAttribute('data-webpify-comparison-notice', '');
  noticeEl.setAttribute('role', 'status');
  noticeEl.hidden = true;
  noticeEl.style.cssText =
    'padding:10px 12px;border-radius:4px;border:1px solid #f5c0b8;background:#fcecea;color:#b72b1a;font-size:13px;';
  viewport.appendChild(noticeEl);

  // Slider view
  const sliderView = doc.createElement('div');
  sliderView.setAttribute('data-webpify-comparison-view', 'slider');
  sliderView.style.cssText = 'display:flex;flex-direction:column;gap:8px;flex:1;min-height:240px;';

  const sliderStage = doc.createElement('div');
  sliderStage.style.cssText =
    'position:relative;flex:1;overflow:auto;background:#eaeaef;border-radius:4px;min-height:220px;';
  const sliderOrigImg = doc.createElement('img');
  sliderOrigImg.setAttribute('data-webpify-comparison-img', 'original');
  sliderOrigImg.src = props.originalUrl;
  sliderOrigImg.alt = t('comparison.original');
  sliderOrigImg.style.cssText = 'display:block;transform-origin:top left;';

  const sliderWebpLayer = doc.createElement('div');
  sliderWebpLayer.setAttribute('data-webpify-comparison-clip', '');
  sliderWebpLayer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;';
  const sliderWebpImg = doc.createElement('img');
  sliderWebpImg.setAttribute('data-webpify-comparison-img', 'webp');
  sliderWebpImg.alt = t('comparison.webp');
  sliderWebpImg.style.cssText = 'display:block;transform-origin:top left;';
  sliderWebpLayer.appendChild(sliderWebpImg);
  sliderStage.append(sliderOrigImg, sliderWebpLayer);

  const sliderControl = doc.createElement('input');
  sliderControl.type = 'range';
  sliderControl.min = '0';
  sliderControl.max = '100';
  sliderControl.value = String(splitPct);
  sliderControl.setAttribute('data-webpify-comparison-slider', '');
  sliderControl.setAttribute('aria-label', t('comparison.sliderLabel'));
  sliderControl.style.cssText = 'width:100%;';

  sliderView.append(sliderStage, sliderControl);
  viewport.appendChild(sliderView);

  // Side-by-side view
  const sideView = doc.createElement('div');
  sideView.setAttribute('data-webpify-comparison-view', 'side-by-side');
  sideView.hidden = true;
  sideView.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:12px;flex:1;min-height:240px;';

  const makePane = (kind: 'original' | 'webp', labelKey: string) => {
    const pane = doc.createElement('div');
    pane.style.cssText = 'display:flex;flex-direction:column;gap:6px;min-width:0;overflow:auto;background:#eaeaef;border-radius:4px;padding:8px;';
    const cap = doc.createElement('div');
    cap.textContent = t(labelKey);
    cap.style.cssText = 'font-size:12px;font-weight:700;color:#4a4a6a;';
    const img = doc.createElement('img');
    img.setAttribute('data-webpify-comparison-img', kind);
    img.alt = t(labelKey);
    img.style.cssText = 'display:block;transform-origin:top left;';
    pane.append(cap, img);
    return { pane, img };
  };
  const origPane = makePane('original', 'comparison.original');
  origPane.img.src = props.originalUrl;
  const webpPane = makePane('webp', 'comparison.webp');
  sideView.append(origPane.pane, webpPane.pane);
  viewport.appendChild(sideView);

  // --- Sidebar (stats + options) ---------------------------------------------
  const sidebar = doc.createElement('div');
  sidebar.style.cssText =
    'width:290px;flex:none;border-left:1px solid #eaeaef;padding:16px;overflow:auto;' +
    'display:flex;flex-direction:column;gap:16px;background:#fff;';
  body.appendChild(sidebar);

  // Stats panel
  const stats = doc.createElement('div');
  stats.setAttribute('data-webpify-comparison-stats', '');
  stats.style.cssText =
    'display:grid;grid-template-columns:1fr auto;gap:6px 10px;padding:12px;background:#f6f6f9;' +
    'border:1px solid #eaeaef;border-radius:4px;font-size:13px;';
  const addStat = (labelKey: string, attr: string) => {
    const k = doc.createElement('span');
    k.textContent = t(labelKey);
    k.style.cssText = 'color:#666687;';
    const v = doc.createElement('strong');
    v.setAttribute(attr, '');
    v.textContent = '—';
    v.style.cssText = 'text-align:right;';
    stats.append(k, v);
    return v;
  };
  const savingsVal = addStat('comparison.stats.savings', 'data-webpify-comparison-savings');
  const origSizeVal = addStat('comparison.stats.originalSize', 'data-webpify-comparison-original-size');
  const webpSizeVal = addStat('comparison.stats.webpSize', 'data-webpify-comparison-webp-size');
  const resolutionVal = addStat('comparison.stats.resolution', 'data-webpify-comparison-resolution');
  const modeVal = addStat('comparison.stats.mode', 'data-webpify-comparison-mode');
  sidebar.appendChild(stats);

  // Options panel (mirrors gear menu)
  const optsPanel = doc.createElement('div');
  optsPanel.setAttribute('data-webpify-comparison-options', '');
  optsPanel.style.cssText = 'display:flex;flex-direction:column;gap:10px;font-size:13px;';

  const optsHeading = doc.createElement('div');
  optsHeading.textContent = t('comparison.options.title');
  optsHeading.style.cssText = 'font-weight:700;font-size:13px;';
  optsPanel.appendChild(optsHeading);

  const qGroup = doc.createElement('label');
  qGroup.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-weight:600;';
  const qText = doc.createElement('span');
  qText.textContent = t('comparison.options.quality', { q: currentOptions.quality });
  const qInput = doc.createElement('input');
  qInput.type = 'range';
  qInput.min = '1';
  qInput.max = '100';
  qInput.value = String(currentOptions.quality);
  qInput.setAttribute('data-webpify-comparison-quality', '');
  qGroup.append(qText, qInput);
  optsPanel.appendChild(qGroup);

  const lGroup = doc.createElement('div');
  const lLabel = doc.createElement('label');
  lLabel.style.cssText = 'display:flex;align-items:center;gap:6px;font-weight:600;';
  const lInput = doc.createElement('input');
  lInput.type = 'checkbox';
  lInput.checked = currentOptions.lossless;
  lInput.setAttribute('data-webpify-comparison-lossless', '');
  lLabel.append(lInput, doc.createTextNode(t('comparison.options.lossless')));
  const lHint = doc.createElement('div');
  lHint.textContent = t('comparison.options.lossless.hint');
  lHint.style.cssText = 'color:#666687;font-size:11px;margin-top:2px;';
  lGroup.append(lLabel, lHint);
  optsPanel.appendChild(lGroup);

  const mGroup = doc.createElement('div');
  const mLabel = doc.createElement('label');
  mLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-weight:600;';
  mLabel.textContent = t('comparison.options.metadata');
  const mSelect = doc.createElement('select');
  mSelect.setAttribute('data-webpify-comparison-metadata', '');
  mSelect.style.cssText = 'padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px;background:#fff;';
  const optStrip = doc.createElement('option');
  optStrip.value = 'strip';
  optStrip.textContent = t('comparison.options.metadata.strip');
  const optIcc = doc.createElement('option');
  optIcc.value = 'keep-icc';
  optIcc.textContent = t('comparison.options.metadata.keepIcc');
  mSelect.append(optStrip, optIcc);
  mSelect.value = currentOptions.metadata;
  mLabel.appendChild(mSelect);
  const mHint = doc.createElement('div');
  mHint.textContent = t('comparison.options.metadata.hint');
  mHint.style.cssText = 'color:#666687;font-size:11px;margin-top:2px;';
  mGroup.append(mLabel, mHint);
  optsPanel.appendChild(mGroup);

  const dGroup = doc.createElement('div');
  const dTitle = doc.createElement('div');
  dTitle.textContent = t('comparison.options.maxDimensions');
  dTitle.style.cssText = 'font-weight:600;margin-bottom:4px;';
  const dRow = doc.createElement('div');
  dRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
  const mwInput = doc.createElement('input');
  mwInput.type = 'number';
  mwInput.min = '1';
  mwInput.step = '1';
  mwInput.placeholder = t('comparison.options.widthPlaceholder');
  mwInput.setAttribute('aria-label', t('comparison.options.maxWidth'));
  mwInput.setAttribute('data-webpify-comparison-max-width', '');
  mwInput.value = currentOptions.maxWidth === null ? '' : String(currentOptions.maxWidth);
  mwInput.style.cssText = 'width:100%;padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px;';
  const times = doc.createElement('span');
  times.textContent = '×';
  times.style.cssText = 'color:#666687;';
  const mhInput = doc.createElement('input');
  mhInput.type = 'number';
  mhInput.min = '1';
  mhInput.step = '1';
  mhInput.placeholder = t('comparison.options.heightPlaceholder');
  mhInput.setAttribute('aria-label', t('comparison.options.maxHeight'));
  mhInput.setAttribute('data-webpify-comparison-max-height', '');
  mhInput.value = currentOptions.maxHeight === null ? '' : String(currentOptions.maxHeight);
  mhInput.style.cssText = 'width:100%;padding:4px 6px;border:1px solid #dcdce4;border-radius:4px;font-size:13px;';
  dRow.append(mwInput, times, mhInput);
  const dHint = doc.createElement('div');
  dHint.textContent = t('comparison.options.maxDimensions.hint');
  dHint.style.cssText = 'color:#666687;font-size:11px;margin-top:2px;';
  dGroup.append(dTitle, dRow, dHint);
  optsPanel.appendChild(dGroup);

  sidebar.appendChild(optsPanel);

  // --- Rendering helpers -----------------------------------------------------
  const allImgs = [sliderOrigImg, sliderWebpImg, origPane.img, webpPane.img];

  const applySplit = () => {
    sliderWebpLayer.style.clipPath = `inset(0 0 0 ${splitPct}%)`;
  };

  const applyViewMode = () => {
    const isSlider = viewMode === 'slider';
    sliderTab.setAttribute('aria-selected', String(isSlider));
    sideTab.setAttribute('aria-selected', String(!isSlider));
    sliderTab.style.cssText =
      `padding:6px 12px;border-radius:4px;cursor:pointer;font-size:13px;font-weight:600;border:1px solid ${isSlider ? '#4945ff' : '#dcdce4'};` +
      `background:${isSlider ? '#4945ff' : '#fff'};color:${isSlider ? '#fff' : '#32324d'};`;
    sideTab.style.cssText =
      `padding:6px 12px;border-radius:4px;cursor:pointer;font-size:13px;font-weight:600;border:1px solid ${!isSlider ? '#4945ff' : '#dcdce4'};` +
      `background:${!isSlider ? '#4945ff' : '#fff'};color:${!isSlider ? '#fff' : '#32324d'};`;
    sliderView.hidden = !isSlider;
    sliderView.style.display = isSlider ? 'flex' : 'none';
    sideView.hidden = isSlider;
    sideView.style.display = isSlider ? 'none' : 'grid';
  };

  const applyZoom = () => {
    viewport.setAttribute('data-zoom', zoom);
    for (const level of ['fit', '100', '200'] as const) {
      const active = zoom === level;
      const btn = zoomBtns[level];
      btn.setAttribute('aria-pressed', String(active));
      btn.style.cssText =
        `padding:4px 10px;border-radius:4px;cursor:pointer;font-size:12px;font-weight:600;border:1px solid ${active ? '#4945ff' : '#dcdce4'};` +
        `background:${active ? '#f0f0ff' : '#fff'};color:${active ? '#4945ff' : '#32324d'};`;
    }
    for (const img of allImgs) {
      img.setAttribute('data-zoom', zoom);
      if (zoom === 'fit') {
        img.style.maxWidth = '100%';
        img.style.maxHeight = '100%';
        img.style.transform = 'none';
      } else if (zoom === '100') {
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
        img.style.transform = 'scale(1)';
      } else {
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
        img.style.transform = 'scale(2)';
      }
    }
  };

  const applyResult = (result: ComparisonPreviewResult) => {
    loadingEl.hidden = true;
    origSizeVal.textContent = formatBytes(result.originalBytes);
    modeVal.textContent =
      result.mode === 'lossless'
        ? t('comparison.mode.lossless')
        : t('comparison.mode.lossy', { quality: result.quality ?? currentOptions.quality });

    if (result.status === 'converted' && result.image && result.outputBytes !== null) {
      noticeEl.hidden = true;
      noticeEl.textContent = '';
      sliderWebpImg.src = result.image;
      webpPane.img.src = result.image;
      sliderWebpImg.hidden = false;
      sliderWebpImg.style.display = 'block';
      webpPane.img.hidden = false;
      webpPane.img.style.display = 'block';

      const pct = result.originalBytes > 0
        ? Math.round(((result.originalBytes - result.outputBytes) / result.originalBytes) * 100)
        : 0;
      savingsVal.textContent = pct >= 0 ? `-${pct}%` : `+${Math.abs(pct)}%`;
      webpSizeVal.textContent = formatBytes(result.outputBytes);
      resolutionVal.textContent = result.width && result.height ? `${result.width} × ${result.height}` : '—';
    } else {
      sliderWebpImg.removeAttribute('src');
      webpPane.img.removeAttribute('src');
      sliderWebpImg.hidden = true;
      sliderWebpImg.style.display = 'none';
      webpPane.img.hidden = true;
      webpPane.img.style.display = 'none';
      savingsVal.textContent = '—';
      webpSizeVal.textContent = '—';
      resolutionVal.textContent = '—';

      noticeEl.hidden = false;
      if (result.skipReason === 'larger') {
        noticeEl.textContent = t('comparison.notice.larger');
      } else if (result.skipReason === 'threshold') {
        noticeEl.textContent = t('comparison.notice.threshold');
      } else {
        noticeEl.textContent = t('comparison.notice.unsupported');
      }
    }
  };

  const requestPreview = () => {
    const mySeq = ++reqSeq;
    loadingEl.hidden = false;
    const snapshot = { ...currentOptions };
    props
      .renderPreview(snapshot)
      .then((res) => {
        if (closed || mySeq !== reqSeq) return;
        applyResult(res);
      })
      .catch(() => {
        if (closed || mySeq !== reqSeq) return;
        loadingEl.hidden = true;
        noticeEl.hidden = false;
        noticeEl.textContent = t('comparison.error');
      });
  };

  const handleOptionEdit = () => {
    const next = { ...currentOptions };
    props.onOptionsChange?.(next);
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      if (!closed) requestPreview();
    }, debounceMs);
  };

  // --- Events ----------------------------------------------------------------
  const close = () => {
    if (closed) return;
    closed = true;
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    win.removeEventListener('keydown', onKeyDown, true);
    backdrop.remove();
    props.onClose?.();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  win.addEventListener('keydown', onKeyDown, true);

  const stopOutside = (e: Event) => e.stopPropagation();
  backdrop.addEventListener('keydown', stopOutside);
  backdrop.addEventListener('pointerdown', stopOutside);
  backdrop.addEventListener('mousedown', stopOutside);
  backdrop.addEventListener('focusin', stopOutside);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  closeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    close();
  });

  sliderTab.addEventListener('click', () => {
    viewMode = 'slider';
    applyViewMode();
  });
  sideTab.addEventListener('click', () => {
    viewMode = 'side-by-side';
    applyViewMode();
  });
  for (const level of ['fit', '100', '200'] as const) {
    zoomBtns[level].addEventListener('click', () => {
      zoom = level;
      applyZoom();
    });
  }
  sliderControl.addEventListener('input', () => {
    splitPct = Math.min(100, Math.max(0, Number(sliderControl.value) || 0));
    applySplit();
  });

  qInput.addEventListener('input', () => {
    const q = Math.min(100, Math.max(1, Math.round(Number(qInput.value)) || currentOptions.quality));
    currentOptions.quality = q;
    qText.textContent = t('comparison.options.quality', { q });
    handleOptionEdit();
  });
  lInput.addEventListener('change', () => {
    currentOptions.lossless = lInput.checked;
    handleOptionEdit();
  });
  mSelect.addEventListener('change', () => {
    currentOptions.metadata = mSelect.value === 'keep-icc' ? 'keep-icc' : 'strip';
    handleOptionEdit();
  });
  mwInput.addEventListener('input', () => {
    currentOptions.maxWidth = parsePositiveIntOrNull(mwInput.value);
    handleOptionEdit();
  });
  mhInput.addEventListener('input', () => {
    currentOptions.maxHeight = parsePositiveIntOrNull(mhInput.value);
    handleOptionEdit();
  });

  applySplit();
  applyViewMode();
  applyZoom();
  doc.body.appendChild(backdrop);
  requestPreview();

  return { el: backdrop, close };
}
