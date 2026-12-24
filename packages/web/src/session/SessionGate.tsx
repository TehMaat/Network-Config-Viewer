// What stands between the page and the app on a server for a team (#104): the access with name,
// password and code, and the first access, which changes the password and connects the phone.
// On one's own computer the app opens at once.

import {
  Alert,
  Button,
  Center,
  Code,
  Group,
  Loader,
  Modal,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconNetwork } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { encode } from 'uqr';
import { ArchiveRequestError, sessionApi } from '../archive/api';
import { ColorSchemeSwitch } from '../components/ColorSchemeSwitch';
import { LanguageSwitch } from '../components/LanguageSwitch';
import {
  LOCAL_SESSION,
  onLoginNeeded,
  SessionContext,
  sessionValue,
  type SessionInfo,
} from './session';

/** A command, the same in every language. */
const ADD_COMMAND = 'docker compose -f compose.server.yaml exec app node server/users-cli.js add …';

const errorCode = (error: unknown) => (error instanceof ArchiveRequestError ? error.code : 'error');

export function SessionGate({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<SessionInfo | null>(null);
  /** The session has ended while the app was open: who waits for the new access. */
  const [waiting, setWaiting] = useState<{ done(): void } | null>(null);
  useEffect(() => {
    void sessionApi.info().then(setInfo);
  }, []);
  const inside = info?.mode === 'server' && info.user !== null && info.pending.length === 0;
  useEffect(() => {
    if (!inside) return;
    return onLoginNeeded(() => new Promise((resolve) => setWaiting({ done: resolve })));
  }, [inside]);

  const user = info?.mode === 'server' ? info.user : null;
  const value = useMemo(() => (user ? sessionValue(user) : LOCAL_SESSION), [user]);
  if (!info) {
    return (
      <Center h="100dvh">
        <Loader />
      </Center>
    );
  }
  if (info.mode === 'local') return children;
  if (!user || info.pending.length > 0) {
    return (
      <Page>
        <Access info={info} onChange={setInfo} />
      </Page>
    );
  }
  return (
    <SessionContext.Provider value={value}>
      {children}
      <Again
        opened={waiting !== null}
        name={user.name}
        onDone={(next) => {
          // Someone else, or a new first access: their app starts from the beginning.
          if (next.mode !== 'server' || next.user?.id !== user.id || next.pending.length > 0) {
            window.location.reload();
            return;
          }
          setInfo(next);
          waiting?.done();
          setWaiting(null);
        }}
      />
    </SessionContext.Provider>
  );
}

function Page({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <Center mih="100dvh" p="md">
      <Stack w="100%" maw={420} gap="md">
        <Group justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap">
            <IconNetwork size={26} color="var(--mantine-primary-color-filled)" aria-hidden />
            <Text fw={700}>{t('app.title')}</Text>
          </Group>
          <Group gap="xs" wrap="nowrap">
            <ColorSchemeSwitch />
            <LanguageSwitch />
          </Group>
        </Group>
        <Paper withBorder radius="lg" p="lg">
          {children}
        </Paper>
      </Stack>
    </Center>
  );
}

function Access({
  info,
  onChange,
}: {
  info: Extract<SessionInfo, { mode: 'server' }>;
  onChange(info: SessionInfo): void;
}) {
  const { t } = useTranslation();
  // Just typed, so that the first access does not ask for it again.
  const [given, setGiven] = useState('');
  if (!info.user) {
    return (
      <Stack>
        <Title order={1} size="h3">
          {t('session.login')}
        </Title>
        {info.noUsers && (
          <Alert color="blue" variant="light" data-testid="no-users">
            <Text size="sm">{t('session.noUsers')}</Text>
            <Code block mt="xs">
              {ADD_COMMAND}
            </Code>
          </Alert>
        )}
        <LoginForm
          onDone={(next, password) => {
            setGiven(password);
            onChange(next);
          }}
        />
      </Stack>
    );
  }
  const step = info.pending[0];
  return (
    <Stack data-testid="first-access" data-step={step}>
      <Title order={1} size="h3">
        {t('session.firstAccess', { name: info.user.name })}
      </Title>
      {step === 'password' ? (
        <PasswordForm given={given} onDone={onChange} />
      ) : (
        <CodeForm onDone={onChange} />
      )}
      <Button
        variant="subtle"
        size="xs"
        onClick={() => void sessionApi.logout().finally(() => window.location.reload())}
        data-testid="btn-first-leave"
      >
        {t('session.logout')}
      </Button>
    </Stack>
  );
}

/** The access asked again over the page, which stays as it is. */
function Again({
  opened,
  name,
  onDone,
}: {
  opened: boolean;
  name: string;
  onDone(info: SessionInfo): void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={opened}
      onClose={() => undefined}
      withCloseButton={false}
      closeOnEscape={false}
      closeOnClickOutside={false}
      title={t('session.expired')}
      zIndex={1000}
    >
      <Stack data-testid="session-expired">
        <Text size="sm">{t('session.expiredText')}</Text>
        {opened && <LoginForm name={name} onDone={onDone} />}
      </Stack>
    </Modal>
  );
}

export function SessionError({ code }: { code: string | null }) {
  const { t } = useTranslation();
  if (!code) return null;
  return (
    <Alert color="red" variant="light" p="xs" data-testid="session-error" data-error={code}>
      <Text size="sm">
        {t(`session.error.${code}`, { defaultValue: t('session.error.generic') })}
      </Text>
    </Alert>
  );
}

/** A form that sends one thing at a time, and says what went wrong. */
export function useSend() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (event: FormEvent, action: () => Promise<void>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorCode(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, send };
}

function LoginForm({
  name: initial = '',
  onDone,
}: {
  name?: string;
  onDone(info: SessionInfo, password: string): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [askCode, setAskCode] = useState(false);
  const { busy, error, setError, send } = useSend();
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (askCode) codeInput.current?.focus();
  }, [askCode]);
  const submit = (event: FormEvent) =>
    send(event, async () => {
      try {
        onDone(await sessionApi.login(name, password, askCode ? code : undefined), password);
      } catch (e) {
        if (errorCode(e) !== 'code-needed') throw e;
        setAskCode(true);
      }
    });
  return (
    <form onSubmit={(event) => void submit(event)} data-testid="login">
      <Stack>
        <TextInput
          label={t('session.name')}
          value={name}
          onChange={(e) => {
            setName(e.currentTarget.value);
            setAskCode(false);
          }}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={!initial}
          data-testid="input-login-name"
        />
        <PasswordInput
          label={t('session.password')}
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          autoComplete="current-password"
          autoFocus={Boolean(initial)}
          data-testid="input-login-password"
        />
        {askCode && (
          <CodeInput
            inputRef={codeInput}
            value={code}
            onChange={(value) => {
              setCode(value);
              setError(null);
            }}
          />
        )}
        <SessionError code={error} />
        <Button
          type="submit"
          loading={busy}
          disabled={!name.trim() || !password || (askCode && code.length < 6)}
          data-testid="btn-login"
        >
          {t('session.enter')}
        </Button>
      </Stack>
    </form>
  );
}

