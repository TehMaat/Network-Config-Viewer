// The patch list of a switch that changes (#100): the cables to move, rack by rack, to print, to
// open in Excel or to tick on a phone.

import { Badge, Button, Group, Stack, Text } from '@mantine/core';
import { IconDeviceMobile, IconFileSpreadsheet, IconFileTypePdf } from '@tabler/icons-react';
import {
  patchList,
  type DeviceState,
  type PatchRow,
  type RackFile,
  type SwitchConversion,
} from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { saveBlob } from '../export/download';
import { DataTable } from '../views/DataTable';
import { metres } from './cabling';
import {
  groupName,
  patchListPage,
  patchListPdf,
  patchListSheets,
  patchNote,
  patchWhat,
} from './patchList';

interface Row extends PatchRow {
  rack: string;
}

export function PatchSection({
  result,
  racks,
  states,
  exportName,
}: {
  result: SwitchConversion;
  racks: RackFile;
  /** The states of the old switches: they know the other end of their cables. */
  states: ReadonlyMap<string, DeviceState>;
  exportName: string;
}) {
  const { t, i18n } = useTranslation();
  const groups = useMemo(() => patchList(result, racks, states), [result, racks, states]);
  const rows = useMemo(
    () => groups.flatMap((g) => g.rows.map((r): Row => ({ ...r, rack: groupName(g, t) }))),
    [groups, t],
  );
  const columns = useMemo<ColumnDef<Row, unknown>[]>(
    () => [
      { id: 'rack', header: t('switchMigration.cabling.rack'), accessorFn: (r) => r.rack },
      {
        id: 'kind',
        header: t('switchMigration.patch.kindTitle'),
        accessorFn: (r) => t(`switchMigration.patch.kindOne.${r.kind}`),
      },
      {
        id: 'what',
        header: t('switchMigration.patch.what'),
        accessorFn: (r) => patchWhat(r, t),
      },
      {
        id: 'label',
        header: t('switchMigration.cabling.label'),
        accessorFn: (r) => r.label ?? '',
      },
      {
        id: 'from',
        header: t('switchMigration.patch.from'),
        accessorFn: (r) => `${r.device} ${r.port}`,
      },
      {
        id: 'to',
        header: t('switchMigration.patch.to'),
        accessorFn: (r) => r.target ?? '',
        cell: ({ row: { original: r } }) => (
          <Text size="sm" fw={600} c={r.target ? undefined : 'dimmed'}>
            {r.target ?? t('switchMigration.patch.remove')}
          </Text>
        ),
      },
      {
        id: 'cable',
        header: t('switchMigration.cabling.cable'),
        accessorFn: (r) => (r.length === undefined ? '' : metres(r.length, i18n.language)),
      },
      {
        id: 'vlan',
        header: t('switchMigration.patch.vlan'),
        accessorFn: (r) => r.vlan ?? '',
      },
      {
        id: 'note',
        header: t('switchMigration.patch.note'),
        accessorFn: (r) => patchNote(r, t),
      },
    ],
    [t, i18n.language],
  );

  const title = t('switchMigration.patch.title', {
    source: result.sources.map((s) => s.hostname).join(' + '),
    target: result.target.hostname,
  });
  const meta = () => ({
    date: new Date().toLocaleString(i18n.language),
    version: __APP_VERSION__,
    language: i18n.language,
  });
  const name = `${exportName}-${t('switchMigration.patch.fileName')}`;
  return (
    <Stack gap="sm" data-testid="patch-section">
      <Text size="xs" c="dimmed">
        {t('switchMigration.patch.help')}
      </Text>
      <Group gap="xs">
        <Badge variant="light" color="gray" tt="none" data-testid="patch-count">
          {t('switchMigration.patch.cables', { count: rows.length })}
        </Badge>
        <Group gap={6} ml="auto">
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconFileTypePdf size={14} />}
            onClick={() => saveBlob(patchListPdf(groups, title, t, meta()), `${name}.pdf`)}
            data-testid="patch-pdf"
          >
            {t('switchMigration.patch.pdf')}
          </Button>
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconFileSpreadsheet size={14} />}
            onClick={async () => {
              const { workbookBlob } = await import('../export/xlsx');
              saveBlob(
                await workbookBlob(patchListSheets(groups, t, i18n.language)),
                `${name}.xlsx`,
              );
            }}
            data-testid="patch-xlsx"
          >
            {t('switchMigration.patch.excel')}
          </Button>
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconDeviceMobile size={14} />}
            title={t('switchMigration.patch.phoneHelp')}
            onClick={() =>
              saveBlob(
                new Blob([patchListPage(groups, title, title, t, meta())], {
                  type: 'text/html;charset=utf-8',
                }),
                `${name}.html`,
              )
            }
            data-testid="patch-phone"
          >
            {t('switchMigration.patch.phone')}
          </Button>
        </Group>
      </Group>
      <DataTable
        name="switch-patch"
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        height="calc(100vh - 420px)"
      />
    </Stack>
  );
}
