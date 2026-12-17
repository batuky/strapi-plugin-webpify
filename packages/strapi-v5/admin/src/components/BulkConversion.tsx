import { useCallback, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  Box,
  Button,
  Checkbox,
  Dialog,
  Field,
  Flex,
  NumberInput,
  SingleSelect,
  SingleSelectOption,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Toggle,
  Tr,
  Typography,
} from '@strapi/design-system';
import { getTranslation } from '../pluginId';
import type { MetadataMode } from './SettingsForm';

export interface BulkConversionOptions {
  quality: number;
  lossless: boolean;
  metadata: MetadataMode;
  maxWidth: number | null;
  maxHeight: number | null;
}

const DEFAULT_CONVERSION_OPTIONS: BulkConversionOptions = {
  quality: 80,
  lossless: false,
  metadata: 'strip',
  maxWidth: null,
  maxHeight: null,
};

export interface Candidate {
  id: number;
  name: string;
  mime: string;
  size: number;
  url: string;
}

export interface CandidateQuery {
  page: number;
  pageSize: number;
  folder?: number;
  mime?: string;
  minSize?: number;
  maxSize?: number;
}

export interface JobView {
  id: number;
  status: string;
  pauseReason?: 'user' | 'heap' | null;
  counts: { total: number; pending: number; done: number; skipped: number; failed: number };
  items: Array<{ fileId: number; fileName?: string; status: string; reason?: string }>;
}

export interface BulkApi {
  candidates(query: CandidateQuery): Promise<{
    data: Candidate[];
    meta: { pagination: { page: number; pageCount: number; total: number } };
  }>;
  jobs?(): Promise<JobView[]>;
  defaults?(): Promise<Partial<BulkConversionOptions>>;
  start(body: {
    fileIds?: number[];
    all?: boolean;
    filter?: Omit<CandidateQuery, 'page' | 'pageSize'>;
    options?: BulkConversionOptions;
  }): Promise<JobView>;
  job(id: number): Promise<JobView>;
  pause(id: number): Promise<JobView>;
  resume(id: number): Promise<JobView>;
  cancel(id: number): Promise<JobView>;
}

interface Props {
  api: BulkApi;
  /** Whether the user may start jobs (`plugin::webpify.convert`). */
  canConvert?: boolean;
  pollMs?: number;
}

const PAGE_SIZE = 25;

