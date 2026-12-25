// What an import of sockets would change and what does not add up, the same for a file (#94) and for
// NetBox (#129).

import { Badge, Box, Group, ScrollArea, Table, Text } from '@mantine/core';
import {
  panelRef,
  type ImportPlan,
  type ImportRow,
  type ImportSource,
  type PanelSocket,
} from '@ncv/core';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/** Rows drawn of a table: an export of NetBox can have thousands. */
export const SHOWN = 300;
/** Lines written for a problem that many rows have. */
export const LINES = 8;

const STATUSES = [
  ['new', 'teal'],
  ['changed', 'orange'],
  ['kept', 'gray'],
  ['same', 'gray'],
  ['empty', 'gray'],
  ['skipped', 'red'],
] as const;

interface Grouped {
  key: string;
  source: ImportSource;
  kind: string;
  detail: string;
  rows: ImportRow[];
}

/** The problems of the rows: the same one, like a panel that is not there, only once. */
function groupProblems(plan: ImportPlan): Grouped[] {
  const out = new Map<string, Grouped>();
  for (const row of plan.rows) {
    for (const { kind, detail } of row.problems) {
      const shared =
        kind === 'unknown-rack' || kind.endsWith('-panel') || kind === 'unknown-device';
      const key = [row.entry.source, kind, detail, shared ? '' : row.entry.line].join('|');
      const known = out.get(key);
      if (known) known.rows.push(row);
      else {
        const source = plan.sources[row.entry.source]!;
        out.set(key, { key, source, kind, detail, rows: [row] });
      }
    }
  }
  return [...out.values()];
}

export const sourceName = (s: ImportSource) => (s.sheet ? `${s.file} · ${s.sheet}` : s.file);

/** How many rows there are of each kind. */
export function Counts({ plan }: { plan: ImportPlan }) {
  const { t } = useTranslation();
  return (
    <Group gap={6} data-testid="sockets-import-summary">
      {STATUSES.map(([status, color]) => {
        const count = plan.rows.filter((r) => r.status === status).length;
        return count > 0 ? (
          <Badge
            key={status}
            variant="light"
            color={color}
            tt="none"
            data-testid="sockets-import-count"
            data-status={status}
            data-count={count}
          >
            {t(`rack.import.status.${status}`, { count })}
          </Badge>
        ) : null;
      })}
    </Group>
  );
}

