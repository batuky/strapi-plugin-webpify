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
  NumberInput,
  SingleSelect,
  SingleSelectOption,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { CheckPagePermissions, useFetchClient, useNotification, useRBAC } from '@strapi/helper-plugin';
import { PERMISSIONS, getTrad } from '../pluginId';
import PairsView from '../components/PairsView';

interface Candidate {
  id: number;
  name: string;
  mime: string;
  size: number;
  folderPath: string;
}
interface Job {
  id: number;
  status: string;
  counts: { total: number; pending: number; done: number; skipped: number; failed: number };
}

const PAGE_SIZE = 20;

const Page = () => {
  const { formatMessage } = useIntl();
  const t = (id: string) => formatMessage({ id: getTrad(id) });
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
  const timer = useRef<ReturnType<typeof setTimeout>>();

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

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const poll = (id: number) => {
    timer.current = setTimeout(async () => {
      const res = await get(`/webpify/jobs/${id}`);
      setJob(res.data.data);
      if (['completed', 'cancelled'].includes(res.data.data.status)) load();
      else poll(id);
    }, 1000);
  };

  const start = async (body: Record<string, unknown>) => {
    try {
      const res = await post('/webpify/jobs', body);
      setSelected(new Set());
      setJob({ id: res.data.data.id, status: 'queued', counts: { total: 0, pending: 0, done: 0, skipped: 0, failed: 0 } });
      poll(res.data.data.id);
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('bulk.error'), defaultMessage: 'error' } });
    }
  };

  const running = !!job && !['completed', 'cancelled'].includes(job.status);
  const toggle = (id: number) => {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  };

  return (
    <Main>
      <HeaderLayout
        title={t('bulk.title')}
        subtitle={t('bulk.subtitle')}
        primaryAction={
          tab === 'candidates' &&
          allowedActions.canConvert && (
            <Flex gap={2}>
              <Button disabled={running || !selected.size} onClick={() => start({ fileIds: [...selected] })}>
                {t('bulk.convertSelected')}
              </Button>
              <Button variant="secondary" disabled={running || !total} onClick={() => start({ all: true, filters })}>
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
            <SingleSelect label={t('bulk.filter.type')} value={type} onChange={(v: string) => { setType(v); setPage(1); }}>
              <SingleSelectOption value="">{t('bulk.filter.any')}</SingleSelectOption>
              <SingleSelectOption value="png">PNG</SingleSelectOption>
              <SingleSelectOption value="jpg">JPG</SingleSelectOption>
            </SingleSelect>
            <NumberInput label={t('bulk.filter.folder')} value={folder} onValueChange={(v: number | undefined) => { setFolder(v); setPage(1); }} />
            <NumberInput label={t('bulk.filter.minSize')} value={minSize} onValueChange={(v: number | undefined) => { setMinSize(v); setPage(1); }} />
            <NumberInput label={t('bulk.filter.maxSize')} value={maxSize} onValueChange={(v: number | undefined) => { setMaxSize(v); setPage(1); }} />
          </Flex>

          {job && (
            <Box background="neutral0" hasRadius shadow="filterShadow" padding={4}>
              <Typography>
                {t(`bulk.status.${job.status}`)}: {job.counts.done + job.counts.skipped + job.counts.failed} / {job.counts.total} (
                {t('bulk.skipped')}: {job.counts.skipped}, {t('bulk.failed')}: {job.counts.failed})
              </Typography>
            </Box>
          )}

          <Table colCount={4} rowCount={rows.length}>
            <Thead>
              <Tr>
                <Th />
                <Th>{t('bulk.col.name')}</Th>
                <Th>{t('bulk.col.type')}</Th>
                <Th>{t('bulk.col.size')}</Th>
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
    </Main>
  );
};

const BulkPage = () => (
  <CheckPagePermissions permissions={PERMISSIONS.read}>
    <Page />
  </CheckPagePermissions>
);

export default BulkPage;
