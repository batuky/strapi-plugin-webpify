import { useCallback, useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  Badge,
  Box,
  Button,
  Checkbox,
  Dialog,
  Flex,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { getTranslation } from '../pluginId';

export interface PairFile {
  id: number;
  name: string;
  mime: string;
  size: number;
  url: string;
  usageCount: number;
}

export interface PairItem {
  id: number;
  original: PairFile;
  webp: PairFile;
  originalStillInUse: boolean;
  deleteWarning: string | null;
}

export interface PairsApi {
  list(query: { page: number; pageSize: number }): Promise<{
    data: PairItem[];
    meta: { pagination: { page: number; pageCount: number; total: number } };
  }>;
  deleteFiles(fileIds: number[]): Promise<void>;
  revert(pairId: number): Promise<void>;
  remigrate(pairId: number): Promise<void>;
}

interface Props {
  api: PairsApi;
  /** Whether the user may revert or re-migrate (`plugin::webpify.convert`). */
  canConvert?: boolean;
  /** Whether the user may delete Pair files (`plugin::webpify.delete`). */
  canDelete?: boolean;
}

const PAGE_SIZE = 25;

export function PairsView({ api, canConvert = true, canDelete = true }: Props) {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, unknown>) =>
    formatMessage({ id: getTranslation(id) }, values as never);

  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<PairItem[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageCount: 1, total: 0 });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.list({ page, pageSize: PAGE_SIZE });
      setRows(res.data);
      setPagination(res.meta.pagination);
      setError(false);
    } catch {
      setError(true);
    }
  }, [api, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (fileId: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const selectedEntries = rows.flatMap((pair) => {
    const list: Array<{ pair: PairItem; side: 'original' | 'webp'; file: PairFile }> = [];
    if (selected.has(pair.original.id)) list.push({ pair, side: 'original', file: pair.original });
    if (selected.has(pair.webp.id)) list.push({ pair, side: 'webp', file: pair.webp });
    return list;
  });

  const deletingOriginal = selectedEntries.some((e) => e.side === 'original');
  const deleteWarnings = [
    ...new Set(
      selectedEntries
        .map((e) => e.pair.deleteWarning)
        .filter((w): w is string => typeof w === 'string' && w.trim().length > 0),
    ),
  ];

  const handleConfirmDelete = async () => {
    setBusy(true);
    try {
      await api.deleteFiles([...selected]);
      setSelected(new Set());
      setConfirmOpen(false);
      await load();
    } catch {
      setError(true);
      setConfirmOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const handleRevert = async (pairId: number) => {
    setBusy(true);
    try {
      await api.revert(pairId);
      setSelected(new Set());
      await load();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const handleRemigrate = async (pairId: number) => {
    setBusy(true);
    try {
      await api.remigrate(pairId);
      await load();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      {error && <Typography textColor="danger600">{t('pairs.error')}</Typography>}

      <Flex justifyContent="flex-end" alignItems="center">
        <Button
          variant="danger"
          disabled={!canDelete || busy || selected.size === 0}
          onClick={() => setConfirmOpen(true)}
        >
          {t('pairs.deleteSelected', { count: selected.size })}
        </Button>
      </Flex>

      {rows.length === 0 && !error ? (
        <Typography>{t('pairs.empty')}</Typography>
      ) : (
        <Table colCount={3} rowCount={rows.length}>
          <Thead>
            <Tr>
              <Th>{t('pairs.col.original')}</Th>
              <Th>{t('pairs.col.webp')}</Th>
              <Th>{t('pairs.col.actions')}</Th>
            </Tr>
          </Thead>
          <Tbody>
            {rows.map((pair) => (
              <Tr key={pair.id}>
                <Td>
                  <Flex gap={3} alignItems="center">
                    <Checkbox
                      aria-label={pair.original.name}
                      checked={selected.has(pair.original.id)}
                      disabled={!canDelete || pair.original.usageCount > 0}
                      onCheckedChange={() => toggle(pair.original.id)}
                    />
                    <Flex direction="column" alignItems="flex-start" gap={1}>
                      <Typography fontWeight="bold">{pair.original.name}</Typography>
                      <Flex gap={2} alignItems="center">
                        <Typography variant="pi" textColor="neutral600">
                          {pair.original.size} KB
                        </Typography>
                        <Typography variant="pi" textColor="neutral600">
                          {t('pairs.usage', { count: pair.original.usageCount })}
                        </Typography>
                        {(pair.originalStillInUse || pair.original.usageCount > 0) && (
                          <Badge>{t('pairs.stillInUse')}</Badge>
                        )}
                      </Flex>
                    </Flex>
                  </Flex>
                </Td>
                <Td>
                  <Flex gap={3} alignItems="center">
                    <Checkbox
                      aria-label={pair.webp.name}
                      checked={selected.has(pair.webp.id)}
                      disabled={!canDelete || pair.webp.usageCount > 0}
                      onCheckedChange={() => toggle(pair.webp.id)}
                    />
                    <Flex direction="column" alignItems="flex-start" gap={1}>
                      <Typography fontWeight="bold">{pair.webp.name}</Typography>
                      <Flex gap={2} alignItems="center">
                        <Typography variant="pi" textColor="neutral600">
                          {pair.webp.size} KB
                        </Typography>
                        <Typography variant="pi" textColor="neutral600">
                          {t('pairs.usage', { count: pair.webp.usageCount })}
                        </Typography>
                      </Flex>
                    </Flex>
                  </Flex>
                </Td>
                <Td>
                  <Flex gap={2}>
                    {(pair.originalStillInUse || pair.original.usageCount > 0) && (
                      <Button
                        variant="secondary"
                        disabled={!canConvert || busy}
                        onClick={() => void handleRemigrate(pair.id)}
                      >
                        {t('pairs.remigrate')}
                      </Button>
                    )}
                    <Button
                      variant="tertiary"
                      disabled={!canConvert || busy}
                      onClick={() => void handleRevert(pair.id)}
                    >
                      {t('pairs.revert')}
                    </Button>
                  </Flex>
                </Td>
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

      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Content>
          <Dialog.Header>{t('pairs.confirm.title')}</Dialog.Header>
          <Dialog.Body>
            <Flex direction="column" alignItems="stretch" gap={3}>
              <Dialog.Description>{t('pairs.confirm.body')}</Dialog.Description>
              {deleteWarnings.length > 0 && (
                <Box data-testid="delete-warning" background="warning100" padding={3} hasRadius>
                  {deleteWarnings.map((warning) => (
                    <Typography key={warning} textColor="warning700">
                      {warning}
                    </Typography>
                  ))}
                </Box>
              )}
              {deletingOriginal && (
                <Box data-testid="content-history-warning" background="warning100" padding={3} hasRadius>
                  <Typography textColor="warning700">{t('pairs.confirm.contentHistoryWarning')}</Typography>
                </Box>
              )}
            </Flex>
          </Dialog.Body>
          <Dialog.Footer>
            <Dialog.Cancel>
              <Button variant="tertiary" onClick={() => setConfirmOpen(false)}>
                {t('pairs.confirm.cancel')}
              </Button>
            </Dialog.Cancel>
            <Dialog.Action>
              <Button variant="danger" disabled={busy} onClick={() => void handleConfirmDelete()}>
                {t('pairs.confirm.delete')}
              </Button>
            </Dialog.Action>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
    </Flex>
  );
}
