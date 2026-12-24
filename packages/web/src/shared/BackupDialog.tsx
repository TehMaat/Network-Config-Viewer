// The copy of the whole archive (#106): one file to keep elsewhere, and the clients that are
// missing brought back from it.

import {
  Alert,
  Button,
  Divider,
  FileButton,
  Group,
  Modal,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { IconDownload, IconUpload } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  archiveApi,
  ArchiveRequestError,
  type HistoryEntry,
  type RestoreResult,
} from '../archive/api';
import { useSession } from '../session/session';
import { HistoryTable } from './HistoryDialog';
import { listed } from './names';

const COLORS = { restored: 'teal', kept: 'blue', damaged: 'red' } as const;

export function BackupDialog({
  opened,
  onClose,
  onRestored,
}: {
  opened: boolean;
  onClose(): void;
  onRestored(): void;
}) {
  const { t } = useTranslation();
  return (
    <Modal opened={opened} onClose={onClose} title={t('backup.title')} size="lg">
      {opened && <BackupPanel onRestored={onRestored} />}
    </Modal>
  );
}

function BackupPanel({ onRestored }: { onRestored(): void }) {
  const { t, i18n } = useTranslation();
  const { team } = useSession();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RestoreResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activity, setActivity] = useState<HistoryEntry[]>([]);
  const reset = useRef<() => void>(null);
  useEffect(() => {
    if (!team) return;
    let alive = true;
    archiveApi.activity().then(
      (entries) => alive && setActivity(entries),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [team, result]);
  const restore = async (file: File | null) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await archiveApi.restore(file));
      onRestored();
    } catch (e) {
      setError(e instanceof ArchiveRequestError ? e.code : 'generic');
    } finally {
      setBusy(false);
      reset.current?.();
    }
  };
  const parts = result
    ? (['restored', 'kept', 'damaged'] as const).filter((k) => result[k].length > 0)
    : [];
  return (
    <Stack data-testid="backup-dialog">
      <Text size="sm">
        {t('backup.text')} {team && t('backup.noUsers')}
      </Text>
      <Group>
        <Button
          component="a"
          href={archiveApi.backupUrl()}
          download
          leftSection={<IconDownload size={16} />}
          data-testid="btn-backup-download"
        >
          {t('backup.download')}
        </Button>
      </Group>
      <Divider />
      <Title order={3} size="h5">
        {t('backup.restore')}
      </Title>
      <Text size="sm">{t('backup.restoreText')}</Text>
      <Group>
        <FileButton
          onChange={(file) => void restore(file)}
          accept=".gz,.tgz,application/gzip"
          resetRef={reset}
          inputProps={{ 'data-testid': 'input-restore' } as object}
        >
          {(props) => (
            <Button
              {...props}
              variant="default"
              loading={busy}
              leftSection={<IconUpload size={16} />}
              data-testid="btn-restore"
            >
              {t('backup.choose')}
            </Button>
          )}
        </FileButton>
      </Group>
      {error && (
        <Alert color="red" variant="light" p="xs" data-testid="restore-error" data-error={error}>
          <Text size="sm">
            {t(`backup.error.${error}`, { defaultValue: t('backup.error.generic') })}
          </Text>
        </Alert>
      )}
      {parts.map((k) => (
        <Alert key={k} color={COLORS[k]} variant="light" p="xs" data-testid={`restore-${k}`}>
          <Text size="sm">{t(`backup.${k}`, { names: listed(result![k], i18n.language) })}</Text>
        </Alert>
      ))}
      {result && parts.length === 0 && (
        <Text size="sm" c="dimmed">
          {t('backup.nothing')}
        </Text>
      )}
      {activity.length > 0 && (
        <>
          <Divider />
          <Title order={3} size="h5">
            {t('backup.activity')}
          </Title>
          <HistoryTable entries={activity.slice(0, 50)} />
        </>
      )}
    </Stack>
  );
}
