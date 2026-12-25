// The copy of the whole archive (#106): one file to keep elsewhere, and the clients that are
// missing brought back from it. With the encryption (#139) the copy is encrypted too, and the one
// of another archive asks for its password.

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
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  archiveApi,
  ArchiveRequestError,
  encryptionApi,
  type HistoryEntry,
  type RestoreResult,
} from '../archive/api';
import { backupKeyId, type EncryptionInfo } from '../encryption/encryption';
import { SecretInput } from '../encryption/EncryptionGate';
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
  const [encryption, setEncryption] = useState<EncryptionInfo | null>(null);
  /** An encrypted copy that waits for its password. */
  const [locked, setLocked] = useState<File | null>(null);
  const [secret, setSecret] = useState('');
  const reset = useRef<() => void>(null);
  useEffect(() => {
    let alive = true;
    encryptionApi.info().then(
      (info) => alive && setEncryption(info),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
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
  const restore = async (file: File, given?: string) => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await archiveApi.restore(file, given));
      setLocked(null);
      onRestored();
    } catch (e) {
      const code = e instanceof ArchiveRequestError ? e.code : 'generic';
      if (code === 'key-needed') setLocked(file);
      else setError(code);
    } finally {
      setBusy(false);
      reset.current?.();
    }
  };
  const choose = async (file: File | null) => {
    if (!file) return;
    setLocked(null);
    setSecret('');
    const key = await backupKeyId(file);
    // Asked before a large file is sent: the server would only refuse it.
    if (key !== null && key !== encryption?.id) {
      setError(null);
      setResult(null);
      setLocked(file);
      reset.current?.();
    } else await restore(file);
  };
  const unlock = (event: FormEvent) => {
    event.preventDefault();
    if (locked && secret && !busy) void restore(locked, secret);
  };
  const parts = result
    ? (['restored', 'kept', 'damaged'] as const).filter((k) => result[k].length > 0)
    : [];
  return (
    <Stack data-testid="backup-dialog">
      <Text size="sm">
        {t(encryption?.state === 'open' ? 'backup.textSealed' : 'backup.text')}{' '}
        {team && t('backup.noUsers')}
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
          onChange={(file) => void choose(file)}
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
      {locked && (
        <form onSubmit={unlock} data-testid="backup-locked">
          <Stack gap="xs">
            <Text size="sm">{t('backup.locked', { name: locked.name })}</Text>
            {encryption?.state === 'off' && (
              <Text size="sm" c="dimmed">
                {t('backup.lockedPlain')}
              </Text>
            )}
            <SecretInput value={secret} onChange={setSecret} autoFocus />
            <Group>
              <Button
                type="submit"
                loading={busy}
                disabled={!secret}
                data-testid="btn-restore-locked"
              >
                {t('backup.restore')}
              </Button>
            </Group>
          </Stack>
        </form>
      )}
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