export function BulkConversion({ api, canConvert = true, pollMs = 1000 }: Props) {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, unknown>) => formatMessage({ id: getTranslation(id) }, values as never);

  const [folder, setFolder] = useState<number | undefined>();
  const [mime, setMime] = useState<string>('');
  const [minSize, setMinSize] = useState<number | undefined>();
  const [maxSize, setMaxSize] = useState<number | undefined>();
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Candidate[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageCount: 1, total: 0 });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [job, setJob] = useState<JobView | null>(null);
  const [error, setError] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [optQuality, setOptQuality] = useState<number | undefined>(DEFAULT_CONVERSION_OPTIONS.quality);
  const [optLossless, setOptLossless] = useState<boolean>(DEFAULT_CONVERSION_OPTIONS.lossless);
  const [optMetadata, setOptMetadata] = useState<MetadataMode>(DEFAULT_CONVERSION_OPTIONS.metadata);
  const [optMaxWidth, setOptMaxWidth] = useState<number | undefined>(undefined);
  const [optMaxHeight, setOptMaxHeight] = useState<number | undefined>(undefined);
  const [fallbackQuality, setFallbackQuality] = useState<number>(DEFAULT_CONVERSION_OPTIONS.quality);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const filter = { folder, mime: mime || undefined, minSize, maxSize };

  const load = useCallback(async () => {
    try {
      const res = await api.candidates({ page, pageSize: PAGE_SIZE, ...filter });
      setRows(res.data);
      setPagination(res.meta.pagination);
      setError(false);
    } catch {
      setError(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, page, folder, mime, minSize, maxSize]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!api.jobs) return;
    let active = true;
    (async () => {
      try {
        const list = await api.jobs!();
        const latest = list?.[0];
        if (active && latest && latest.status !== 'completed' && latest.status !== 'cancelled') {
          setJob(latest);
          follow(latest.id, false);
        }
      } catch {
        // Ignore if jobs endpoint is unavailable on mount.
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const follow = (id: number, immediate = true) => {
    clearTimeout(timer.current);
    const tick = async () => {
      try {
        const view = await api.job(id);
        setJob(view);
        if (view.status === 'completed' || view.status === 'cancelled') {
          void load();
          return;
        }
      } catch {
        setError(true);
        return;
      }
      timer.current = setTimeout(tick, pollMs);
    };
    if (immediate) void tick();
    else timer.current = setTimeout(tick, pollMs);
  };

  const control = async (action: 'pause' | 'resume' | 'cancel') => {
    if (!job) return;
    clearTimeout(timer.current);
    try {
      const view = await api[action](job.id);
      setJob(view);
      setError(false);
      if (view.status === 'completed' || view.status === 'cancelled') {
        void load();
      } else {
        follow(view.id, false);
      }
    } catch {
      setError(true);
    }
  };

  const openStartDialog = async () => {
    let base: Partial<BulkConversionOptions> = {};
    if (api.defaults) {
      try {
        base = (await api.defaults()) ?? {};
      } catch {
        base = {};
      }
    }
    const q = base.quality ?? DEFAULT_CONVERSION_OPTIONS.quality;
    setFallbackQuality(q);
    setOptQuality(q);
    setOptLossless(base.lossless ?? DEFAULT_CONVERSION_OPTIONS.lossless);
    setOptMetadata(base.metadata ?? DEFAULT_CONVERSION_OPTIONS.metadata);
    setOptMaxWidth(base.maxWidth ?? undefined);
    setOptMaxHeight(base.maxHeight ?? undefined);
    setStartOpen(true);
  };

  const confirmStart = async () => {
    setStarting(true);
    try {
      const options: BulkConversionOptions = {
        quality: optQuality ?? fallbackQuality,
        lossless: optLossless,
        metadata: optMetadata,
        maxWidth: optMaxWidth ?? null,
        maxHeight: optMaxHeight ?? null,
      };
      const payload = allMatching ? { all: true, filter, options } : { fileIds: [...selected], options };
      const view = await api.start(payload);
      setStartOpen(false);
      setJob(view);
      setSelected(new Set());
      setAllMatching(false);
      follow(view.id);
    } catch {
      setError(true);
      setStartOpen(false);
    } finally {
      setStarting(false);
    }
  };

  const toggle = (id: number) => {
    setAllMatching(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const count = allMatching ? pagination.total : selected.size;
  const running = job !== null && job.status !== 'completed' && job.status !== 'cancelled';

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Flex gap={4} alignItems="flex-end" wrap="wrap">
        <SingleSelect
          aria-label={t('bulk.filter.type')}
          placeholder={t('bulk.filter.type')}
          value={mime}
          onChange={(v: string | number) => {
            setPage(1);
            setMime(String(v));
          }}
        >
          <SingleSelectOption value="">{t('bulk.filter.anyType')}</SingleSelectOption>
          <SingleSelectOption value="image/png">PNG</SingleSelectOption>
          <SingleSelectOption value="image/jpeg">JPEG</SingleSelectOption>
        </SingleSelect>
        <NumberInput
          aria-label={t('bulk.filter.folder')}
          placeholder={t('bulk.filter.folder')}
          value={folder}
          onValueChange={(v: number | undefined) => {
            setPage(1);
            setFolder(v);
          }}
        />
        <NumberInput
          aria-label={t('bulk.filter.minSize')}
          placeholder={t('bulk.filter.minSize')}
          value={minSize}
          onValueChange={(v: number | undefined) => {
            setPage(1);
            setMinSize(v);
          }}
        />
        <NumberInput
          aria-label={t('bulk.filter.maxSize')}
          placeholder={t('bulk.filter.maxSize')}
          value={maxSize}
          onValueChange={(v: number | undefined) => {
            setPage(1);
            setMaxSize(v);
          }}
        />
      </Flex>

      {error && <Typography textColor="danger600">{t('bulk.error')}</Typography>}

      {job && (() => {
        const statusLabel =
          job.status === 'paused' && job.pauseReason === 'heap'
            ? t('bulk.status.paused.heap')
            : t(`bulk.status.${job.status}`);
        const failedItems = job.items.filter((i) => i.status === 'failed');
        return (
          <Box background="neutral100" padding={4} hasRadius>
            <Flex direction="column" alignItems="stretch" gap={3}>
              <Flex justifyContent="space-between" alignItems="center" wrap="wrap" gap={2}>
                <Typography>
                  {t('bulk.progress', {
                    status: statusLabel,
                    done: job.counts.done,
                    pending: job.counts.pending,
                    skipped: job.counts.skipped,
                    failed: job.counts.failed,
                    total: job.counts.total,
                  })}
                </Typography>
                {running && canConvert && (
                  <Flex gap={2}>
                    {job.status === 'paused' ? (
                      <Button variant="secondary" onClick={() => void control('resume')}>
                        {t('bulk.action.resume')}
                      </Button>
                    ) : (
                      <Button variant="secondary" onClick={() => void control('pause')}>
                        {t('bulk.action.pause')}
                      </Button>
                    )}
                    <Button variant="danger-light" onClick={() => void control('cancel')}>
                      {t('bulk.action.cancel')}
                    </Button>
                  </Flex>
                )}
              </Flex>
              {failedItems.length > 0 && (
                <Flex direction="column" alignItems="stretch" gap={1}>
                  <Typography fontWeight="bold" textColor="danger600">
                    {t('bulk.failedItems')}
                  </Typography>
                  {failedItems.map((item) => (
                    <Typography key={item.fileId} textColor="danger600">
                      {item.fileName ?? `#${item.fileId}`}: {item.reason ?? t('bulk.unknownReason')}
                    </Typography>
                  ))}
                </Flex>
              )}
            </Flex>
          </Box>
        );
      })()}

      <Flex justifyContent="space-between" alignItems="center">
        <Typography>{t('bulk.selected', { count, total: pagination.total })}</Typography>
        <Flex gap={2}>
          <Button
            variant="tertiary"
            disabled={pagination.total === 0}
            onClick={() => {
              setSelected(new Set());
              setAllMatching(true);
            }}
          >
            {t('bulk.selectAll', { total: pagination.total })}
          </Button>
          <Button disabled={!canConvert || running || count === 0} onClick={() => void openStartDialog()}>
            {t('bulk.start')}
          </Button>
        </Flex>
      </Flex>

      {rows.length === 0 && !error ? (
        <Typography>{t('bulk.empty')}</Typography>
      ) : (
        <Table colCount={4} rowCount={rows.length}>
          <Thead>
            <Tr>
              <Th>
                <Checkbox
                  aria-label={t('bulk.selectPage')}
                  checked={allMatching || allOnPage}
                  onCheckedChange={(on: boolean | 'indeterminate') => {
                    setAllMatching(false);
                    setSelected(on === true ? new Set(rows.map((r) => r.id)) : new Set());
                  }}
                />
              </Th>
              <Th>{t('bulk.col.name')}</Th>
              <Th>{t('bulk.col.type')}</Th>
              <Th>{t('bulk.col.size')}</Th>
            </Tr>
          </Thead>
          <Tbody>
            {rows.map((r) => (
              <Tr key={r.id}>
                <Td>
                  <Checkbox
                    aria-label={r.name}
                    checked={allMatching || selected.has(r.id)}
                    onCheckedChange={() => toggle(r.id)}
                  />
                </Td>
                <Td>{r.name}</Td>
                <Td>{r.mime}</Td>
                <Td>{r.size} KB</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}

      <Flex justifyContent="center" gap={2} alignItems="center">
        <Button variant="tertiary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
          {t('bulk.prev')}
        </Button>
        <Typography>{t('bulk.page', { page: pagination.page, pages: pagination.pageCount })}</Typography>
        <Button variant="tertiary" disabled={page >= pagination.pageCount} onClick={() => setPage(page + 1)}>
          {t('bulk.next')}
        </Button>
      </Flex>

      <Dialog.Root open={startOpen} onOpenChange={setStartOpen}>
        <Dialog.Content>
          <Dialog.Header>{t('bulk.startDialog.title')}</Dialog.Header>
          <Dialog.Body>
            <Flex direction="column" alignItems="stretch" gap={4}>
              <Dialog.Description>{t('bulk.startDialog.description', { count })}</Dialog.Description>
              <Field.Root name="bulkQuality" hint={t('settings.quality.hint')}>
                <Field.Label>{t('settings.quality')}</Field.Label>
                <NumberInput value={optQuality} onValueChange={setOptQuality} />
                <Field.Hint />
              </Field.Root>
              <Field.Root name="bulkLossless" hint={t('settings.lossless.hint')}>
                <Field.Label>{t('settings.lossless')}</Field.Label>
                <Toggle checked={optLossless} onChange={(e: any) => setOptLossless(e.target.checked)} />
                <Field.Hint />
              </Field.Root>
              <Field.Root name="bulkMetadata" hint={t('settings.metadata.hint')}>
                <Field.Label>{t('settings.metadata')}</Field.Label>
                <SingleSelect
                  value={optMetadata}
                  onChange={(v: string | number) => setOptMetadata(String(v) as MetadataMode)}
                >
                  <SingleSelectOption value="strip">{t('settings.metadata.strip')}</SingleSelectOption>
                  <SingleSelectOption value="keep-icc">{t('settings.metadata.keepIcc')}</SingleSelectOption>
                </SingleSelect>
                <Field.Hint />
              </Field.Root>
              <Flex direction="column" alignItems="stretch" gap={2}>
                <Flex gap={4}>
                  <Box flex="1">
                    <Field.Root name="bulkMaxWidth">
                      <Field.Label>{t('settings.maxWidth')}</Field.Label>
                      <NumberInput value={optMaxWidth} onValueChange={setOptMaxWidth} />
                    </Field.Root>
                  </Box>
                  <Box flex="1">
                    <Field.Root name="bulkMaxHeight">
                      <Field.Label>{t('settings.maxHeight')}</Field.Label>
                      <NumberInput value={optMaxHeight} onValueChange={setOptMaxHeight} />
                    </Field.Root>
                  </Box>
                </Flex>
                <Typography variant="pi" textColor="neutral600">
                  {t('bulk.startDialog.maxDimensions.hint')}
                </Typography>
              </Flex>
            </Flex>
          </Dialog.Body>
          <Dialog.Footer>
            <Dialog.Cancel>
              <Button variant="tertiary" disabled={starting} onClick={() => setStartOpen(false)}>
                {t('bulk.startDialog.cancel')}
              </Button>
            </Dialog.Cancel>
            <Dialog.Action>
              <Button disabled={starting} loading={starting} onClick={() => void confirmStart()}>
                {t('bulk.startDialog.confirm')}
              </Button>
            </Dialog.Action>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
    </Flex>
  );
}
