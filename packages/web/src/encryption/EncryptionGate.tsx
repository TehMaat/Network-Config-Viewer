// An encrypted archive after a start of the server (#139): nothing is shown until someone gives
// the password. On a server for a team only an administrator can; the page of the others goes on
// by itself when it is open.

import {
  Alert,
  Button,
  Center,
  Loader,
  Modal,
  PasswordInput,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { encryptionApi, sessionApi } from '../archive/api';
import { useSession } from '../session/session';
import { Page, useSend } from '../session/SessionGate';
import { onArchiveClosed } from './encryption';

/** How often who waits asks if the archive is open. */
const ASK_EVERY = 4000;

export function EncryptionGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  /** Null until the server says how the archive is. */
  const [closed, setClosed] = useState<boolean | null>(null);
  /** Closed while the app was open: who waits for it. */
  const [waiting, setWaiting] = useState<{ done(): void } | null>(null);
  useEffect(() => {
    // Without the server of the app there is no archive.
    encryptionApi.info().then(
      (info) => setClosed(info.state === 'closed'),
      () => setClosed(false),
    );
  }, []);
  useEffect(() => {
    if (closed !== false) return;
    return onArchiveClosed(() => new Promise((resolve) => setWaiting({ done: resolve })));
  }, [closed]);
  if (closed === null) {
    return (
      <Center h="100dvh">
        <Loader />
      </Center>
    );
  }
  if (closed) {
    return (
      <Page>
        <Stack>
          <Title order={1} size="h3">
            {t('encryption.closed')}
          </Title>
          <OpenArchive onDone={() => setClosed(false)} />
        </Stack>
      </Page>
    );
  }
  return (
    <>
      {children}
      <Modal
        opened={waiting !== null}
        onClose={() => undefined}
        withCloseButton={false}
        closeOnEscape={false}
        closeOnClickOutside={false}
        title={t('encryption.closed')}
        zIndex={900}
      >
        {waiting && (
          <OpenArchive
            onDone={() => {
              waiting.done();
              setWaiting(null);
            }}
          />
        )}
      </Modal>
    </>
  );
}

function OpenArchive({ onDone }: { onDone(): void }) {
  const { t } = useTranslation();
  const { team, isAdmin } = useSession();
  const [secret, setSecret] = useState('');
  const { busy, error, send } = useSend();
  useEffect(() => {
    let alive = true;
    // Someone else may open it.
    const timer = setInterval(() => {
      encryptionApi.info().then(
        (info) => alive && info.state !== 'closed' && onDone(),
        () => undefined,
      );
    }, ASK_EVERY);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // The same question for the whole life of the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const submit = (event: FormEvent) =>
    send(event, async () => {
      await encryptionApi.open(secret);
      onDone();
    });
  const leave = team && (
    <Button
      variant="subtle"
      size="xs"
      onClick={() => void sessionApi.logout().finally(() => window.location.reload())}
    >
      {t('session.logout')}
    </Button>
  );
  if (!isAdmin) {
    return (
      <Stack data-testid="archive-closed" data-role="other">
        <Text size="sm">{t('encryption.closedOthers')}</Text>
        {leave}
      </Stack>
    );
  }
  return (
    <form onSubmit={(event) => void submit(event)} data-testid="archive-closed" data-role="admin">
      <Stack>
        <Text size="sm">{t('encryption.closedText')}</Text>
        <SecretInput value={secret} onChange={setSecret} autoFocus />
        <EncryptionError code={error} />
        <Button type="submit" loading={busy} disabled={!secret} data-testid="btn-archive-open">
          {t('encryption.open')}
        </Button>
        {leave}
      </Stack>
    </form>
  );
}

/** The password of the archive, or its recovery key: the same field for both. */
export function SecretInput({
  value,
  onChange,
  label,
  autoFocus,
}: {
  value: string;
  onChange(value: string): void;
  label?: string;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <PasswordInput
      label={label ?? t('encryption.secret')}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value)}
      // Never the password of the user, that the browser may know.
      autoComplete="off"
      autoFocus={autoFocus}
      data-testid="input-archive-secret"
    />
  );
}

export function EncryptionError({ code }: { code: string | null }) {
  const { t } = useTranslation();
  if (!code) return null;
  return (
    <Alert color="red" variant="light" p="xs" data-testid="encryption-error" data-error={code}>
      <Text size="sm">
        {t(`encryption.error.${code}`, { defaultValue: t('encryption.error.generic') })}
      </Text>
    </Alert>
  );
}
