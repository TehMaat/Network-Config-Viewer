// Which devices to follow while the cables are unplugged (#127), and how to get in: the same list and
// the same passwords of the readings (#108). What is typed stays in the page while it is open.

import {
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  PasswordInput,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconAlertTriangle, IconKey, IconPlayerPlay } from '@tabler/icons-react';
import {
  canWatchPorts,
  deviceFile,
  hasOwnLogin,
  hostKey,
  isApplicationKind,
  type LiveDevice,
} from '@ncv/core';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { archiveApi, type DeviceCredentials } from '../archive/api';
import type { DevicesDocument } from '../archive/useDevices';
import { Failure } from '../devices/Failure';
import type { PortWatching } from './usePortWatch';

interface Props {
  client: string;
  document: DevicesDocument;
  watching: PortWatching;
  /** The names of the devices of the rack, that are likely the ones to follow. */
  nearby: readonly string[];
  opened: boolean;
  onClose(): void;
  /** The window with the list of the devices. */
  onDevices(): void;
}

const EMPTY: DeviceCredentials = { user: '', password: '' };

export function AssistDialog(props: Props) {
  const { client, document, watching, nearby, opened, onClose, onDevices } = props;
  const { t } = useTranslation();
  const small = useMediaQuery('(max-width: 48em)');
  const devices = useMemo(
    () =>
      (document.doc.devices ?? [])
        .filter((d) => canWatchPorts(d.kind))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    [document.doc],
  );
  /** Chosen by hand; until then, those of the rack, or the only one there is. */
  const [chosen, setChosen] = useState<string[] | null>(null);
  const near = new Set(nearby.map(hostKey));
  const likely = devices.filter((d) => near.has(hostKey(d.name)));
  const wanted =
    chosen ?? (likely.length > 0 ? likely : devices.length === 1 ? devices : []).map((d) => d.id);
  const list = devices.filter((d) => wanted.includes(d.id));

  const [shared, setShared] = useState(EMPTY);
  const [enable, setEnable] = useState('');
  /** The tokens and the applications, by device. */
  const [own, setOwn] = useState<Record<string, DeviceCredentials>>({});
  const [save, setSave] = useState(false);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [canSave, setCanSave] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!opened) return;
    let alive = true;
    void archiveApi
      .credentials(client)
      .then((now) => {
        if (!alive) return;
        setCanSave(now.available);
        setSaved(now.saved);
      })
      .catch(() => null);
    return () => {
      alive = false;
    };
  }, [client, opened]);

  const needsShared = list.some((d) => !hasOwnLogin(d.kind) && !(d.id in saved));
  const needsOwn = (d: LiveDevice) => hasOwnLogin(d.kind) && !(d.id in saved);
  const complete = (d: LiveDevice) => {
    if (d.id in saved) return true;
    const login = hasOwnLogin(d.kind) ? (own[d.id] ?? EMPTY) : shared;
    const user = !hasOwnLogin(d.kind) || isApplicationKind(d.kind);
    return login.password !== '' && (!user || login.user.trim() !== '');
  };

  const start = async (devices: readonly LiveDevice[]) => {
    if (!devices.every(complete)) return setMissing(true);
    setMissing(false);
    setBusy(true);
    const kinds = new Map(devices.map((d) => [d.id, d.kind]));
    // The server reads the list as it is saved.
    await document.flush();
    const all = await watching.start(
      devices,
      (id) => {
        if (id in saved) return null;
        if (hasOwnLogin(kinds.get(id)!)) {
          const { user, password } = own[id] ?? EMPTY;
          return { user: user.trim(), password };
        }
        return { ...shared, user: shared.user.trim(), ...(enable ? { enable } : {}) };
      },
      save,
    );
    setBusy(false);
    if (all) onClose();
  };
  /** The key the hosts have shown is the right one: they are tried again, with the others. */
  const confirm = async (id: string, fingerprint: string) => {
    const confirmed = (d: LiveDevice) => (d.id === id ? { ...d, hostKey: fingerprint } : d);
    document.update((file) => deviceFile((file.devices ?? []).map(confirmed)));
    await start(list.map(confirmed));
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t('survey.assist.title')}
      size="lg"
      fullScreen={small ?? false}
    >
      <Stack data-testid="assist-dialog" data-busy={busy}>
        <Text size="sm">{t('survey.assist.text')}</Text>
        <Alert color="orange" variant="light" p="xs" icon={<IconAlertTriangle size={18} />}>
          <Text size="sm">{t('survey.assist.warning')}</Text>
        </Alert>
        {devices.length === 0 ? (
          <Text size="sm" c="dimmed" data-testid="assist-empty">
            {t('survey.assist.empty')}
          </Text>
        ) : (
          <Checkbox.Group
            label={t('survey.assist.devices')}
            value={list.map((d) => d.id)}
            onChange={setChosen}
          >
            <Stack gap="sm" mt="xs">
              {devices.map((d) => {
                const now = watching.devices[d.id];
                return (
                  <Stack
                    key={d.id}
                    gap={6}
                    data-testid="assist-device"
                    data-name={d.name}
                    data-state={now?.state ?? 'none'}
                  >
                    <Checkbox
                      size="md"
                      value={d.id}
                      disabled={busy}
                      label={d.name}
                      description={
                        <Group gap={4} component="span">
                          {t(`live.kind.${d.kind}`)}, {d.host}
                          {d.id in saved && <IconKey size={12} aria-label={t('live.savedToken')} />}
                        </Group>
                      }
                    />
                    {wanted.includes(d.id) && needsOwn(d) && (
                      <OwnLogin
                        device={d}
                        login={own[d.id] ?? EMPTY}
                        wrong={missing && !complete(d)}
                        onChange={(login) => setOwn((all) => ({ ...all, [d.id]: login }))}
                      />
                    )}
                    {(now?.state === 'starting' || now?.state === 'waiting') && (
                      <Group gap={6}>
                        <Loader size={14} />
                        <Text size="sm">
                          {t(now.state === 'waiting' ? 'live.waiting' : 'live.connecting')}
                        </Text>
                      </Group>
                    )}
                    {now?.state === 'failed' && (
                      <Failure error={now.error} hostKey={now.hostKey} choices={now.choices}>
                        {now.error === 'host-key-new' && now.hostKey && !busy && (
                          <Button
                            size="sm"
                            variant="light"
                            color="orange"
                            onClick={() => void confirm(d.id, now.hostKey!.fingerprint)}
                            data-testid="btn-assist-confirm"
                          >
                            {t('live.confirm')}
                          </Button>
                        )}
                      </Failure>
                    )}
                  </Stack>
                );
              })}
            </Stack>
          </Checkbox.Group>
        )}
        {needsShared && (
          <Stack gap="xs">
            <TextInput
              size="md"
              label={t('live.user')}
              value={shared.user}
              maxLength={100}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              onChange={(e) => setShared({ ...shared, user: e.currentTarget.value })}
              error={missing && !shared.user.trim()}
              data-testid="input-assist-user"
            />
            <PasswordInput
              size="md"
              label={t('live.password')}
              value={shared.password}
              maxLength={500}
              autoComplete="new-password"
              onChange={(e) => setShared({ ...shared, password: e.currentTarget.value })}
              error={missing && !shared.password}
              data-testid="input-assist-password"
            />
            <PasswordInput
              size="md"
              label={t('live.enable')}
              value={enable}
              maxLength={500}
              autoComplete="new-password"
              onChange={(e) => setEnable(e.currentTarget.value)}
              data-testid="input-assist-enable"
            />
          </Stack>
        )}
        {missing && !list.every(complete) && (
          <Text size="sm" c="red" data-testid="assist-missing">
            {t('survey.assist.missing')}
          </Text>
        )}
        {canSave && list.some((d) => !(d.id in saved)) && (
          <Checkbox
            label={t('live.save')}
            description={t('live.saveHint')}
            checked={save}
            onChange={(e) => setSave(e.currentTarget.checked)}
            data-testid="check-assist-save"
          />
        )}
        <Group justify="space-between">
          <Button variant="subtle" onClick={onDevices} data-testid="btn-assist-devices">
            {t('survey.assist.list')}
          </Button>
          <Button
            leftSection={<IconPlayerPlay size={16} />}
            disabled={list.length === 0}
            loading={busy}
            onClick={() => void start(list)}
            data-testid="btn-assist-start"
          >
            {t('survey.assist.start')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** What gets in only that device: the token of an API, or an application with its secret. */
function OwnLogin({
  device,
  login,
  wrong,
  onChange,
}: {
  device: LiveDevice;
  login: DeviceCredentials;
  wrong: boolean;
  onChange(login: DeviceCredentials): void;
}) {
  const { t } = useTranslation();
  const application = isApplicationKind(device.kind);
  return (
    <Stack gap="xs" pl="xl">
      {application && (
        <TextInput
          size="md"
          label={t('live.clientId')}
          value={login.user}
          maxLength={100}
          autoComplete="off"
          onChange={(e) => onChange({ ...login, user: e.currentTarget.value })}
          error={wrong && !login.user.trim()}
          data-testid="input-assist-client"
        />
      )}
      <PasswordInput
        size="md"
        label={t(
          application
            ? 'live.clientSecret'
            : device.kind === 'fortigate-api'
              ? 'live.token'
              : 'live.key',
        )}
        value={login.password}
        maxLength={500}
        autoComplete="new-password"
        onChange={(e) => onChange({ ...login, password: e.currentTarget.value })}
        error={wrong && !login.password}
        data-testid="input-assist-token"
      />
    </Stack>
  );
}
