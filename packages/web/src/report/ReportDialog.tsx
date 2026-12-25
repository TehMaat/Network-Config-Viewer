// The window that makes the report of the client open (#135): what goes in it, and of which
// sites. The report, with the drawings of its racks, is loaded only when it is asked for.

import { Alert, Button, Checkbox, Group, Modal, ScrollArea, Stack, Text } from '@mantine/core';
import { IconFileTypeHtml } from '@tabler/icons-react';
import type { DeviceModel, DeviceState, Infrastructure, MapEdits, RackFile } from '@ncv/core';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { safeFileName, saveBlob } from '../export/download';
import { DEFAULT_SECTIONS, REPORT_SECTIONS, sortedSites, type ReportSection } from './sections';

export interface ReportDialogProps {
  opened: boolean;
  onClose(): void;
  client: string;
  infra: Infrastructure;
  edits: MapEdits;
  racks: RackFile;
  modelOf(key: string): DeviceModel | null;
  stateOf(key: string): DeviceState | null;
  /** The date of the configuration of a device, as the archive has it. */
  dateOf(key: string): string | undefined;
}

export function ReportDialog({ opened, onClose, ...rest }: ReportDialogProps) {
  const { t } = useTranslation();
  return (
    <Modal opened={opened} onClose={onClose} title={t('report.dialogTitle')} size="lg">
      <Content {...rest} onClose={onClose} />
    </Modal>
  );
}

function Content({
  onClose,
  client,
  infra,
  edits,
  racks,
  modelOf,
  stateOf,
  dateOf,
}: Omit<ReportDialogProps, 'opened'>) {
  const { t, i18n } = useTranslation();
  const [sections, setSections] = useState<ReadonlySet<ReportSection>>(new Set(DEFAULT_SECTIONS));
  const list = useMemo(() => sortedSites(infra.sites).filter((s) => s.devices.length > 0), [infra]);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const sites = list.filter((s) => !left.has(s.id));

  const create = async () => {
    setState('busy');
    try {
      const { clientReport, drawRack } = await import('./make');
      const html = clientReport(
        {
          client,
          infra,
          edits,
          racks,
          modelOf,
          stateOf,
          dateOf,
          drawRack: (rack, look) => drawRack(rack, look, modelOf, i18n),
        },
        { sections, sites: new Set(sites.map((s) => s.id)) },
        t,
        {
          date: new Date().toLocaleDateString(i18n.language),
          version: __APP_VERSION__,
          language: i18n.language,
        },
      );
      saveBlob(
        new Blob([html], { type: 'text/html;charset=utf-8' }),
        `${safeFileName(client)}-${t('report.fileName')}.html`,
      );
      setState('idle');
      onClose();
    } catch {
      setState('failed');
    }
  };

  if (list.length === 0) return <Text size="sm">{t('report.empty')}</Text>;
  return (
    <Stack data-testid="report-dialog">
      <Text size="sm" c="dimmed">
        {t('report.help')}
      </Text>
      <Stack gap="xs">
        <Text size="sm" fw={600}>
          {t('report.sections')}
        </Text>
        {REPORT_SECTIONS.map((s) => (
          <Checkbox
            key={s}
            label={t(`report.section.${s}`)}
            description={t(`report.about.${s}`)}
            checked={sections.has(s)}
            onChange={(e) => setSections(toggled(sections, s, e.currentTarget.checked))}
            data-testid={`report-section-${s}`}
          />
        ))}
      </Stack>
      {list.length > 1 && (
        <Stack gap="xs">
          <Group gap="xs">
            <Text size="sm" fw={600}>
              {t('report.sites')}
            </Text>
            <Button size="compact-xs" variant="subtle" onClick={() => setLeft(new Set())}>
              {t('report.allSites')}
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => setLeft(new Set(list.map((s) => s.id)))}
              data-testid="report-no-sites"
            >
              {t('report.noSites')}
            </Button>
          </Group>
          <ScrollArea.Autosize mah={180} type="auto">
            <Group gap="md">
              {list.map((s) => (
                <Checkbox
                  key={s.id}
                  size="xs"
                  label={s.name || t('map.noSite')}
                  checked={!left.has(s.id)}
                  onChange={(e) => setLeft(toggled(left, s.id, !e.currentTarget.checked))}
                  data-testid="report-site"
                  data-site={s.name}
                />
              ))}
            </Group>
          </ScrollArea.Autosize>
        </Stack>
      )}
      {state === 'failed' && (
        <Alert color="red" data-testid="report-failed">
          {t('report.failed')}
        </Alert>
      )}
      <Group justify="flex-end">
        <Button
          leftSection={<IconFileTypeHtml size={16} />}
          loading={state === 'busy'}
          disabled={sections.size === 0 || sites.length === 0}
          onClick={() => void create()}
          data-testid="btn-report-create"
        >
          {t('report.create')}
        </Button>
      </Group>
    </Stack>
  );
}

function toggled<T>(set: ReadonlySet<T>, value: T, on: boolean): Set<T> {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
}
