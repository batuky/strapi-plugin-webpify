import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  Box,
  Button,
  Checkbox,
  ContentLayout,
  Flex,
  HeaderLayout,
  Main,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalLayout,
  NumberInput,
  SingleSelect,
  SingleSelectOption,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  ToggleInput,
  Tr,
  Typography,
} from '@strapi/design-system';
import { CheckPagePermissions, useFetchClient, useNotification, useRBAC } from '@strapi/helper-plugin';
import { PERMISSIONS, getTrad } from '../pluginId';
import PairsView from '../components/PairsView';
import {
  openComparisonDialog,
  type ComparisonDialogHandle,
  type ComparisonOptions,
  type ComparisonPreviewResult,
} from '../components/comparison-dialog';

interface Candidate {
  id: number;
  name: string;
  mime: string;
  size: number;
  url?: string;
  folderPath: string;
}

interface JobItem {
  fileId: number;
  fileName?: string | null;
  status: 'pending' | 'done' | 'skipped' | 'failed';
  reason: string | null;
}

interface Job {
  id: number;
  status: string;
  pauseReason?: 'user' | 'heap' | null;
  counts: { total: number; pending: number; done: number; skipped: number; failed: number };
  items: JobItem[];
}

type MetadataMode = 'strip' | 'keep-icc';

interface ConversionOptions {
  quality: number;
  lossless: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
}

const DEFAULT_CONVERSION_OPTIONS: ConversionOptions = {
  quality: 80,
  lossless: false,
  metadata: 'strip',
  maxWidth: null,
  maxHeight: null,
};

const PAGE_SIZE = 20;
const FINAL = ['completed', 'cancelled'];
const KNOWN_REASONS = new Set(['missing', 'larger', 'paired']);

