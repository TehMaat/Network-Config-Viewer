// The users of the server (#104), for the administrators: who they are and what they may do. A
// new user gets a password shown only once, which they change at the first access.

import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  CopyButton,
  Group,
  Loader,
  Modal,
  NativeSelect,
  Stack,
  Table,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconCopy, IconKey, IconTrash, IconUserCancel, IconUserCheck } from '@tabler/icons-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArchiveRequestError, sessionApi } from '../archive/api';
import { SessionError } from './SessionGate';
import { ROLES, useSession, type Role, type UserSummary } from './session';

const SHORT = { dateStyle: 'short', timeStyle: 'short' } as const;

type Confirm = { user: UserSummary; action: 'reset' | 'remove' };

export function UsersDialog({ opened, onClose }: { opened: boolean; onClose(): void }) {
  const { t } = useTranslation();
  return (
    <Modal opened={opened} onClose={onClose} title={t('users.title')} size="xl">
      {opened && <UsersPanel />}
    </Modal>
  );
}

function UsersPanel() {
  const { t, i18n } = useTranslation();
  const { user: me } = useSession();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [given, setGiven] = useState<{ name: string; password: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('editor');

  const load = useCallback(() => sessionApi.users().then(setUsers), []);
  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy(true);
      setError(null);
      try {
        await action();
      } catch (e) {
        setError(e instanceof ArchiveRequestError ? e.code : 'error');
      }
      await load().catch(() => undefined);
      setBusy(false);
    },
    [load],
  );
  useEffect(() => {
    sessionApi
      .users()
      .then(setUsers, (e: unknown) =>
        setError(e instanceof ArchiveRequestError ? e.code : 'error'),
      );
  }, []);

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    void run(async () => {
      const { user, password } = await sessionApi.addUser(name, role);
      setGiven({ name: user.name, password });
      setName('');
    });
  };
  const roles = ROLES.map((r) => ({ value: r, label: t(`session.role.${r}`) }));
  return (
    <Stack data-testid="users-dialog">
      <form onSubmit={add}>
        <Group align="flex-end" gap="sm">
          <TextInput
            label={t('users.name')}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={64}
            flex={1}
            miw={180}
            data-testid="input-user-name"
          />
          <NativeSelect
            label={t('users.role')}
            value={role}
            onChange={(e) => setRole(e.currentTarget.value as Role)}
            data={roles}
            data-testid="select-new-role"
          />
          <Button type="submit" loading={busy} disabled={!name.trim()} data-testid="btn-user-add">
            {t('users.add')}
          </Button>
        </Group>
      </form>
      <Text size="xs" c="dimmed">
        {t(`users.roleHelp.${role}`)}
      </Text>
      <SessionError code={error} />
      {given && (
        <Alert
          color="teal"
          variant="light"
          withCloseButton
          closeButtonLabel={t('clients.dismiss')}
          onClose={() => setGiven(null)}
          title={t('users.givenTitle', { name: given.name })}
          data-testid="given-password"
        >
          <Group gap="xs">
            <Code fz="md">{given.password}</Code>
            <CopyButton value={given.password}>
              {({ copied, copy }) => (
                <Button
                  size="compact-xs"
                  variant="light"
                  leftSection={<IconCopy size={12} />}
                  onClick={copy}
                >
                  {copied ? t('users.copied') : t('users.copy')}
                </Button>
              )}
            </CopyButton>
          </Group>
          <Text size="xs" mt={6}>
            {t('users.givenText')}
          </Text>
        </Alert>
      )}
      {confirm && (
        <Alert color="orange" variant="light" data-testid="user-confirm">
          <Text size="sm">{t(`users.${confirm.action}Text`, { name: confirm.user.name })}</Text>
          <Group mt="xs" gap="xs">
            <Button
              size="compact-sm"
              color="red"
              onClick={() => {
                const { user, action } = confirm;
                setConfirm(null);
                void run(async () => {
                  if (action === 'remove') return sessionApi.removeUser(user.id);
                  const { password } = await sessionApi.resetUser(user.id);
                  setGiven({ name: user.name, password });
                });
              }}
              data-testid="btn-user-confirm"
            >
              {t(`users.${confirm.action}`)}
            </Button>
            <Button size="compact-sm" variant="default" onClick={() => setConfirm(null)}>
              {t('detection.cancel')}
            </Button>
          </Group>
        </Alert>
      )}
      {!users ? (
        !error && <Loader size="sm" />
      ) : (
        <Table.ScrollContainer minWidth={560}>
          <Table verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('users.name')}</Table.Th>
                <Table.Th>{t('users.role')}</Table.Th>
                <Table.Th>{t('users.lastLogin')}</Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {users.map((user) => (
                <Table.Tr
                  key={user.id}
                  data-testid="user-row"
                  data-user={user.name}
                  data-role={user.role}
                >
                  <Table.Td>
                    <Group gap={6}>
                      <Text size="sm" fw={600} c={user.disabled ? 'dimmed' : undefined}>
                        {user.name}
                      </Text>
                      {user.id === me?.id && (
                        <Badge size="xs" variant="light" tt="none">
                          {t('users.you')}
                        </Badge>
                      )}
                      {user.disabled && (
                        <Badge size="xs" variant="light" color="red" tt="none">
                          {t('users.disabled')}
                        </Badge>
                      )}
                      {user.pending && (
                        <Badge size="xs" variant="light" color="orange" tt="none">
                          {t('users.pending')}
                        </Badge>
                      )}
                    </Group>
                  </Table.Td>
                  <Table.Td>
                    <NativeSelect
                      size="xs"
                      aria-label={t('users.roleOf', { name: user.name })}
                      value={user.role}
                      disabled={busy || user.id === me?.id}
                      onChange={(e) => {
                        const next = e.currentTarget.value as Role;
                        void run(() => sessionApi.editUser(user.id, { role: next }));
                      }}
                      data={roles}
                      data-testid="select-role"
                    />
                  </Table.Td>
                  <Table.Td>
                    <Text size="xs" c="dimmed">
                      {user.lastLoginAt
                        ? new Date(user.lastLoginAt).toLocaleString(i18n.language, SHORT)
                        : t('users.never')}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    {user.id !== me?.id && (
                      <Group gap={4} justify="flex-end" wrap="nowrap">
                        <Action
                          label={t('users.reset')}
                          onClick={() => setConfirm({ user, action: 'reset' })}
                          testId="btn-user-reset"
                        >
                          <IconKey size={16} />
                        </Action>
                        <Action
                          label={user.disabled ? t('users.enable') : t('users.disable')}
                          onClick={() =>
                            void run(() =>
                              sessionApi.editUser(user.id, { disabled: !user.disabled }),
                            )
                          }
                          testId="btn-user-disable"
                        >
                          {user.disabled ? (
                            <IconUserCheck size={16} />
                          ) : (
                            <IconUserCancel size={16} />
                          )}
                        </Action>
                        <Action
                          label={t('users.remove')}
                          onClick={() => setConfirm({ user, action: 'remove' })}
                          testId="btn-user-remove"
                        >
                          <IconTrash size={16} />
                        </Action>
                      </Group>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Stack>
  );
}

function Action({
  label,
  onClick,
  testId,
  children,
}: {
  label: string;
  onClick(): void;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Tooltip label={label}>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={label}
        onClick={onClick}
        data-testid={testId}
      >
        {children}
      </ActionIcon>
    </Tooltip>
  );
}
