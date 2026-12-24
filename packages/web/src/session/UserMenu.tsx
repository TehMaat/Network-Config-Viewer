// The user in the header of a server for a team (#104): their password, the users and the exit.

import { Button, Group, Menu, Modal, Stack, Text } from '@mantine/core';
import { IconKey, IconLogout, IconUserCircle, IconUsers } from '@tabler/icons-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sessionApi } from '../archive/api';
import { PasswordForm } from './SessionGate';
import { useSession, writeEverything } from './session';
import { UsersDialog } from './UsersDialog';

export function UserMenu({ unsavedCount }: { unsavedCount: number }) {
  const { t } = useTranslation();
  const { user, isAdmin } = useSession();
  const [open, setOpen] = useState<'password' | 'users' | 'leave' | null>(null);
  if (!user) return null;
  const close = () => setOpen(null);
  const leave = async () => {
    await writeEverything();
    await sessionApi.logout().catch(() => undefined);
    window.location.reload();
  };
  return (
    <>
      <Menu position="bottom-end" width={240}>
        <Menu.Target>
          <Button
            variant="default"
            size="xs"
            leftSection={<IconUserCircle size={16} />}
            data-testid="user-menu"
            data-role={user.role}
          >
            <Text span size="xs" truncate="end" maw={140}>
              {user.name}
            </Text>
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Label>{t(`session.role.${user.role}`)}</Menu.Label>
          {isAdmin && (
            <Menu.Item
              leftSection={<IconUsers size={14} />}
              onClick={() => setOpen('users')}
              data-testid="btn-users"
            >
              {t('users.title')}
            </Menu.Item>
          )}
          <Menu.Item
            leftSection={<IconKey size={14} />}
            onClick={() => setOpen('password')}
            data-testid="btn-change-password"
          >
            {t('session.changePassword')}
          </Menu.Item>
          <Menu.Item
            leftSection={<IconLogout size={14} />}
            onClick={() => (unsavedCount > 0 ? setOpen('leave') : void leave())}
            data-testid="btn-logout"
          >
            {t('session.logout')}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <Modal opened={open === 'password'} onClose={close} title={t('session.changePassword')}>
        <PasswordForm onDone={close} />
      </Modal>
      <Modal opened={open === 'leave'} onClose={close} title={t('clients.switchTitle')}>
        <Stack>
          <Text size="sm">{t('session.leaveText', { count: unsavedCount })}</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              {t('detection.cancel')}
            </Button>
            <Button color="red" onClick={() => void leave()} data-testid="btn-logout-confirm">
              {t('session.logout')}
            </Button>
          </Group>
        </Stack>
      </Modal>
      <UsersDialog opened={open === 'users'} onClose={close} />
    </>
  );
}