const Page = () => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) => formatMessage({ id: getTrad(id) }, values);
  const toggleNotification = useNotification();
  const { get, post } = useFetchClient();
  const { allowedActions } = useRBAC({ convert: PERMISSIONS.convert });

  const [tab, setTab] = useState<'candidates' | 'pairs'>('candidates');
  const [type, setType] = useState<string>('');
  const [folder, setFolder] = useState<number | undefined>();
  const [minSize, setMinSize] = useState<number | undefined>();
  const [maxSize, setMaxSize] = useState<number | undefined>();
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Candidate[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [job, setJob] = useState<Job | null>(null);
  const [startTarget, setStartTarget] = useState<'selected' | 'all' | null>(null);
  const [starting, setStarting] = useState(false);
  const [optQuality, setOptQuality] = useState<number | undefined>(DEFAULT_CONVERSION_OPTIONS.quality);
  const [optLossless, setOptLossless] = useState<boolean>(DEFAULT_CONVERSION_OPTIONS.lossless);
  const [optMetadata, setOptMetadata] = useState<MetadataMode>(DEFAULT_CONVERSION_OPTIONS.metadata);
  const [optMaxWidth, setOptMaxWidth] = useState<number | undefined>(undefined);
  const [optMaxHeight, setOptMaxHeight] = useState<number | undefined>(undefined);
  const loadedDefaultsRef = useRef<ConversionOptions | null>(null);
  const editedFieldsRef = useRef<Set<keyof ConversionOptions>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout>>();
  /**
   * Conversion options edited in the Candidate Comparison dialog are retained
   * for the session so they pre-fill subsequent Comparison dialogs and the
   * Bulk conversion start dialog (overriding settings defaults until a job starts).
   */
  const triedOptionsRef = useRef<ConversionOptions | null>(null);
  const comparisonRef = useRef<ComparisonDialogHandle | null>(null);

  const filters = { type: type || undefined, folder, minSize, maxSize };

  const load = useCallback(async () => {
    try {
      const res = await get('/webpify/candidates', { params: { ...filters, page, pageSize: PAGE_SIZE } });
      setRows(res.data.data);
      setTotal(res.data.pagination.total);
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('bulk.error'), defaultMessage: 'error' } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, folder, minSize, maxSize, page]);

  const poll = useCallback(
    (id: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(async () => {
        try {
          const res = await get(`/webpify/jobs/${id}`);
          const next: Job = res.data.data;
          setJob(next);
          if (FINAL.includes(next.status)) load();
          else poll(id);
        } catch {
          // Stop polling on transient error; user can refresh.
        }
      }, 1000);
    },
    [get, load],
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await get('/webpify/jobs');
        const latest: Job | undefined = res.data?.data?.[0];
        if (active && latest && !FINAL.includes(latest.status)) {
          setJob(latest);
          poll(latest.id);
        }
      } catch {
        // Ignore if jobs endpoint is unavailable.
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer.current);
      comparisonRef.current?.close();
      comparisonRef.current = null;
    };
  }, [get, poll]);

  const fetchServerDefaults = async (): Promise<ConversionOptions | null> => {
    try {
      const res = await get('/webpify/upload-defaults');
      const base: Partial<ConversionOptions> | undefined = res.data?.data;
      if (!base || typeof base !== 'object') return null;
      return {
        quality: base.quality ?? DEFAULT_CONVERSION_OPTIONS.quality,
        lossless: base.lossless ?? DEFAULT_CONVERSION_OPTIONS.lossless,
        metadata: base.metadata ?? DEFAULT_CONVERSION_OPTIONS.metadata,
        maxWidth: base.maxWidth ?? DEFAULT_CONVERSION_OPTIONS.maxWidth,
        maxHeight: base.maxHeight ?? DEFAULT_CONVERSION_OPTIONS.maxHeight,
      };
    } catch {
      return null;
    }
  };

  const resolveInitialOptions = async (): Promise<ConversionOptions> => {
    if (triedOptionsRef.current) {
      return { ...triedOptionsRef.current };
    }
    return (await fetchServerDefaults()) ?? { ...DEFAULT_CONVERSION_OPTIONS };
  };

  const openComparison = async (candidate: Candidate) => {
    const initial = await resolveInitialOptions();
    comparisonRef.current?.close();
    comparisonRef.current = openComparisonDialog({
      fileName: candidate.name,
      originalUrl: candidate.url ?? '',
      options: initial,
      renderPreview: async (opts: ComparisonOptions): Promise<ComparisonPreviewResult> => {
        const res = await post('/webpify/preview', { fileId: candidate.id, ...opts });
        return res.data.data;
      },
      onOptionsChange: (opts) => {
        triedOptionsRef.current = { ...opts };
      },
      onClose: () => {
        comparisonRef.current = null;
      },
      t: (key, values) => {
        const mapped =
          key === 'comparison.notice.larger'
            ? 'comparison.bulk.notice.larger'
            : key === 'comparison.options.maxDimensions.hint'
              ? 'bulk.startDialog.maxDimensions.hint'
              : key;
        return t(mapped, values);
      },
    });
  };

  const openStartDialog = async (target: 'selected' | 'all') => {
    const loaded = await fetchServerDefaults();
    const initial = triedOptionsRef.current
      ? { ...triedOptionsRef.current }
      : (loaded ?? { ...DEFAULT_CONVERSION_OPTIONS });
    loadedDefaultsRef.current = loaded;
    const preEdited = new Set<keyof ConversionOptions>();
    if (!loaded && triedOptionsRef.current) {
      for (const key of ['quality', 'lossless', 'metadata', 'maxWidth', 'maxHeight'] as const) {
        if (triedOptionsRef.current[key] !== DEFAULT_CONVERSION_OPTIONS[key]) preEdited.add(key);
      }
    }
    editedFieldsRef.current = preEdited;
    setOptQuality(initial.quality);
    setOptLossless(initial.lossless);
    setOptMetadata(initial.metadata);
    setOptMaxWidth(initial.maxWidth ?? undefined);
    setOptMaxHeight(initial.maxHeight ?? undefined);
    setStartTarget(target);
  };

  const confirmStart = async () => {
    if (!startTarget) return;
    setStarting(true);
    try {
      const currentMaxWidth = optMaxWidth ?? null;
      const currentMaxHeight = optMaxHeight ?? null;
      const changed: Partial<ConversionOptions> = {};
      const defaults = loadedDefaultsRef.current;
      if (defaults) {
        if (optQuality !== undefined && optQuality !== defaults.quality) changed.quality = optQuality;
        if (optLossless !== defaults.lossless) changed.lossless = optLossless;
        if (optMetadata !== defaults.metadata) changed.metadata = optMetadata;
        if (currentMaxWidth !== defaults.maxWidth) changed.maxWidth = currentMaxWidth;
        if (currentMaxHeight !== defaults.maxHeight) changed.maxHeight = currentMaxHeight;
      } else {
        const edited = editedFieldsRef.current;
        if (edited.has('quality') && optQuality !== undefined) changed.quality = optQuality;
        if (edited.has('lossless')) changed.lossless = optLossless;
        if (edited.has('metadata')) changed.metadata = optMetadata;
        if (edited.has('maxWidth')) changed.maxWidth = currentMaxWidth;
        if (edited.has('maxHeight')) changed.maxHeight = currentMaxHeight;
      }
      const hasOptions = Object.keys(changed).length > 0;
      const body: Record<string, unknown> =
        startTarget === 'all' ? { all: true, filters } : { fileIds: [...selected] };
      if (hasOptions) body.options = changed;
      await start(body);
      setStartTarget(null);
    } finally {
      setStarting(false);
    }
  };

  const start = async (body: Record<string, unknown>) => {
    try {
      const res = await post('/webpify/jobs', body);
      triedOptionsRef.current = null;
      setSelected(new Set());
      const createdId: number = res.data.data.id;
      setJob({
        id: createdId,
        status: 'queued',
        pauseReason: null,
        counts: { total: 0, pending: 0, done: 0, skipped: 0, failed: 0 },
        items: [],
      });
      poll(createdId);
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('bulk.error'), defaultMessage: 'error' } });
    }
  };

  const control = async (action: 'pause' | 'resume' | 'cancel') => {
    if (!job) return;
    try {
      const res = await post(`/webpify/jobs/${job.id}/${action}`);
      const next: Job = res.data.data;
      setJob(next);
      if (FINAL.includes(next.status)) {
        clearTimeout(timer.current);
        load();
      } else {
        poll(next.id);
      }
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('bulk.error'), defaultMessage: 'error' } });
    }
  };

  const running = !!job && !FINAL.includes(job.status);
  const toggle = (id: number) => {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  };

  const formatReason = (reason: string | null) => {
    if (!reason) return '';
    return KNOWN_REASONS.has(reason) ? t(`bulk.reason.${reason}`) : reason;
  };

  const processed = job ? job.counts.done + job.counts.skipped + job.counts.failed : 0;
  const issueItems = job ? (job.items ?? []).filter((i) => i.status === 'failed' || i.status === 'skipped') : [];

  return (
    <Main>
      <HeaderLayout
        title={t('bulk.title')}
        subtitle={t('bulk.subtitle')}
        primaryAction={
          tab === 'candidates' &&
          allowedActions.canConvert && (
            <Flex gap={2}>
              <Button disabled={running || !selected.size} onClick={() => openStartDialog('selected')}>
                {t('bulk.convertSelected')}
              </Button>
              <Button variant="secondary" disabled={running || !total} onClick={() => openStartDialog('all')}>
                {t('bulk.convertAll')}
              </Button>
            </Flex>
          )
        }
      />
      <ContentLayout>
        <Flex direction="column" alignItems="stretch" gap={4}>
          <Flex gap={2}>
            <Button
              variant={tab === 'candidates' ? 'default' : 'tertiary'}
              onClick={() => setTab('candidates')}
            >
              {t('bulk.tab.candidates')}
            </Button>
            <Button
              variant={tab === 'pairs' ? 'default' : 'tertiary'}
              onClick={() => setTab('pairs')}
            >
              {t('bulk.tab.pairs')}
            </Button>
          </Flex>

          {tab === 'pairs' ? (
            <PairsView />
          ) : (
            <>
              <Flex gap={4} alignItems="flex-end">
                <SingleSelect
                  label={t('bulk.filter.type')}
                  value={type}
                  onChange={(v: string) => {
                    setType(v);
                    setPage(1);
                  }}
                >
              <SingleSelectOption value="">{t('bulk.filter.any')}</SingleSelectOption>
              <SingleSelectOption value="png">PNG</SingleSelectOption>
              <SingleSelectOption value="jpg">JPG</SingleSelectOption>
            </SingleSelect>
            <NumberInput
              label={t('bulk.filter.folder')}
              value={folder}
              onValueChange={(v: number | undefined) => {
                setFolder(v);
                setPage(1);
              }}
            />
            <NumberInput
              label={t('bulk.filter.minSize')}
              value={minSize}
              onValueChange={(v: number | undefined) => {
                setMinSize(v);
                setPage(1);
              }}
            />
            <NumberInput
              label={t('bulk.filter.maxSize')}
              value={maxSize}
              onValueChange={(v: number | undefined) => {
                setMaxSize(v);
                setPage(1);
              }}
            />
          </Flex>

          {job && (
            <Box background="neutral0" hasRadius shadow="filterShadow" padding={4}>
              <Flex direction="column" alignItems="stretch" gap={3}>
                <Flex justifyContent="space-between" alignItems="center" wrap="wrap" gap={2}>
                  <Flex direction="column" alignItems="flex-start" gap={1}>
                    <Typography fontWeight="bold">
                      {t(`bulk.status.${job.status}`)}
                      {job.status === 'paused' && job.pauseReason ? ` — ${t(`bulk.pauseReason.${job.pauseReason}`)}` : ''}
                    </Typography>
                    <Typography variant="pi" textColor="neutral600">
                      {t('bulk.processed')}: {processed} / {job.counts.total} · {t('bulk.remaining')}: {job.counts.pending} ·{' '}
                      {t('bulk.skipped')}: {job.counts.skipped} · {t('bulk.failed')}: {job.counts.failed}
                    </Typography>
                  </Flex>
                  {allowedActions.canConvert && running && (
                    <Flex gap={2}>
                      {job.status === 'paused' ? (
                        <Button variant="secondary" onClick={() => control('resume')}>
                          {t('bulk.resume')}
                        </Button>
                      ) : (
                        <Button variant="secondary" onClick={() => control('pause')}>
                          {t('bulk.pause')}
                        </Button>
                      )}
                      <Button variant="danger-light" onClick={() => control('cancel')}>
                        {t('bulk.cancel')}
                      </Button>
                    </Flex>
                  )}
                </Flex>

                {issueItems.length > 0 && (
                  <Box paddingTop={2}>
                    <Typography variant="sigma" textColor="neutral600">
                      {t('bulk.issues')}
                    </Typography>
                    <Flex direction="column" alignItems="flex-start" gap={1} paddingTop={1}>
                      {issueItems.map((item) => (
                        <Typography key={item.fileId} variant="pi" textColor={item.status === 'failed' ? 'danger600' : 'neutral700'}>
                          {item.fileName ?? `#${item.fileId}`} ({t(`bulk.${item.status}`)}): {formatReason(item.reason)}
                        </Typography>
                      ))}
                    </Flex>
                  </Box>
                )}
              </Flex>
            </Box>
          )}

          <Table colCount={5} rowCount={rows.length}>
            <Thead>
              <Tr>
                <Th />
                <Th>{t('bulk.col.name')}</Th>
                <Th>{t('bulk.col.type')}</Th>
                <Th>{t('bulk.col.size')}</Th>
                <Th>{t('bulk.col.actions')}</Th>
              </Tr>
            </Thead>
            <Tbody>
              {rows.map((f) => (
                <Tr key={f.id}>
                  <Td>
                    <Checkbox aria-label={f.name} checked={selected.has(f.id)} onValueChange={() => toggle(f.id)} />
                  </Td>
                  <Td>{f.name}</Td>
                  <Td>{f.mime}</Td>
                  <Td>{f.size} kB</Td>
                  <Td>
                    <Button variant="tertiary" onClick={() => void openComparison(f)}>
                      {t('comparison.open')}
                    </Button>
                  </Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
          <Flex gap={2} justifyContent="space-between">
            <Typography>{total}</Typography>
            <Flex gap={2}>
              <Button variant="tertiary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                {t('bulk.prev')}
              </Button>
              <Button variant="tertiary" disabled={page * PAGE_SIZE >= total} onClick={() => setPage(page + 1)}>
                {t('bulk.next')}
              </Button>
            </Flex>
          </Flex>
            </>
          )}
        </Flex>
      </ContentLayout>

      {startTarget && (
        <ModalLayout onClose={() => setStartTarget(null)} labelledBy="webpify-start-modal-title">
          <ModalHeader>
            <Typography fontWeight="bold" id="webpify-start-modal-title">
              {t('bulk.startDialog.title')}
            </Typography>
          </ModalHeader>
          <ModalBody>
            <Flex direction="column" alignItems="stretch" gap={4}>
              <Typography>
                {startTarget === 'all'
                  ? t('bulk.startDialog.descriptionAll', { count: total })
                  : t('bulk.startDialog.description', { count: selected.size })}
              </Typography>
              <NumberInput
                name="bulkQuality"
                label={t('settings.quality.label')}
                hint={t('settings.quality.hint')}
                value={optQuality}
                onValueChange={(v: number | undefined) => {
                  editedFieldsRef.current.add('quality');
                  setOptQuality(v);
                }}
              />
              <ToggleInput
                name="bulkLossless"
                label={t('settings.lossless.label')}
                hint={t('settings.lossless.hint')}
                onLabel={t('settings.on')}
                offLabel={t('settings.off')}
                checked={optLossless}
                onChange={(e: any) => {
                  editedFieldsRef.current.add('lossless');
                  setOptLossless(e.target.checked);
                }}
              />
              <SingleSelect
                name="bulkMetadata"
                label={t('settings.metadata.label')}
                hint={t('settings.metadata.hint')}
                value={optMetadata}
                onChange={(v: string) => {
                  editedFieldsRef.current.add('metadata');
                  setOptMetadata(v as MetadataMode);
                }}
              >
                <SingleSelectOption value="strip">{t('settings.metadata.strip')}</SingleSelectOption>
                <SingleSelectOption value="keep-icc">{t('settings.metadata.keepIcc')}</SingleSelectOption>
              </SingleSelect>
              <Flex direction="column" alignItems="stretch" gap={2}>
                <Flex gap={4}>
                  <Box flex="1">
                    <NumberInput
                      name="bulkMaxWidth"
                      label={t('settings.maxWidth.label')}
                      value={optMaxWidth}
                      onValueChange={(v: number | undefined) => {
                        editedFieldsRef.current.add('maxWidth');
                        setOptMaxWidth(v);
                      }}
                    />
                  </Box>
                  <Box flex="1">
                    <NumberInput
                      name="bulkMaxHeight"
                      label={t('settings.maxHeight.label')}
                      value={optMaxHeight}
                      onValueChange={(v: number | undefined) => {
                        editedFieldsRef.current.add('maxHeight');
                        setOptMaxHeight(v);
                      }}
                    />
                  </Box>
                </Flex>
                <Typography variant="pi" textColor="neutral600">
                  {t('bulk.startDialog.maxDimensions.hint')}
                </Typography>
              </Flex>
            </Flex>
          </ModalBody>
          <ModalFooter
            startActions={
              <Button variant="tertiary" disabled={starting} onClick={() => setStartTarget(null)}>
                {t('bulk.startDialog.cancel')}
              </Button>
            }
            endActions={
              <Button disabled={starting} loading={starting} onClick={confirmStart}>
                {t('bulk.startDialog.confirm')}
              </Button>
            }
          />
        </ModalLayout>
      )}
    </Main>
  );
};

const BulkPage = () => (
  <CheckPagePermissions permissions={PERMISSIONS.read}>
    <Page />
  </CheckPagePermissions>
);

export default BulkPage;
