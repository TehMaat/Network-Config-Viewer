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
import {
  isApiKind,
  isTokenOnly,
  LIVE_KINDS,
  livePort,
  UNIFI_CLOUD_HOST,
  type LiveDevice,
  type LiveKind,
} from '@ncv/core';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

/** The same rule of the server, which checks it again. */
const DEFAULT_ADOM = 'root';
const ADOM = /^[\w.-]{1,64}$/;
const HINTS: Partial<Record<LiveKind, string>> = {
  'fortigate-api': 'live.tokenHint',
  fortimanager: 'live.tokenManagerHint',
  'unifi-api': 'live.keyHint',
  'unifi-cloud': 'live.keyCloudHint',
};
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
  // The one of the cloud is not to be typed, nor to be left there for another system.
  const [host, setHost] = useState(device?.kind === 'unifi-cloud' ? '' : (device?.host ?? ''));
  const [port, setPort] = useState<number | string>(device?.port ?? 22);
  const [kind, setKind] = useState<LiveKind>(device?.kind ?? 'cisco-ios');
  const [old, setOld] = useState(device?.oldAlgorithms ?? false);
  const [token, setToken] = useState(typedToken);
  const [adom, setAdom] = useState(device?.adom ?? '');
  const [console, setConsole] = useState(device?.console ?? '');
  const [site, setSite] = useState(device?.site ?? '');
  const [configs, setConfigs] = useState(!device?.withoutDevices);
  const [forget, setForget] = useState(false);
  const [tried, setTried] = useState(false);
  // The cloud of UniFi (#114) is always in the same place.
  const cloud = kind === 'unifi-cloud';
  const unifi = cloud || kind === 'unifi-api';
  const address = cloud ? UNIFI_CLOUD_HOST : host.trim().toLowerCase();
  const validHost = HOST.test(address);
  const typedPort = cloud ? livePort(kind) : port;
  const validPort = typeof typedPort === 'number' && typedPort >= 1 && typedPort <= 65535;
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
        port: typedPort,
        kind,
        ...(same && device.hostKey && !forget ? { hostKey: device.hostKey } : {}),
        ...(old && !cloud ? { oldAlgorithms: true as const } : {}),
        ...(manager && adom.trim() ? { adom: adom.trim() } : {}),
        ...(manager && !configs ? { withoutDevices: true as const } : {}),
        ...(cloud && console.trim() ? { console: console.trim() } : {}),
        ...(unifi && site.trim() ? { site: site.trim() } : {}),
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
        {!cloud && (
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
        )}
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
            label={t(
              unifi
                ? cloud
                  ? 'live.key'
                  : 'live.keyOptional'
                : isTokenOnly(kind)
                  ? 'live.token'
                  : 'live.tokenOptional',
            )}
            description={t(HINTS[kind] ?? 'live.tokenHint')}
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
        {cloud && (
          <TextInput
            label={t('live.console')}
            description={t('live.consoleHint')}
            value={console}
            maxLength={200}
            onChange={(event) => setConsole(event.currentTarget.value)}
            data-testid="input-device-console"
          />
        )}
        {unifi && (
          <TextInput
            label={t('live.site')}
            description={t('live.siteHint')}
            value={site}
            maxLength={200}
            onChange={(event) => setSite(event.currentTarget.value)}
            data-testid="input-device-site"
          />
        )}
        {!cloud && (
          <Checkbox
            label={t('live.old')}
            description={t('live.oldHint')}
            checked={old}
            onChange={(event) => setOld(event.currentTarget.checked)}
            data-testid="check-device-old"
          />
        )}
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
