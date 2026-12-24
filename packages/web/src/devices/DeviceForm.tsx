import {
  Button,
  Checkbox,
  Group,
  NumberInput,
  PasswordInput,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { isApiKind, LIVE_KINDS, livePort, type LiveDevice, type LiveKind } from '@ncv/core';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

/** The same rule of the server, which checks it again. */
const DEFAULT_ADOM = 'root';
const ADOM = /^[\w.-]{1,64}$/;
const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9.:-]*[a-z0-9])?$/i;

/**
 * Where a device is (#108). Another address is another host: its key must be confirmed again. The
 * token of an API (#112) is not of the device: it goes back apart, and never in the list.
 */
export function DeviceForm({
  device,
  token: typedToken,
  onSave,
  onCancel,
}: {
  device: LiveDevice | null;
  token: string;
  onSave(device: LiveDevice, token: string): void;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(device?.name ?? '');
  const [host, setHost] = useState(device?.host ?? '');
  const [port, setPort] = useState<number | string>(device?.port ?? 22);
  const [kind, setKind] = useState<LiveKind>(device?.kind ?? 'cisco-ios');
  const [old, setOld] = useState(device?.oldAlgorithms ?? false);
  const [token, setToken] = useState(typedToken);
  const [adom, setAdom] = useState(device?.adom ?? '');
  const [configs, setConfigs] = useState(!device?.withoutDevices);
  const [forget, setForget] = useState(false);
  const [tried, setTried] = useState(false);
  const address = host.trim().toLowerCase();
  const validHost = HOST.test(address);
  const validPort = typeof port === 'number' && port >= 1 && port <= 65535;
  const api = isApiKind(kind);
  const manager = kind === 'fortimanager';
  const validAdom = !manager || adom.trim() === '' || ADOM.test(adom.trim());
  const same =
    device !== null &&
    device.host === address &&
    device.port === port &&
    isApiKind(device.kind) === api;
  const changeKind = (next: LiveKind) => {
    // The port follows the kind, unless it is another one.
    if (port === livePort(kind)) setPort(livePort(next));
    setKind(next);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (!name.trim() || !validHost || !validPort || !validAdom) return;
    onSave(
      {
        id: device?.id ?? crypto.randomUUID(),
        name: name.trim(),
        host: address,
        port,
        kind,
        ...(same && device.hostKey && !forget ? { hostKey: device.hostKey } : {}),
        ...(old ? { oldAlgorithms: true as const } : {}),
        ...(manager && adom.trim() ? { adom: adom.trim() } : {}),
        ...(manager && !configs ? { withoutDevices: true as const } : {}),
      },
      api ? token.trim() : '',
    );
  };

  return (
    <form onSubmit={submit} noValidate>
      <Stack data-testid="device-form">
        <TextInput
          label={t('live.name')}
          value={name}
          maxLength={100}
          onChange={(event) => setName(event.currentTarget.value)}
          error={tried && !name.trim() && t('live.nameNeeded')}
          data-autofocus
          data-testid="input-device-name"
        />
        <Group align="flex-start" wrap="nowrap">
          <TextInput
            flex={1}
            label={t('live.address')}
            description={t('live.addressHint')}
            value={host}
            maxLength={253}
            onChange={(event) => setHost(event.currentTarget.value)}
            error={tried && !validHost && t('live.addressWrong')}
            data-testid="input-device-host"
          />
          <NumberInput
            w={100}
            label={t('live.port')}
            description={t('live.portHint', { port: livePort(kind) })}
            value={port}
            min={1}
            max={65535}
            allowDecimal={false}
            hideControls
            onChange={setPort}
            error={tried && !validPort}
            data-testid="input-device-port"
          />
        </Group>
        <Select
          label={t('live.system')}
          data={LIVE_KINDS.map((k) => ({ value: k, label: t(`live.kind.${k}`) }))}
          value={kind}
          allowDeselect={false}
          searchable
          nothingFoundMessage={t('live.noSystem')}
          onChange={(value) => value && changeKind(value as LiveKind)}
          data-testid="select-device-kind"
        />
        {api && (
          <PasswordInput
            label={t(manager ? 'live.tokenOptional' : 'live.token')}
            description={t(manager ? 'live.tokenManagerHint' : 'live.tokenHint')}
            value={token}
            maxLength={500}
            autoComplete="new-password"
            onChange={(event) => setToken(event.currentTarget.value)}
            data-testid="input-device-token"
          />
        )}
        {manager && (
          <>
            <TextInput
              label="ADOM"
              description={t('live.adomHint')}
              placeholder={DEFAULT_ADOM}
              value={adom}
              maxLength={64}
              onChange={(event) => setAdom(event.currentTarget.value)}
              error={tried && !validAdom && t('live.adomWrong')}
              data-testid="input-device-adom"
            />
            <Checkbox
              label={t('live.managedConfigs')}
              description={t('live.managedConfigsHint')}
              checked={configs}
              onChange={(event) => setConfigs(event.currentTarget.checked)}
              data-testid="check-device-configs"
            />
          </>
        )}
        <Checkbox
          label={t('live.old')}
          description={t('live.oldHint')}
          checked={old}
          onChange={(event) => setOld(event.currentTarget.checked)}
          data-testid="check-device-old"
        />
        {device?.hostKey && same && (
          <Checkbox
            label={t('live.forgetKey')}
            description={
              <Text span size="xs" ff="monospace">
                {device.hostKey}
              </Text>
            }
            checked={forget}
            onChange={(event) => setForget(event.currentTarget.checked)}
            data-testid="check-device-forget"
          />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel}>
            {t('detection.cancel')}
          </Button>
          <Button type="submit" data-testid="btn-device-save">
            {t('live.saveDevice')}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
