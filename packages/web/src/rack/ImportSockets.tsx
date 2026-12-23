// The sockets of the patch panels from a file (#94): the Excel template of the app, a CSV of the
// installer or the export of NetBox. What changes and what does not add up is shown row by row;
// nothing is kept until it is confirmed.

import {
  Alert,
  Badge,
  Box,
  Button,
  FileButton,
  Group,
  List,
  Modal,
  ScrollArea,
  Stack,
  Switch,
  Table,
  Text,
} from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconDownload, IconFileImport } from '@tabler/icons-react';
import {
  applySocketImport,
  importedRows,
  panelRef,
  planSocketImport,
  SOCKET_COLUMNS,
  socketTemplate,
  type DeviceModel,
  type ImportContext,
  type ImportPlan,
  type ImportRow,
  type ImportSource,
  type ImportTable,
  type InfraDevice,
  type PanelSocket,
  type Rack,
  type RackFile,
} from '@ncv/core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { safeFileName, saveBlob } from '../export/download';
import { workbookBlob } from '../export/xlsx';
import { readTables, SocketFileError } from './importFiles';

/** Rows drawn of a table: an export of NetBox can have thousands. */
const SHOWN = 300;
/** Lines written for a problem that many rows have. */
const LINES = 8;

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

const sourceName = (s: ImportSource) => (s.sheet ? `${s.file} · ${s.sheet}` : s.file);

