// The devices of the client that the server reads over SSH (#108) or with their API (#112): the
// list, how to get in, and how each reading is going. The passwords and the tokens typed stay in
// the page while the client is open.

import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  PasswordInput,
  SimpleGrid,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import {
  IconKey,
  IconPencil,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react';
import { deviceFile, hasOwnLogin, isApplicationKind, livePort, type LiveDevice } from '@ncv/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeviceCredentials, FileRecord } from '../archive/api';
import type { DevicesDocument } from '../archive/useDevices';
import type { FileEntry } from '../state/files';
import type { DeviceGroup } from '../state/groups';
import { DeviceForm } from './DeviceForm';
import { suggestedDevices } from './suggest';
import { useReadings, type Progress } from './useReadings';

/** The call for the configuration of a FortiGate: not every token may make it. */
const BACKUP = '/api/v2/monitor/system/config/backup';

interface Props {
  client: string;
  document: DevicesDocument;
  groups: readonly DeviceGroup[];
  files: readonly FileEntry[];
  opened: boolean;
  onClose(): void;
  /** The server has saved a file in the client. */
  onRead(client: string, record: FileRecord): Promise<void>;
}

export function ReadDevices({ client, document, groups, files, opened, onClose, onRead }: Props) {
  const { t, i18n } = useTranslation();
  const readings = useReadings(client, onRead);
  const { progress, busy, saved, canSave, refreshSaved } = readings;
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [enable, setEnable] = useState('');
  /** The tokens and the applications of the APIs, by device. */
  const [logins, setLogins] = useState<Record<string, DeviceCredentials>>({});
  const [save, setSave] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const [editing, setEditing] = useState<LiveDevice | 'new' | null>(null);
  const { update, flush, doc, state } = document;
  const devices = useMemo(
    () =>
      [...(doc.devices ?? [])].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }),
      ),
    [doc],
  );
  const suggestions = useMemo(
    () => (opened ? suggestedDevices(groups, devices) : []),
    [opened, groups, devices],
  );
  // When each device was read the last time.
  const lastRead = useMemo(() => {
    const out = new Map<string, string>();
    for (const f of files) {
      if (f.type !== 'text' || !f.archived?.device) continue;
      const { device, addedAt } = f.archived;
      if (addedAt > (out.get(device) ?? '')) out.set(device, addedAt);
    }
    return out;
  }, [files]);

  // A new address or a new key of the host makes a saved password no longer good.
  useEffect(() => {
    if (opened && state === 'saved') void refreshSaved();
  }, [opened, state, doc, refreshSaved]);

  const change = useCallback(
    (next: (devices: LiveDevice[]) => LiveDevice[]) =>
      update((file) => deviceFile(next(file.devices ?? []))),
    [update],
  );

  const start = async (list: readonly LiveDevice[]) => {
    const typed = user.trim() && password ? { user: user.trim(), password } : null;
    const without = list.filter((d) => !(d.id in saved) && !(d.id in logins));
    // Some get in only with what is their own, the others also with user and password.
    const needsOwn = without.find((d) => hasOwnLogin(d.kind));
    if (needsOwn) {
      const what = isApplicationKind(needsOwn.kind)
        ? 'live.missingApplication'
        : 'live.missingToken';
      setMissing(t(what, { name: needsOwn.name }));
      return;
    }
    if (!typed && without.length > 0) {
      setMissing(t('live.missing'));
      return;
    }
    setMissing(null);
    // The server reads the list as it is saved.
    await flush();
    await readings.read(list, typed && { ...typed, ...(enable ? { enable } : {}) }, logins, save);
  };

  // The keys shown by the hosts and not confirmed yet.
  const needsPassword = missing !== null && missing === t('live.missing');
  const keys = new Map(
    devices.flatMap((d): [string, string][] => {
      const p = progress[d.id];
      return p?.state === 'failed' && p.error === 'host-key-new' && p.hostKey && !d.hostKey
        ? [[d.id, p.hostKey.fingerprint]]
        : [];
    }),
  );
  const confirm = async (ids: readonly string[]) => {
    const confirmed = (d: LiveDevice) =>
      ids.includes(d.id) && keys.has(d.id) ? { ...d, hostKey: keys.get(d.id)! } : d;
    change((all) => all.map(confirmed));
    await start(devices.filter((d) => ids.includes(d.id)).map(confirmed));
  };

  const status = (d: LiveDevice) => {
    const p = progress[d.id];
    const last = lastRead.get(d.id);
    if (p) {
      return (
        <Status
          progress={p}
          canConfirm={keys.has(d.id) && !busy}
          onConfirm={() => void confirm([d.id])}
        />
      );
    }
    return (
      <Text size="xs" c="dimmed">
        {last
          ? t('live.lastRead', {
              date: new Date(last).toLocaleString(i18n.language, {
                dateStyle: 'short',
                timeStyle: 'short',
              }),
            })
          : t('live.neverRead')}
      </Text>
    );
  };

  return (
    <Modal opened={opened} onClose={onClose} title={t('live.title')} size="xl">
      {editing ? (
        <DeviceForm
          device={editing === 'new' ? null : editing}
          onCancel={() => setEditing(null)}
          login={editing === 'new' ? null : (logins[editing.id] ?? null)}
          onSave={(device, login) => {
            setLogins(({ [device.id]: _, ...others }) =>
              login ? { ...others, [device.id]: login } : others,
            );
            change((all) =>
              all.some((d) => d.id === device.id)
                ? all.map((d) => (d.id === device.id ? device : d))
                : [...all, device],
            );
            setEditing(null);
          }}
        />
      ) : (
        <Stack data-testid="read-devices" data-state={state} data-busy={busy}>
          <Text size="sm">{t('live.text')}</Text>
          {state === 'error' && (
            <Alert color="red" variant="light" p="xs">
              <Text size="xs">{t('live.saveError')}</Text>
            </Alert>
          )}
          {devices.length > 0 && (
            <>
              {devices.some((d) => !hasOwnLogin(d.kind)) && (
                <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="sm">
                  <TextInput
                    size="xs"
                    label={t('live.user')}
                    value={user}
                    maxLength={100}
                    autoComplete="off"
                    onChange={(event) => setUser(event.currentTarget.value)}
                    error={needsPassword && !user.trim()}
                    data-testid="input-live-user"
                  />
                  <PasswordInput
                    size="xs"
                    label={t('live.password')}
                    value={password}
                    maxLength={500}
                    autoComplete="new-password"
                    onChange={(event) => setPassword(event.currentTarget.value)}
                    error={needsPassword && !password}
                    data-testid="input-live-password"
                  />
                  <PasswordInput
                    size="xs"
                    label={t('live.enable')}
                    value={enable}
                    maxLength={500}
                    autoComplete="new-password"
                    onChange={(event) => setEnable(event.currentTarget.value)}
                    data-testid="input-live-enable"
                  />
                </SimpleGrid>
              )}
              {missing && (
                <Text size="xs" c="red" data-testid="live-missing">
                  {missing}
                </Text>
              )}
              {canSave && (
                <Checkbox
                  size="xs"
                  label={t('live.save')}
                  description={t('live.saveHint')}
                  checked={save}
                  onChange={(event) => setSave(event.currentTarget.checked)}
                  data-testid="check-live-save"
                />
              )}
              <Table.ScrollContainer minWidth={560}>
                <Table verticalSpacing={6}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>{t('live.device')}</Table.Th>
                      <Table.Th>{t('live.address')}</Table.Th>
                      <Table.Th>{t('live.status')}</Table.Th>
                      <Table.Th />
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {devices.map((d) => (
                      <Table.Tr
                        key={d.id}
                        data-testid="live-device"
                        data-name={d.name}
                        data-progress={progress[d.id]?.state ?? 'none'}
                      >
                        <Table.Td>
                          <Text size="sm" fw={600}>
                            {d.name}
                          </Text>
                          <Text size="xs" c="dimmed">
                            {t(`live.kind.${d.kind}`)}
                            {d.adom ? `, ADOM ${d.adom}` : ''}
                            {[d.console, d.site].flatMap((part) => (part ? `, ${part}` : []))}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          <Text size="xs" ff="monospace" style={{ overflowWrap: 'anywhere' }}>
                            {d.port === livePort(d.kind) ? d.host : `${d.host}, ${d.port}`}
                          </Text>
                          {d.id in saved && (
                            <Group gap={4} data-testid="live-saved">
                              <IconKey size={12} aria-hidden />
                              <Text size="xs" c="dimmed">
                                {saved[d.id]
                                  ? t(
                                      isApplicationKind(d.kind)
                                        ? 'live.savedApplication'
                                        : 'live.savedFor',
                                      { user: saved[d.id] },
                                    )
                                  : t('live.savedToken')}
                              </Text>
                              <Button
                                size="compact-xs"
                                variant="subtle"
                                color="red"
                                onClick={() => void readings.forget(d.id)}
                                data-testid="btn-live-forget"
                              >
                                {t('live.forget')}
                              </Button>
                            </Group>
                          )}
                        </Table.Td>
                        <Table.Td maw={260}>{status(d)}</Table.Td>
                        <Table.Td>
                          <Group gap={2} wrap="nowrap" justify="flex-end">
                            <ActionIcon
                              variant="subtle"
                              disabled={busy}
                              onClick={() => void start([d])}
                              aria-label={t('live.readOne', { name: d.name })}
                              title={t('live.readOne', { name: d.name })}
                              data-testid="btn-live-read"
                            >
                              <IconPlayerPlay size={16} />
                            </ActionIcon>
                            <ActionIcon
                              variant="subtle"
                              color="gray"
                              disabled={busy}
                              onClick={() => setEditing(d)}
                              aria-label={t('live.edit', { name: d.name })}
                              title={t('live.edit', { name: d.name })}
                              data-testid="btn-live-edit"
                            >
                              <IconPencil size={16} />
                            </ActionIcon>
                            <ActionIcon
                              variant="subtle"
                              color="red"
                              disabled={busy}
                              onClick={() => change((all) => all.filter((x) => x.id !== d.id))}
                              aria-label={t('live.remove', { name: d.name })}
                              title={t('live.remove', { name: d.name })}
                              data-testid="btn-live-remove"
                            >
                              <IconTrash size={16} />
                            </ActionIcon>
                          </Group>
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </>
          )}
          {devices.length === 0 && state !== 'loading' && (
            <Text size="sm" c="dimmed" data-testid="live-empty">
              {t('live.empty')}
            </Text>
          )}
          <Group justify="space-between">
            <Group gap="xs">
              <Button
                size="xs"
                variant="default"
                leftSection={<IconPlus size={14} />}
                disabled={state === 'loading'}
                onClick={() => setEditing('new')}
                data-testid="btn-live-add"
              >
                {t('live.add')}
              </Button>
              {suggestions.length > 0 && (
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => change((all) => [...all, ...suggestions])}
                  data-testid="btn-live-suggest"
                >
                  {t('live.suggest', { count: suggestions.length })}
                </Button>
              )}
            </Group>
            <Group gap="xs">
              {keys.size > 1 && !busy && (
                <Button
                  size="xs"
                  variant="light"
                  color="orange"
                  onClick={() => void confirm([...keys.keys()])}
                  data-testid="btn-live-confirm-all"
                >
                  {t('live.confirmAll', { count: keys.size })}
                </Button>
              )}
              {busy ? (
                <Button
                  size="xs"
                  variant="light"
                  color="red"
                  leftSection={<IconPlayerStop size={14} />}
                  onClick={() => void readings.stop()}
                  data-testid="btn-live-stop"
                >
                  {t('live.stop')}
                </Button>
              ) : (
                devices.length > 0 && (
                  <Button
                    size="xs"
                    leftSection={<IconPlayerPlay size={14} />}
                    onClick={() => void start(devices)}
                    data-testid="btn-live-read-all"
                  >
                    {t('live.readAll', { count: devices.length })}
                  </Button>
                )
              )}
            </Group>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

function Status({
  progress: p,
  canConfirm,
  onConfirm,
}: {
  progress: Progress;
  canConfirm: boolean;
  onConfirm(): void;
}) {
  const { t } = useTranslation();
  if (p.state === 'waiting') {
    return (
      <Text size="xs" c="dimmed">
        {t('live.waiting')}
      </Text>
    );
  }
  if (p.state === 'reading') {
    return (
      <Group gap={6} wrap="nowrap">
        <Loader size={12} />
        <Text size="xs" style={{ overflowWrap: 'anywhere' }}>
          {p.command ? `${p.done + 1}/${p.total} · ${p.command}` : t('live.connecting')}
        </Text>
      </Group>
    );
  }
  if (p.state === 'done') {
    return (
      <Stack gap={2} align="flex-start">
        <Badge size="sm" color="green" variant="light">
          {t('live.done')}
        </Badge>
        {p.refused.length > 0 && (
          <Text size="xs" c="dimmed" data-testid="live-refused">
            {t('live.refused', { commands: p.refused.join(', ') })}
          </Text>
        )}
        {p.refused.includes(BACKUP) && (
          <Text size="xs" c="orange" data-testid="live-no-backup">
            {t('live.noBackup')}
          </Text>
        )}
      </Stack>
    );
  }
  return (
    <Stack gap={4} align="flex-start" data-testid="live-error" data-error={p.error}>
      <Text size="xs" c={p.error === 'host-key-new' ? 'orange' : 'red'}>
        {t(`live.error.${p.error}`, { defaultValue: t('live.error.generic') })}
      </Text>
      {p.choices && p.choices.length > 0 && (
        <Text size="xs" style={{ overflowWrap: 'anywhere' }} data-testid="live-choices">
          {t('live.choices', { names: p.choices.join(', ') })}
        </Text>
      )}
      {p.hostKey && (
        <Text size="xs" ff="monospace" style={{ overflowWrap: 'anywhere' }}>
          {p.hostKey.type === 'certificate' ? t('live.certificate') : p.hostKey.type}{' '}
          {p.hostKey.fingerprint}
        </Text>
      )}
      {canConfirm && (
        <Button
          size="compact-xs"
          variant="light"
          color="orange"
          onClick={onConfirm}
          data-testid="btn-live-confirm"
        >
          {t('live.confirm')}
        </Button>
      )}
    </Stack>
  );
}
