// After the change (#100): the shows of the new switch say, cable by cable, whether it is on its
// port, and the racks of the client get the new switch with its sockets.

import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  MultiSelect,
  SegmentedControl,
  Stack,
  Text,
} from '@mantine/core';
import { IconFileSpreadsheet, IconInfoCircle, IconServer } from '@tabler/icons-react';
import {
  ARRIVAL_OUTCOMES,
  type Arrival,
  type ArrivalOutcome,
  type ArrivalReport,
  type SwitchConversion,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { saveBlob } from '../export/download';
import { DataTable } from '../views/DataTable';
import { FULL_LABEL } from '../views/values';
import { arrivalRows, arrivalSheets, proofText, type ArrivalRow } from './arrivalReport';

const COLOR: Record<ArrivalOutcome, string> = {
  confirmed: 'teal',
  elsewhere: 'red',
  link: 'yellow',
  absent: 'red',
  quiet: 'gray',
  unknown: 'gray',
};
const TO_CHECK: ArrivalOutcome[] = ['elsewhere', 'absent', 'link', 'unknown'];

export function ArrivalSection({
  result,
  report,
  files,
  selected,
  onSelect,
  exportName,
  done,
  onUpdateRacks,
}: {
  result: SwitchConversion;
  /** Absent: no shows of the new switch. */
  report: ArrivalReport | null;
  /** The files of shows of the client. */
  files: { id: string; name: string }[];
  selected: string[];
  onSelect(ids: string[]): void;
  exportName: string;
  /** When the racks got the new switch. */
  done?: string;
  /** Absent: there is nothing to update. */
  onUpdateRacks?(): void;
}) {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState<'all' | 'check'>('all');
  const [confirm, setConfirm] = useState(false);
  const rows = useMemo(() => (report ? arrivalRows(result, report, t) : []), [result, report, t]);
  const columns = useMemo<ColumnDef<ArrivalRow, unknown>[]>(
    () => [
      {
        id: 'socket',
        header: t('switchMigration.patch.what'),
        accessorFn: (r) => r.what,
      },
      {
        id: 'from',
        header: t('switchMigration.patch.from'),
        accessorFn: (r) => r.from,
      },
      {
        id: 'target',
        header: t('switchMigration.arrival.planned'),
        accessorFn: (r) => r.target,
      },
      {
        id: 'outcome',
        header: t('switchMigration.arrival.outcomeTitle'),
        accessorFn: (r) => t(`switchMigration.arrival.outcome.${r.outcome}`),
        cell: ({ row }) => <Outcome outcome={row.original.outcome} />,
      },
      {
        id: 'seenOn',
        header: t('switchMigration.arrival.seenOn'),
        accessorFn: (r) => r.seenOn ?? '',
        cell: ({ row: { original: r } }) => (
          <Text size="sm" fw={600}>
            {r.seenOn ?? ''}
          </Text>
        ),
      },
      {
        id: 'proof',
        header: t('switchMigration.arrival.proof'),
        accessorFn: (r) => proofText(r, t),
      },
    ],
    [t],
  );
  const data = filter === 'all' ? rows : rows.filter((r) => TO_CHECK.includes(r.outcome));

  return (
    <Stack gap="sm" data-testid="arrival-section">
      <Text size="xs" c="dimmed">
        {t('switchMigration.arrival.help')}
      </Text>
      <Group gap="sm" align="flex-end">
        <MultiSelect
          size="xs"
          miw={320}
          maw={620}
          label={t('switchMigration.arrival.files')}
          placeholder={selected.length ? '' : t('switchMigration.arrival.filesPlaceholder')}
          data={files.map((f) => ({ value: f.id, label: f.name }))}
          value={selected}
          onChange={onSelect}
          searchable
          data-testid="arrival-files"
        />
        {onUpdateRacks && (
          <Button
            size="xs"
            variant="light"
            leftSection={<IconServer size={14} />}
            onClick={() => setConfirm(true)}
            data-testid="arrival-racks"
          >
            {t('switchMigration.arrival.racks')}
          </Button>
        )}
      </Group>
      {done && (
        <Alert color="teal" variant="light" p="xs" data-testid="arrival-done">
          {t('switchMigration.arrival.done', {
            date: new Date(done).toLocaleDateString(i18n.language),
          })}
        </Alert>
      )}
      {!report ? (
        <Alert color="blue" variant="light" icon={<IconInfoCircle />} data-testid="arrival-none">
          {t('switchMigration.arrival.none', { name: result.target.hostname })}
        </Alert>
      ) : (
        <>
          {report.blind.length > 0 && (
            <Alert color="yellow" variant="light" p="xs" data-testid="arrival-blind">
              {t('switchMigration.arrival.blind', { names: report.blind.join(', ') })}
            </Alert>
          )}
          <Group gap="xs">
            {ARRIVAL_OUTCOMES.filter((o) => report.summary[o] > 0).map((o) => (
              <Badge
                key={o}
                color={COLOR[o]}
                variant="light"
                tt="none"
                title={t(`switchMigration.arrival.outcomeHelp.${o}`)}
                data-testid={`arrival-count-${o}`}
              >
                {t(`switchMigration.arrival.outcome.${o}`)}: {report.summary[o]}
              </Badge>
            ))}
          </Group>
          {report.extra.length > 0 && (
            <Text size="sm" data-testid="arrival-extra">
              {t('switchMigration.arrival.extra')}{' '}
              {report.extra.map((x) => (x.seen ? `${x.port} (${x.seen})` : x.port)).join(', ')}
            </Text>
          )}
          <DataTable
            name="switch-arrival"
            data={data}
            columns={columns}
            getRowId={(r) => r.id}
            height="calc(100vh - 480px)"
            toolbar={
              <Group gap="xs">
                <SegmentedControl
                  size="xs"
                  value={filter}
                  onChange={(v) => setFilter(v as 'all' | 'check')}
                  data={[
                    { value: 'all', label: t('switchMigration.port.all') },
                    { value: 'check', label: t('switchMigration.arrival.toCheck') },
                  ]}
                  data-testid="arrival-filter"
                />
                <Button
                  size="compact-xs"
                  variant="light"
                  leftSection={<IconFileSpreadsheet size={14} />}
                  onClick={async () => {
                    const { workbookBlob } = await import('../export/xlsx');
                    saveBlob(
                      await workbookBlob(arrivalSheets(result, report, t)),
                      `${exportName}-${t('switchMigration.arrival.fileName')}.xlsx`,
                    );
                  }}
                  data-testid="arrival-xlsx"
                >
                  {t('switchMigration.patch.excel')}
                </Button>
              </Group>
            }
          />
        </>
      )}
      <Modal
        opened={confirm}
        onClose={() => setConfirm(false)}
        title={t('switchMigration.arrival.racks')}
      >
        <Stack>
          <Text size="sm">
            {t('switchMigration.arrival.racksText', {
              old: result.sources.map((s) => s.hostname).join(', '),
              name: result.target.hostname,
            })}
          </Text>
          <Text size="sm" fw={600}>
            {t('switchMigration.arrival.racksWarning')}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirm(false)}>
              {t('detection.cancel')}
            </Button>
            <Button
              data-testid="arrival-racks-confirm"
              onClick={() => {
                setConfirm(false);
                onUpdateRacks?.();
              }}
            >
              {t('switchMigration.arrival.racksConfirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function Outcome({ outcome }: { outcome: Arrival['outcome'] }) {
  const { t } = useTranslation();
  return (
    <Badge
      size="sm"
      variant="light"
      color={COLOR[outcome]}
      tt="none"
      styles={FULL_LABEL}
      title={t(`switchMigration.arrival.outcomeHelp.${outcome}`)}
    >
      {t(`switchMigration.arrival.outcome.${outcome}`)}
    </Badge>
  );
}