export function ImportSockets({
  racks,
  templateRacks,
  devices,
  modelOf,
  exportName,
  siteLabel,
  onImport,
  onClose,
}: {
  racks: RackFile;
  /** The racks in the template: those of the page. */
  templateRacks: Rack[];
  devices: InfraDevice[];
  modelOf(key: string): DeviceModel | null;
  exportName: string;
  siteLabel(name: string): string;
  onImport(change: (file: RackFile) => RackFile): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [tables, setTables] = useState<ImportTable[] | null>(null);
  const [error, setError] = useState<{ kind: string; file: string } | null>(null);
  const [overwrite, setOverwrite] = useState(true);
  const [busy, setBusy] = useState(false);
  const context = useMemo<ImportContext>(
    () => ({
      racks,
      devices: devices.map((d) => ({
        hostname: d.hostname,
        ports: (modelOf(d.key)?.interfaces ?? [])
          .filter((i) => i.kind === 'physical' || i.kind === 'management')
          .map((i) => i.name),
      })),
    }),
    [racks, devices, modelOf],
  );
  const plan = useMemo(
    () => (tables ? planSocketImport(tables, context, overwrite) : null),
    [tables, context, overwrite],
  );
  const hasPanels = (list: readonly Rack[]) =>
    list.some((r) => r.items.some((i) => i.kind === 'patch-panel'));

  const template = async () => {
    const columns = SOCKET_COLUMNS.map((c) => t(`rack.import.column.${c}`));
    const rows = socketTemplate(templateRacks).map((r) =>
      SOCKET_COLUMNS.map((c) => (c === 'free' ? (r.free ? t('rack.import.yes') : '') : r[c])),
    );
    // Only the number of the socket is a number.
    const text = SOCKET_COLUMNS.flatMap((c, i) => (c === 'socket' ? [] : [i]));
    const blob = await workbookBlob([{ name: t('rack.import.sheet'), columns, rows, text }]);
    saveBlob(blob, `${safeFileName(exportName)}-${t('rack.import.fileName')}.xlsx`);
  };

  const choose = async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      setTables((await Promise.all(files.map(readTables))).flat());
    } catch (e) {
      setTables(null);
      setError(
        e instanceof SocketFileError
          ? { kind: e.kind, file: e.file }
          : { kind: 'unreadable', file: files.map((f) => f.name).join(', ') },
      );
    } finally {
      setBusy(false);
    }
  };

  const changes = plan ? importedRows(plan) : [];

  return (
    <Modal
      opened
      onClose={onClose}
      size="min(1100px, 95vw)"
      title={t('rack.import.title')}
      data-testid="sockets-import"
    >
      <Stack gap="sm">
        <Text size="sm">{t('rack.import.help')}</Text>
        <List size="sm" c="dimmed" spacing={2}>
          <List.Item>{t('rack.import.helpSheet')}</List.Item>
          <List.Item>{t('rack.import.helpNetbox')}</List.Item>
        </List>
        {!hasPanels(racks.racks ?? []) ? (
          <Alert color="orange" variant="light" data-testid="sockets-import-no-panels">
            {t('rack.import.noPanels')}
          </Alert>
        ) : (
          <Group gap="xs">
            <FileButton multiple accept=".csv,.txt,.tsv,.xlsx" onChange={(f) => void choose(f)}>
              {(props) => (
                <Button
                  {...props}
                  size="xs"
                  loading={busy}
                  variant={plan ? 'default' : 'filled'}
                  leftSection={<IconFileImport size={14} />}
                  data-testid="btn-sockets-choose"
                >
                  {t(plan ? 'rack.import.chooseOther' : 'rack.import.choose')}
                </Button>
              )}
            </FileButton>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconDownload size={14} />}
              disabled={!hasPanels(templateRacks)}
              onClick={() => void template()}
              data-testid="btn-sockets-template"
            >
              {t('rack.import.template')}
            </Button>
          </Group>
        )}
        {error && (
          <Alert
            color="red"
            variant="light"
            icon={<IconAlertTriangle size={16} />}
            data-testid="sockets-import-error"
            data-kind={error.kind}
          >
            {t(`rack.import.error.${error.kind}`, { file: error.file })}
          </Alert>
        )}
        {plan && (
          <>
            <Stack gap={2} data-testid="sockets-import-sources">
              {plan.sources.map((s, i) => (
                <Text
                  key={i}
                  size="xs"
                  c={s.missing.length > 0 || s.kind === 'unknown' ? 'red' : 'dimmed'}
                  data-testid="sockets-import-source"
                  data-kind={s.kind}
                >
                  {sourceName(s)}: {t(`rack.import.source.${s.kind}`, { count: s.rows })}
                  {s.missing.length > 0 &&
                    ` · ${t('rack.import.missing', {
                      columns: s.missing
                        .map((c) => (c === 'socket' ? t('rack.import.column.socket') : c))
                        .join(', '),
                    })}`}
                </Text>
              ))}
            </Stack>
            <Group justify="space-between" gap="xs">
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
              <Switch
                size="xs"
                checked={overwrite}
                onChange={(e) => setOverwrite(e.currentTarget.checked)}
                label={t('rack.import.overwrite')}
                data-testid="sockets-import-overwrite"
              />
            </Group>
            <Problems plan={plan} siteLabel={siteLabel} />
            <Changes rows={changes} siteLabel={siteLabel} />
          </>
        )}
        <Group justify="flex-end" gap="xs" className="ncv-import-actions">
          <Button size="xs" variant="default" onClick={onClose} data-testid="btn-sockets-cancel">
            {t('rack.cancel')}
          </Button>
          <Button
            size="xs"
            leftSection={<IconCheck size={14} />}
            disabled={changes.length === 0}
            onClick={() => {
              if (!plan) return;
              onImport((file) => applySocketImport(file, plan));
              onClose();
            }}
            data-testid="btn-sockets-confirm"
          >
            {t('rack.import.confirm', { count: changes.length })}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** What does not add up, before what changes: the rows, the panels and the ports to look at. */
function Problems({ plan, siteLabel }: { plan: ImportPlan; siteLabel(name: string): string }) {
  const { t } = useTranslation();
  const groups = useMemo(() => groupProblems(plan), [plan]);
  if (groups.length === 0 && plan.others.length === 0) return null;
  return (
    <Box>
      {groups.length > 0 && (
        <>
          <Text fw={600} size="sm">
            {t('rack.import.problems')}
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
                        {t('rack.import.lines', {
                          count: lines.length,
                          lines:
                            lines.slice(0, LINES).join(', ') + (lines.length > LINES ? '…' : ''),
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
function Changes({ rows, siteLabel }: { rows: ImportRow[]; siteLabel(name: string): string }) {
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
        {t('rack.import.changes')}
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

function More({ count }: { count: number }) {
  const { t } = useTranslation();
  if (count <= 0) return null;
  return (
    <Text size="xs" c="dimmed">
      {t('rack.import.more', { count })}
    </Text>
  );
}
