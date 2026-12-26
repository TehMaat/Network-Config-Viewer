// The encryption of the archive (#139): turned on with a password and a recovery key shown once,
// then its password and its key changed, or turned off.

import {
  Alert,
  Button,
  Checkbox,
  Code,
  CopyButton,
  Divider,
  Group,
  Loader,
  Modal,
  PasswordInput,
  Progress,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconCopy,
  IconDownload,
  IconKey,
  IconLock,
  IconLockOpen,
} from '@tabler/icons-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { archiveApi, ArchiveRequestError, encryptionApi } from '../archive/api';
import { useSession } from '../session/session';
import { useSend } from '../session/SessionGate';
import type { EncryptionInfo } from './encryption';
import { EncryptionError, SecretInput } from './EncryptionGate';

const MIN_PASSWORD = 12;

export function EncryptionDialog({ opened, onClose }: { opened: boolean; onClose(): void }) {
  const { t } = useTranslation();
  /** A recovery key on the page that nobody has saved yet: closing would lose it. */
  const [recovery, setRecovery] = useState<string | null>(null);
  return (
    <Modal
      opened={opened}
      onClose={() => recovery === null && onClose()}
      withCloseButton={recovery === null}
      title={t('encryption.title')}
      size="lg"
    >
      {opened && <EncryptionPanel recovery={recovery} onRecovery={setRecovery} />}
    </Modal>
  );
}

function EncryptionPanel({
  recovery,
  onRecovery,
}: {
  recovery: string | null;
  onRecovery(key: string | null): void;
}) {
  const [info, setInfo] = useState<EncryptionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      encryptionApi.info().then(
        (next) => {
          setInfo(next);
          setError(null);
        },
        (e: unknown) => setError(e instanceof ArchiveRequestError ? e.code : 'generic'),
      ),
    [],
  );
  useEffect(() => void load(), [load]);
  const converting = info?.state === 'encrypting' || info?.state === 'decrypting';
  useEffect(() => {
    if (!converting) return;
    const timer = setInterval(() => void load(), 1000);
    return () => clearInterval(timer);
  }, [converting, load]);
  if (!info) return error ? <EncryptionError code={error} /> : <Loader size="sm" />;
  return (
    <Stack data-testid="encryption-dialog" data-state={info.state}>
      {recovery !== null && <RecoveryKey value={recovery} onSaved={() => onRecovery(null)} />}
      {converting && <Converting info={info} onResumed={setInfo} />}
      <EncryptionError code={error} />
      {recovery === null && info.state === 'off' && (
        <TurnOn
          onDone={(next, key) => {
            onRecovery(key);
            setInfo(next);
          }}
        />
      )}
      {recovery === null && info.state === 'open' && (
        <Manage info={info} onChange={setInfo} onRecovery={onRecovery} />
      )}
    </Stack>
  );
}

/** Shown once: it goes away only when someone says that it is kept somewhere. */
function RecoveryKey({ value, onSaved }: { value: string; onSaved(): void }) {
  const { t } = useTranslation();
  const [kept, setKept] = useState(false);
  return (
    <Alert
      color="orange"
      variant="light"
      icon={<IconKey />}
      title={t('encryption.recoveryTitle')}
      data-testid="recovery-key"
    >
      <Stack gap="sm">
        <Text size="sm">{t('encryption.recoveryText')}</Text>
        <Code block fz="md" data-testid="recovery-value">
          {value}
        </Code>
        <Group>
          <CopyButton value={value}>
            {({ copied, copy }) => (
              <Button size="xs" variant="light" leftSection={<IconCopy size={14} />} onClick={copy}>
                {copied ? t('users.copied') : t('users.copy')}
              </Button>
            )}
          </CopyButton>
        </Group>
        <Checkbox
          checked={kept}
          onChange={(e) => setKept(e.currentTarget.checked)}
          label={t('encryption.recoveryKept')}
          data-testid="check-recovery"
        />
        <Group justify="flex-end">
          <Button disabled={!kept} onClick={onSaved} data-testid="btn-recovery-done">
            {t('encryption.done')}
          </Button>
        </Group>
      </Stack>
    </Alert>
  );
}

function Converting({
  info,
  onResumed,
}: {
  info: EncryptionInfo;
  onResumed(info: EncryptionInfo): void;
}) {
  const { t } = useTranslation();
  const { done, total } = info.progress ?? { done: 0, total: 0 };
  const label = t(`encryption.${info.state}`);
  return (
    <Stack gap="xs">
      <Text size="sm" fw={600}>
        {label}
      </Text>
      <Progress value={total > 0 ? (done / total) * 100 : 0} aria-label={label} />
      <Text size="xs" c="dimmed">
        {t('encryption.converting')}
      </Text>
      {info.stopped && (
        <Alert color="red" variant="light" p="xs" data-testid="encryption-stopped">
          <Text size="sm">{t('encryption.stopped')}</Text>
          <Button
            mt="xs"
            size="compact-sm"
            onClick={() => void encryptionApi.resume().then(onResumed, () => undefined)}
          >
            {t('encryption.resume')}
          </Button>
        </Alert>
      )}
    </Stack>
  );
}

