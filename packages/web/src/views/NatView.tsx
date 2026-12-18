import { Badge, Group, Paper, Stack, Text, Title } from '@mantine/core';
import type { LogicalContext, NatRule, NatSide } from '@ncv/core';
import type { ColumnDef } from '@tanstack/react-table';
import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable } from './DataTable';
import { SourceButton } from './source';

/** The addresses of a side of a rule: objects, "any", or the IP of the interface. */
export function natSideText(side: NatSide | undefined, t: TFunction): string {
  if (!side) return '';
  if (side.interface) return t('nat.interface');
  return side.names.join(', ');
}

/** The interfaces of a side: a list (Sophos), one interface (ASA), or any. */
function interfacesText(list: readonly string[] | undefined, one: string | undefined): string {
  if (list && list.length > 0) return list.join(', ');
  return one ?? 'any';
}

/** One rule as the table and the Excel file show it. */
export interface NatRow {
  order: number;
  name: string;
  section: string;
  type: string;
  interfaces: string;
  originalSource: string;
  translatedSource: string;
  originalDestination: string;
  translatedDestination: string;
  service: string;
  description: string;
  rule: NatRule;
}

export function natRows(context: LogicalContext, t: TFunction): NatRow[] {
  return (context.natRules ?? []).map((r) => {
    const unchanged = (side: NatSide | undefined) =>
      r.identity && side ? t('nat.identity') : natSideText(side, t);
    return {
      order: r.order,
      name: r.name ?? '',
      section: t(`nat.section.${r.section}`),
      type: t(`nat.type.${r.type}`),
      interfaces: `${interfacesText(r.ingressInterfaces, r.realInterface)} → ${interfacesText(r.egressInterfaces, r.mappedInterface)}`,
      originalSource: natSideText(r.originalSource, t),
      translatedSource: unchanged(r.translatedSource),
      originalDestination: natSideText(r.originalDestination, t),
      translatedDestination: unchanged(r.translatedDestination),
      service: [r.originalService, r.translatedService].filter(Boolean).join(' → '),
      description: r.description ?? '',
      rule: r,
    };
  });
}

/** The NAT rules of a context in the order they are evaluated (ASA: manual, auto, after-auto). */
export function NatView({ context }: { context: LogicalContext }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<number | null>(null);
  const rows = useMemo(() => natRows(context, t), [context, t]);
  const current = rows.find((r) => r.order === selected) ?? null;
  const named = rows.some((r) => r.name !== '');
  const oneList = context.natOneRule === true;

  const columns = useMemo<ColumnDef<NatRow, unknown>[]>(() => {
    const mono = (id: keyof NatRow, header: string): ColumnDef<NatRow, unknown> => ({
      id,
      header,
      accessorFn: (r) => r[id],
      cell: (c) => (
        <Text span size="sm" ff="monospace" style={{ overflowWrap: 'anywhere' }}>
          {c.getValue<string>()}
        </Text>
      ),
    });
    const inactive = (r: NatRow) =>
      !r.rule.enabled && (
        <Badge size="xs" color="gray" variant="light" tt="none">
          {t('nat.inactive')}
        </Badge>
      );
    const first: ColumnDef<NatRow, unknown>[] = [
      { id: 'order', header: t('nat.col.order'), accessorFn: (r) => r.order },
    ];
    if (named)
      first.push({
        id: 'name',
        header: t('nat.col.name'),
        accessorFn: (r) => r.name,
        cell: (c) => (
          <Group gap={4} wrap="nowrap">
            <Text span size="sm" style={{ whiteSpace: 'nowrap' }}>
              {c.getValue<string>()}
            </Text>
            {oneList && inactive(c.row.original)}
          </Group>
        ),
      });
    // One list of rules (Sophos): no sections and no types to tell apart.
    if (!oneList)
      first.push(
        {
          id: 'section',
          header: t('nat.col.section'),
          accessorFn: (r) => r.section,
          cell: (c) => (
            <Group gap={4} wrap="nowrap">
              <Text span size="sm">
                {c.getValue<string>()}
              </Text>
              {inactive(c.row.original)}
            </Group>
          ),
        },
        { id: 'type', header: t('nat.col.type'), accessorFn: (r) => r.type },
      );
    return [
      ...first,
      mono('interfaces', t('nat.col.interfaces')),
      mono('originalSource', t('nat.col.originalSource')),
      mono('translatedSource', t('nat.col.translatedSource')),
      mono('originalDestination', t('nat.col.originalDestination')),
      mono('translatedDestination', t('nat.col.translatedDestination')),
      mono('service', t('nat.col.service')),
      { id: 'description', header: t('nat.col.description'), accessorFn: (r) => r.description },
      {
        id: 'src',
        header: '',
        enableSorting: false,
        cell: (c) => <SourceButton src={c.row.original.rule.src} />,
      },
    ];
  }, [t, named, oneList]);

  return (
    <Stack gap="md" p="md" data-testid="view-nat">
      <Text size="xs" c="dimmed">
        {t(
          context.natOneRule
            ? 'nat.orderHelpOneRule'
            : (context.natRules ?? []).some((r) => r.direction)
              ? 'nat.orderHelpJunos'
              : 'nat.orderHelp',
        )}
      </Text>
      <DataTable
        name="nat"
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.order)}
        selectedId={selected === null ? null : String(selected)}
        onRowClick={(r) => setSelected(r.order)}
        height={420}
        empty={t('nat.none')}
      />
      {current && (
        <Paper withBorder p="sm" data-testid="nat-detail" data-order={current.order}>
          <Group justify="space-between" mb="xs">
            <Title order={5}>
              {t('nat.title', { order: current.order })}
              {current.name ? ` · ${current.name}` : ''}
            </Title>
            <SourceButton src={current.rule.src} />
          </Group>
          <Text size="sm" ff="monospace" style={{ overflowWrap: 'anywhere' }}>
            {current.rule.text}
          </Text>
          {current.rule.object && (
            <Text size="xs" c="dimmed" mt={4}>
              {t('nat.object', { name: current.rule.object })}
            </Text>
          )}
          {current.rule.linkedPolicy && (
            <Text size="xs" c="dimmed" mt={4} data-testid="nat-linked">
              {t('nat.linked', { name: current.rule.linkedPolicy })}
            </Text>
          )}
        </Paper>
      )}
    </Stack>
  );
}