function CodeInput({
  value,
  onChange,
  inputRef,
}: {
  value: string;
  onChange(value: string): void;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation();
  return (
    <TextInput
      ref={inputRef}
      label={t('session.code')}
      description={t('session.codeHelp')}
      value={value}
      onChange={(e) => onChange(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))}
      inputMode="numeric"
      autoComplete="one-time-code"
      data-testid="input-login-code"
    />
  );
}

/** A new password, typed twice; "given" is the current one when it has just been typed. */
export function PasswordForm({
  given,
  onDone,
}: {
  given?: string;
  onDone(info: SessionInfo): void;
}) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const { busy, error, send } = useSend();
  const different = again !== '' && again !== password;
  const submit = (event: FormEvent) =>
    send(event, async () => onDone(await sessionApi.changePassword(given || current, password)));
  return (
    <form onSubmit={(event) => void submit(event)}>
      <Stack>
        {given !== undefined && <Text size="sm">{t('session.passwordStep')}</Text>}
        {!given && (
          <PasswordInput
            label={t('session.currentPassword')}
            value={current}
            onChange={(e) => setCurrent(e.currentTarget.value)}
            autoComplete="current-password"
            data-testid="input-current-password"
          />
        )}
        <PasswordInput
          label={t('session.newPassword')}
          description={t('session.passwordHelp')}
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          autoComplete="new-password"
          data-testid="input-new-password"
        />
        <PasswordInput
          label={t('session.repeatPassword')}
          value={again}
          onChange={(e) => setAgain(e.currentTarget.value)}
          error={different ? t('session.different') : undefined}
          autoComplete="new-password"
          data-testid="input-repeat-password"
        />
        <SessionError code={error} />
        <Button
          type="submit"
          loading={busy}
          disabled={!(given || current) || password.length < 12 || again !== password}
          data-testid="btn-password"
        >
          {t('session.savePassword')}
        </Button>
      </Stack>
    </form>
  );
}

/** The QR code for the authenticator app, drawn here: the secret goes to nobody. */
function CodeForm({ onDone }: { onDone(info: SessionInfo): void }) {
  const { t } = useTranslation();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const { busy, error, setError, send } = useSend();
  useEffect(() => {
    sessionApi.newCode().then(setSetup, (e: unknown) => setError(errorCode(e)));
  }, [setError]);
  const submit = (event: FormEvent) =>
    send(event, async () => onDone(await sessionApi.confirmCode(code)));
  return (
    <form onSubmit={(event) => void submit(event)}>
      <Stack>
        <Text size="sm">{t('session.codeStep')}</Text>
        {setup && (
          <Stack align="center" gap="xs">
            <QrCode text={setup.uri} label={t('session.qr')} />
            <Text size="xs" c="dimmed">
              {t('session.secret')}
            </Text>
            <Code data-testid="totp-secret">{setup.secret.match(/.{1,4}/g)?.join(' ')}</Code>
          </Stack>
        )}
        <CodeInput value={code} onChange={setCode} />
        <SessionError code={error} />
        <Button
          type="submit"
          loading={busy}
          disabled={!setup || code.length < 6}
          data-testid="btn-code"
        >
          {t('session.confirmCode')}
        </Button>
      </Stack>
    </form>
  );
}

function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { data, size } = encode(text, { border: 2 });
    const path = data
      .flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])))
      .join('');
    return { size, path };
  }, [text]);
  // Always dark on white, also with the dark theme: many phones do not read it otherwise.
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={220}
      height={220}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className="ncv-qr"
      data-testid="totp-qr"
    >
      <path d={path} />
    </svg>
  );
}
