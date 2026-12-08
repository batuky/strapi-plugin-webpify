import { useCallback, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { Box, Button, Checkbox, Flex, NumberInput, SingleSelect, SingleSelectOption, Table, Tbody, Td, Th, Thead, Tr, Typography } from '@strapi/design-system';
import { getTranslation } from '../pluginId';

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
  counts: { total: number; pending: number; done: number; skipped: number; failed: number };
  items: Array<{ fileId: number; status: string; reason?: string }>;
}

export interface BulkApi {
  candidates(query: CandidateQuery): Promise<{
    data: Candidate[];
    meta: { pagination: { page: number; pageCount: number; total: number } };
  }>;
  start(body: { fileIds?: number[]; all?: boolean; filter?: Omit<CandidateQuery, 'page' | 'pageSize'> }): Promise<JobView>;
  job(id: number): Promise<JobView>;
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

  const follow = (id: number) => {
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
    void tick();
  };

  const start = async () => {
    try {
      const view = await api.start(allMatching ? { all: true, filter } : { fileIds: [...selected] });
      setJob(view);
      setSelected(new Set());
      setAllMatching(false);
      follow(view.id);
    } catch {
      setError(true);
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

      {job && (
        <Box background="neutral100" padding={4} hasRadius>
          <Typography>
            {t('bulk.progress', {
              status: t(`bulk.status.${job.status}`),
              done: job.counts.done,
              skipped: job.counts.skipped,
              failed: job.counts.failed,
              total: job.counts.total,
            })}
          </Typography>
        </Box>
      )}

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
          <Button disabled={!canConvert || running || count === 0} onClick={() => void start()}>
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
    </Flex>
  );
}
