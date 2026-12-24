// Who sees a client on a server for a team (#104): everyone, or only some users. The
// administrators always see it.

import { Button, Checkbox, Group, Loader, Modal, Radio, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { archiveApi, ArchiveRequestError, sessionApi, type ClientSummary } from '../archive/api';
import { SessionError } from './SessionGate';
import type { UserSummary } from './session';

export function AccessDialog({
  client,
  onClose,
  onSaved,
}: {
  client: ClientSummary | null;
  onClose(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      opened={client !== null}
      onClose={onClose}
      title={t('access.title', { name: client?.name ?? '' })}
    >
      {client && (
        <AccessPanel key={client.id} client={client} onClose={onClose} onSaved={onSaved} />
      )}
    </Modal>
  );
}

function AccessPanel({
  client,
  onClose,
  onSaved,
}: {
  client: ClientSummary;
  onClose(): void;
  onSaved(): void;
}) {
  const { t } = useTranslation();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [some, setSome] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(e instanceof ArchiveRequestError ? e.code : 'error');
  useEffect(() => {
    let alive = true;
    Promise.all([sessionApi.users(), archiveApi.index(client.id)]).then(([all, index]) => {
      if (!alive) return;
      const others = all.filter((u) => u.role !== 'admin');
      setUsers(others);
      setSome(index.access !== undefined);
      // A user deleted in the meantime goes away from the list at the next change.
      setChosen((index.access ?? []).filter((id) => all.some((u) => u.id === id)));
    }, fail);
    return () => {
      alive = false;
    };
  }, [client.id]);
  const save = async () => {
    setBusy(true);
    try {
      await archiveApi.setAccess(client.id, some ? chosen : null);
      onSaved();
      onClose();
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  if (!users) return error ? <SessionError code={error} /> : <Loader size="sm" />;
  return (
    <Stack data-testid="access-dialog">
      <Radio.Group value={some ? 'some' : 'all'} onChange={(v) => setSome(v === 'some')}>
        <Stack gap="xs">
          <Radio value="all" label={t('access.all')} data-testid="access-all" />
          <Radio value="some" label={t('access.some')} data-testid="access-some" />
        </Stack>
      </Radio.Group>
      {some && (
        <Checkbox.Group value={chosen} onChange={setChosen}>
          <Stack gap="xs" pl="lg">
            {users.length === 0 && (
              <Text size="sm" c="dimmed">
                {t('access.nobody')}
              </Text>
            )}
            {users.map((user) => (
              <Checkbox
                key={user.id}
                value={user.id}
                label={`${user.name} · ${t(`session.role.${user.role}`)}`}
                data-testid="access-user"
                data-user={user.name}
              />
            ))}
          </Stack>
        </Checkbox.Group>
      )}
      <Text size="xs" c="dimmed">
        {t('access.admins')}
      </Text>
      <SessionError code={error} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>
          {t('detection.cancel')}
        </Button>
        <Button loading={busy} onClick={() => void save()} data-testid="btn-access-save">
          {t('access.save')}
        </Button>
      </Group>
    </Stack>
  );
}