function TurnOn({ onDone }: { onDone(info: EncryptionInfo, recovery: string): void }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [aware, setAware] = useState(false);
  const { busy, error, send } = useSend();
  const submit = (event: FormEvent) =>
    send(event, async () => {
      const { recovery, ...info } = await encryptionApi.turnOn(password);
      onDone(info, recovery);
    });
  return (
    <form onSubmit={(event) => void submit(event)}>
      <Stack>
        <Text size="sm">{t('encryption.text')}</Text>
        <Alert color="orange" variant="light" icon={<IconAlertTriangle />} p="sm">
          <Text size="sm">{t('encryption.warning')}</Text>
        </Alert>
        <Title order={3} size="h5">
          {t('encryption.copyTitle')}
        </Title>
        <Text size="sm">{t('encryption.copyText')}</Text>
        <Group>
          <Button
            component="a"
            href={archiveApi.backupUrl()}
            download
            variant="default"
            leftSection={<IconDownload size={16} />}
            data-testid="btn-encryption-copy"
          >
            {t('backup.download')}
          </Button>
        </Group>
        <Title order={3} size="h5">
          {t('encryption.passwordTitle')}
        </Title>
        <NewPassword
          password={password}
          again={again}
          onPassword={setPassword}
          onAgain={setAgain}
        />
        <Checkbox
          checked={aware}
          onChange={(e) => setAware(e.currentTarget.checked)}
          label={t('encryption.aware')}
          data-testid="check-aware"
        />
        <EncryptionError code={error} />
        <Group justify="flex-end">
          <Button
            type="submit"
            loading={busy}
            disabled={!aware || password.length < MIN_PASSWORD || password !== again}
            leftSection={<IconLock size={16} />}
            data-testid="btn-encrypt"
          >
            {t('encryption.turnOn')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function NewPassword({
  password,
  again,
  onPassword,
  onAgain,
}: {
  password: string;
  again: string;
  onPassword(value: string): void;
  onAgain(value: string): void;
}) {
  const { t } = useTranslation();
  const { team } = useSession();
  return (
    <>
      <PasswordInput
        label={t('session.newPassword')}
        description={`${t('encryption.passwordHelp')}${team ? ` ${t('encryption.passwordTeam')}` : ''}`}
        value={password}
        onChange={(e) => onPassword(e.currentTarget.value)}
        autoComplete="new-password"
        data-testid="input-archive-password"
      />
      <PasswordInput
        label={t('session.repeatPassword')}
        value={again}
        onChange={(e) => onAgain(e.currentTarget.value)}
        error={again !== '' && again !== password ? t('session.different') : undefined}
        autoComplete="new-password"
        data-testid="input-archive-again"
      />
    </>
  );
}

const ACTIONS = [
  { action: 'password', Icon: IconLock },
  { action: 'recovery', Icon: IconKey },
  { action: 'off', Icon: IconLockOpen },
] as const;
type Action = (typeof ACTIONS)[number]['action'];

function Manage({
  info,
  onChange,
  onRecovery,
}: {
  info: EncryptionInfo;
  onChange(info: EncryptionInfo): void;
  onRecovery(key: string): void;
}) {
  const { t } = useTranslation();
  const [action, setAction] = useState<Action | null>(null);
  const [changed, setChanged] = useState(false);
  const start = (next: Action) => {
    setAction(action === next ? null : next);
    setChanged(false);
  };
  return (
    <>
      <Alert color="teal" variant="light" icon={<IconLock />} p="sm">
        <Text size="sm">{t('encryption.on')}</Text>
      </Alert>
      {info.fromFile && (
        <Text size="sm" data-testid="encryption-file">
          {t('encryption.fromFile')}
        </Text>
      )}
      {changed && (
        <Alert color="teal" variant="light" p="xs" data-testid="encryption-changed">
          <Text size="sm">{t('encryption.changed')}</Text>
        </Alert>
      )}
      <Group gap="xs">
        {ACTIONS.map(({ action: what, Icon }) => (
          <Button
            key={what}
            variant={action === what ? 'filled' : 'default'}
            color={action === what && what === 'off' ? 'red' : undefined}
            size="xs"
            leftSection={<Icon size={14} />}
            onClick={() => start(what)}
            aria-expanded={action === what}
            data-testid={`btn-encryption-${what}`}
          >
            {t(`encryption.action.${what}`)}
          </Button>
        ))}
      </Group>
      {action && (
        <>
          <Divider />
          <ActionForm
            key={action}
            action={action}
            onDone={(next, recovery) => {
              setAction(null);
              if (next) onChange(next);
              if (recovery) onRecovery(recovery);
              setChanged(action === 'password');
            }}
          />
        </>
      )}
    </>
  );
}

function ActionForm({
  action,
  onDone,
}: {
  action: Action;
  onDone(info: EncryptionInfo | null, recovery?: string): void;
}) {
  const { t } = useTranslation();
  const [secret, setSecret] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const { busy, error, send } = useSend();
  const submit = (event: FormEvent) =>
    send(event, async () => {
      if (action === 'password') onDone(await encryptionApi.changePassword(secret, password));
      else if (action === 'off') onDone(await encryptionApi.turnOff(secret));
      else onDone(null, (await encryptionApi.newRecovery(secret)).recovery);
    });
  const ready =
    secret !== '' &&
    (action !== 'password' || (password.length >= MIN_PASSWORD && password === again));
  return (
    <form onSubmit={(event) => void submit(event)}>
      <Stack>
        <Text size="sm">{t(`encryption.actionText.${action}`)}</Text>
        <SecretInput value={secret} onChange={setSecret} autoFocus />
        {action === 'password' && (
          <NewPassword
            password={password}
            again={again}
            onPassword={setPassword}
            onAgain={setAgain}
          />
        )}
        <EncryptionError code={error} />
        <Group justify="flex-end">
          <Button
            type="submit"
            loading={busy}
            disabled={!ready}
            color={action === 'off' ? 'red' : undefined}
            data-testid="btn-encryption-confirm"
          >
            {t(`encryption.action.${action}`)}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
