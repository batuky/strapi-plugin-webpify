import React, { useCallback, useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  Badge,
  Box,
  Button,
  Checkbox,
  Flex,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalLayout,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { useFetchClient, useNotification, useRBAC } from '@strapi/helper-plugin';
import { PERMISSIONS, getTrad } from '../pluginId';

export interface PairFileView {
  id: number;
  name: string;
  ext: string;
  mime: string;
  size: number;
  url: string;
  usages: { media: number; text: number; total: number };
}

export interface PairView {
  id: number;
  originalId: number;
  webpId: number;
  jobId: number | null;
  originalBytes: number | null;
  webpBytes: number | null;
  original: PairFileView | null;
  webp: PairFileView | null;
  stillInUse: boolean;
  deleteWarning: string | null;
}

const PAGE_SIZE = 20;

const PairsView = () => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTrad(id) }, values);
  const toggleNotification = useNotification();
  const { get, post } = useFetchClient();
  const { allowedActions } = useRBAC({ convert: PERMISSIONS.convert });

  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<PairView[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await get('/webpify/pairs', { params: { page, pageSize: PAGE_SIZE } });
      setRows(res.data.data);
      setTotal(res.data.pagination.total);
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('pairs.error'), defaultMessage: 'error' } });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  useEffect(() => {
    load();
  }, [load]);

  const toggle = (fileId: number) => {
    const next = new Set(selected);
    next.has(fileId) ? next.delete(fileId) : next.add(fileId);
    setSelected(next);
  };

  const selectedWarnings = Array.from(
    new Set(
      rows
        .filter((p) => (selected.has(p.originalId) || selected.has(p.webpId)) && p.deleteWarning)
        .map((p) => p.deleteWarning as string),
    ),
  );

  const handleDeleteConfirm = async () => {
    setBusy(true);
    try {
      await post('/webpify/pairs/delete', { fileIds: [...selected] });
      setSelected(new Set());
      setConfirmOpen(false);
      toggleNotification({ type: 'success', message: { id: getTrad('pairs.deleted'), defaultMessage: 'deleted' } });
      await load();
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('pairs.error'), defaultMessage: 'error' } });
    } finally {
      setBusy(false);
    }
  };

  const handleRevert = async (pairId: number) => {
    setBusy(true);
    try {
      await post(`/webpify/pairs/${pairId}/revert`, {});
      toggleNotification({ type: 'success', message: { id: getTrad('pairs.reverted'), defaultMessage: 'reverted' } });
      await load();
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('pairs.error'), defaultMessage: 'error' } });
    } finally {
      setBusy(false);
    }
  };

  const handleRemigrate = async (pairId: number) => {
    setBusy(true);
    try {
      await post(`/webpify/pairs/${pairId}/remigrate`, {});
      toggleNotification({ type: 'success', message: { id: getTrad('pairs.remigrated'), defaultMessage: 'remigrated' } });
      await load();
    } catch {
      toggleNotification({ type: 'warning', message: { id: getTrad('pairs.error'), defaultMessage: 'error' } });
    } finally {
      setBusy(false);
    }
  };

  const renderFileCell = (file: PairFileView | null, extra?: React.ReactNode) => {
    if (!file) return <Typography textColor="neutral500">{t('pairs.missing')}</Typography>;
    const inUse = file.usages.total > 0;
    return (
      <Flex gap={2} alignItems="center">
        {allowedActions.canConvert && (
          <Checkbox
            aria-label={file.name}
            checked={selected.has(file.id)}
            disabled={inUse || busy}
            onValueChange={() => toggle(file.id)}
          />
        )}
        <Flex direction="column" alignItems="flex-start" gap={1}>
          <Typography fontWeight="semiBold">{file.name}</Typography>
          <Typography variant="pi" textColor="neutral600">
            {file.size} kB · {t('pairs.usages', file.usages)}
          </Typography>
          {extra}
        </Flex>
      </Flex>
    );
  };

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      {allowedActions.canConvert && (
        <Flex justifyContent="flex-end">
          <Button variant="danger" disabled={busy || !selected.size} onClick={() => setConfirmOpen(true)}>
            {t('pairs.deleteSelected')}
          </Button>
        </Flex>
      )}

      {rows.length === 0 ? (
        <Box background="neutral0" hasRadius shadow="filterShadow" padding={6}>
          <Typography textColor="neutral600">{t('pairs.empty')}</Typography>
        </Box>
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
            {rows.map((p) => (
              <Tr key={p.id}>
                <Td>
                  {renderFileCell(
                    p.original,
                    p.stillInUse ? <Badge>{t('pairs.stillInUse')}</Badge> : null,
                  )}
                </Td>
                <Td>{renderFileCell(p.webp)}</Td>
                <Td>
                  {allowedActions.canConvert && (
                    <Flex gap={2}>
                      {p.stillInUse && p.original && p.webp && (
                        <Button variant="secondary" disabled={busy} onClick={() => handleRemigrate(p.id)}>
                          {t('pairs.remigrate')}
                        </Button>
                      )}
                      {p.original && p.webp && (
                        <Button variant="tertiary" disabled={busy} onClick={() => handleRevert(p.id)}>
                          {t('pairs.revert')}
                        </Button>
                      )}
                    </Flex>
                  )}
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}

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

      {confirmOpen && (
        <ModalLayout onClose={() => setConfirmOpen(false)} labelledBy="webpify-delete-modal-title">
          <ModalHeader>
            <Typography fontWeight="bold" id="webpify-delete-modal-title">
              {t('pairs.deleteModal.title')}
            </Typography>
          </ModalHeader>
          <ModalBody>
            <Flex direction="column" alignItems="stretch" gap={3}>
              <Typography>{t('pairs.deleteModal.body', { count: selected.size })}</Typography>
              {selectedWarnings.length > 0 && (
                <Box role="alert" background="warning100" padding={3} hasRadius>
                  {selectedWarnings.map((w) => (
                    <Typography key={w} textColor="warning700">
                      {w}
                    </Typography>
                  ))}
                </Box>
              )}
            </Flex>
          </ModalBody>
          <ModalFooter
            startActions={
              <Button variant="tertiary" disabled={busy} onClick={() => setConfirmOpen(false)}>
                {t('pairs.deleteModal.cancel')}
              </Button>
            }
            endActions={
              <Button variant="danger" disabled={busy} onClick={handleDeleteConfirm}>
                {t('pairs.deleteModal.confirm')}
              </Button>
            }
          />
        </ModalLayout>
      )}
    </Flex>
  );
};

export default PairsView;
