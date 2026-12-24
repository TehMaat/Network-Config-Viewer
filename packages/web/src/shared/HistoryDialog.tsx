// Who changed what in a client, and when (#106).

import { Loader, Modal, Table, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { archiveApi, type ClientSummary, type HistoryEntry } from '../archive/api';
import { sentence } from './names';

export function HistoryDialog({
  client,
  onClose,
}: {
  client: ClientSummary | null;
  onClose(): void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={client !== null}
      onClose={onClose}
      title={t('history.title', { name: client?.name ?? '' })}
      size="lg"
    >
      {client && <Loaded key={client.id} read={() => archiveApi.history(client.id)} />}
    </Modal>
  );
}

function Loaded({ read }: { read(): Promise<HistoryEntry[]> }) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<HistoryEntry[] | 'error' | null>(null);
  const [first] = useState(() => read);
  useEffect(() => {
    let alive = true;
    first().then(
      (list) => alive && setEntries(list),
      () => alive && setEntries('error'),
    );
    return () => {
      alive = false;
    };
  }, [first]);
  if (!entries) return <Loader size="sm" />;
  if (entries === 'error') {
    return (
      <Text size="sm" c="red">
        {t('history.error')}
      </Text>
    );
  }
  return <HistoryTable entries={entries} />;
}

const WHEN = { dateStyle: 'short', timeStyle: 'short' } as const;

export function HistoryTable({ entries }: { entries: HistoryEntry[] }) {
  const { t, i18n } = useTranslation();
  if (entries.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        {t('history.empty')}
      </Text>
    );
  }
  return (
    <Table.ScrollContainer minWidth={420}>
      <Table verticalSpacing={6} data-testid="history">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>{t('history.when')}</Table.Th>
            <Table.Th>{t('history.who')}</Table.Th>
            <Table.Th>{t('history.what')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {entries.map((entry, i) => (
            <Table.Tr
              key={`${entry.at} ${i}`}
              data-testid="history-entry"
              data-action={entry.action}
              data-by={entry.by}
            >
              <Table.Td>
                <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                  {new Date(entry.at).toLocaleString(i18n.language, WHEN)}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" fw={600}>
                  {entry.by}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {sentence(entry, t, i18n.language)}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