/** What does not add up, before what changes: the rows, the panels and the ports to look at. */
export function Problems({
  plan,
  siteLabel,
  ofApi = false,
}: {
  plan: ImportPlan;
  siteLabel(name: string): string;
  /** There are no lines of a file to look at: the sockets are said by their name. */
  ofApi?: boolean;
}) {
  const { t } = useTranslation();
  const groups = useMemo(() => groupProblems(plan), [plan]);
  if (groups.length === 0 && plan.others.length === 0) return null;
  return (
    <Box>
      {groups.length > 0 && (
        <>
          <Text fw={600} size="sm">
            {t(ofApi ? 'rack.netbox.socketProblems' : 'rack.import.problems')}
          </Text>
          <Text size="xs" c="dimmed">
            {t('rack.import.problemsHelp')}
          </Text>
          <ScrollArea.Autosize mah={220} type="auto">
            <Table fz="xs" verticalSpacing={2} data-testid="sockets-import-problems">
              <Table.Tbody>
                {groups.slice(0, SHOWN).map((g) => {
                  const lines = g.rows.map((r) => r.entry.line);
                  const row = g.rows.length === 1 ? g.rows[0]! : null;
                  return (
                    <Table.Tr
                      key={g.key}
                      data-testid="sockets-import-problem"
                      data-kind={g.kind}
                      data-line={lines[0]}
                    >
                      <Table.Td>
                        {plan.sources.length > 1 && `${sourceName(g.source)}, `}
                        {ofApi
                          ? t('rack.netbox.sockets', { count: lines.length })
                          : t('rack.import.lines', {
                              count: lines.length,
                              lines:
                                lines.slice(0, LINES).join(', ') +
                                (lines.length > LINES ? '…' : ''),
                            })}
                      </Table.Td>
                      <Table.Td>
                        {row?.item && place(row, siteLabel)}
                        {row && !row.item && [row.entry.panel, row.entry.socket].join(' · ')}
                      </Table.Td>
                      <Table.Td c="red">
                        {t(`rack.import.problem.${g.kind}`, { detail: g.detail || '—' })}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </ScrollArea.Autosize>
          <More count={groups.length - SHOWN} />
        </>
      )}
      {plan.others.length > 0 && (
        <details data-testid="sockets-import-others" data-count={plan.others.length}>
          <Text component="summary" size="xs" c="dimmed" style={{ cursor: 'pointer' }}>
            {t('rack.import.others', { count: plan.others.length })}
          </Text>
          <ScrollArea.Autosize mah={160} type="auto">
            {plan.others.slice(0, SHOWN).map((o) => (
              <Text key={`${o.source}-${o.line}`} size="xs">
                {t('rack.import.lines', { count: 1, lines: o.line })}: {o.text}
              </Text>
            ))}
          </ScrollArea.Autosize>
          <More count={plan.others.length - SHOWN} />
        </details>
      )}
    </Box>
  );
}

const place = (row: ImportRow, siteLabel: (name: string) => string) =>
  [siteLabel(row.rack!.site), row.rack!.name, panelRef(row.item!), row.n].join(' · ');

/** The sockets as they will be, with what they were when it changes. */
export function Changes({
  rows,
  siteLabel,
  ofApi = false,
}: {
  rows: ImportRow[];
  siteLabel(name: string): string;
  ofApi?: boolean;
}) {
  const { t } = useTranslation();
  if (rows.length === 0) {
    return (
      <Text size="sm" c="dimmed" data-testid="sockets-import-nothing">
        {t('rack.import.nothing')}
      </Text>
    );
  }
  const port = (s: PanelSocket) =>
    s.device ? `${s.device} ${s.port}` : s.free ? t('rack.socket.free') : '';
  const cell = (row: ImportRow, read: (s: PanelSocket) => string) => {
    const before = read(row.before!);
    const after = read(row.after!);
    if (before === after) return <Text size="xs">{after}</Text>;
    return (
      <>
        {before && (
          <Text size="xs" td="line-through" c="dimmed">
            {before}
          </Text>
        )}
        <Text size="xs" fw={600}>
          {after}
        </Text>
      </>
    );
  };
  return (
    <Box>
      <Text fw={600} size="sm">
        {t(ofApi ? 'rack.netbox.socketChanges' : 'rack.import.changes')}
      </Text>
      <ScrollArea.Autosize mah={320} type="auto">
        <Table fz="xs" verticalSpacing={2} data-testid="sockets-import-changes">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('rack.import.column.socket')}</Table.Th>
              <Table.Th>{t('rack.socket.label')}</Table.Th>
              <Table.Th>{t('rack.socket.port')}</Table.Th>
              <Table.Th>{t('rack.socket.note')}</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.slice(0, SHOWN).map((row) => (
              <Table.Tr
                key={`${row.entry.source}-${row.entry.line}-${row.item!.id}-${row.n}`}
                data-testid="sockets-import-row"
                data-status={row.status}
                data-n={row.n}
              >
                <Table.Td>{place(row, siteLabel)}</Table.Td>
                <Table.Td>{cell(row, (s) => s.label ?? '')}</Table.Td>
                <Table.Td>{cell(row, port)}</Table.Td>
                <Table.Td>{cell(row, (s) => s.note ?? '')}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </ScrollArea.Autosize>
      <More count={rows.length - SHOWN} />
    </Box>
  );
}

export function More({ count }: { count: number }) {
  const { t } = useTranslation();
  if (count <= 0) return null;
  return (
    <Text size="xs" c="dimmed">
      {t('rack.import.more', { count })}
    </Text>
  );
}
