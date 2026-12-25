// The sockets of the patch panels from a file (#94): the Excel template of the app, a CSV of the
// installer or the export of NetBox. What changes and what does not add up is shown row by row;
// nothing is kept until it is confirmed.

import { Alert, Button, FileButton, Group, List, Modal, Stack, Switch, Text } from '@mantine/core';
import { IconAlertTriangle, IconCheck, IconDownload, IconFileImport } from '@tabler/icons-react';
import {
  applySocketImport,
  importedRows,
  planSocketImport,
  SOCKET_COLUMNS,
  socketTemplate,
  type DeviceModel,
  type ImportContext,
  type ImportTable,
  type InfraDevice,
  type Rack,
  type RackFile,
} from '@ncv/core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { safeFileName, saveBlob } from '../export/download';
import { workbookBlob } from '../export/xlsx';
import { readTables, SocketFileError } from './importFiles';
import { Changes, Counts, Problems, sourceName } from './ImportPreview';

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
              <Counts plan={plan} />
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
