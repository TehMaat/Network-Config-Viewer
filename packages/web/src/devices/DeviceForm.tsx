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
  CENTRAL_HOSTS,
  isApiKind,
  isApplicationKind,
  isCloudKind,
  isDeviceKind,
  isOmadaKind,
  isTokenOnly,
  LIVE_KINDS,
  livePort,
  MERAKI_HOSTS,
  OMADA_CLOUD_HOSTS,
  OMADA_ID,
  UNIFI_CLOUD_HOST,
  type LiveDevice,
  type LiveKind,
} from '@ncv/core';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeviceCredentials } from '../archive/api';
import { HOST } from './plan';

/** The same rule of the server, which checks it again. */
const DEFAULT_ADOM = 'root';
const ADOM = /^[\w.-]{1,64}$/;
const HINTS: Partial<Record<LiveKind, string>> = {
  'fortigate-api': 'live.tokenHint',
  fortimanager: 'live.tokenManagerHint',
  'unifi-api': 'live.keyHint',
  'unifi-cloud': 'live.keyCloudHint',
  meraki: 'live.keyMerakiHint',
};

/** The regions of the cloud of Omada (#116): the first piece of each host. */
const regionOf = (host: string) => host.slice(0, host.indexOf('-'));
/** Those of Meraki (#118): the end of the host, but for the one of the government. */
const merakiRegionOf = (host: string) =>
  host.includes('gov') ? 'gov' : host.slice(host.lastIndexOf('.') + 1);
/** Those of Aruba Central (#120): the first piece of the host. */
const centralRegionOf = (host: string) => host.slice(0, host.indexOf('.'));

/**
 * Where a device is (#108). Another address is another host: its key must be confirmed again. The
 * token of an API (#112) and the application of Omada (#116) and Aruba Central (#120) are not of the device: they go back
 * apart, and never in the list.
 */
export function DeviceForm({
  device,
  login,
  onSave,
  onCancel,
}: {
  device: LiveDevice | null;
  /** What was typed for this device alone. */
  login: DeviceCredentials | null;
  onSave(device: LiveDevice, login: DeviceCredentials | null): void;
  onCancel(): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(device?.name ?? '');
  // The one of the cloud is not to be typed, nor to be left there for another system.
  const [host, setHost] = useState(device && !isCloudKind(device.kind) ? device.host : '');
  const [region, setRegion] = useState<string>(
    device?.kind === 'omada-cloud' ? device.host : OMADA_CLOUD_HOSTS[0],
  );
  const [dashboard, setDashboard] = useState<string>(
    device?.kind === 'meraki' ? device.host : MERAKI_HOSTS[0],
  );
  const [central, setCentral] = useState<string>(
    device?.kind === 'aruba-central' ? device.host : CENTRAL_HOSTS[0],
  );
  const [port, setPort] = useState<number | string>(device?.port ?? 22);
  const [kind, setKind] = useState<LiveKind>(device?.kind ?? 'cisco-ios');
  const [old, setOld] = useState(device?.oldAlgorithms ?? false);
  const [client, setClient] = useState(login?.user ?? '');
  const [token, setToken] = useState(login?.password ?? '');
  const [adom, setAdom] = useState(device?.adom ?? '');
  const [console, setConsole] = useState(device?.console ?? '');
  const [site, setSite] = useState(device?.site ?? '');
  const [configs, setConfigs] = useState(!device?.withoutDevices);
  const [forget, setForget] = useState(false);
  const [tried, setTried] = useState(false);
  // The clouds of UniFi (#114), Omada (#116), Meraki (#118) and Aruba Central (#120) are always in the same places.
  const cloud = isCloudKind(kind);
  const omada = isOmadaKind(kind);
  const unifi = kind === 'unifi-api' || kind === 'unifi-cloud';
  const meraki = kind === 'meraki';
  const aruba = kind === 'aruba-central';
  // Omada and Aruba Central: a Client ID with its secret.
  const application = isApplicationKind(kind);
  const sites = unifi || application || meraki;
  const cloudHost = omada ? region : meraki ? dashboard : aruba ? central : UNIFI_CLOUD_HOST;
  const address = cloud ? cloudHost : host.trim().toLowerCase();
  const validHost = HOST.test(address);
  const typedPort = cloud ? livePort(kind) : port;
  const validPort = typeof typedPort === 'number' && typedPort >= 1 && typedPort <= 65535;
  const api = isApiKind(kind);
  const manager = kind === 'fortimanager';
  const validConsole = !cloud || !omada || OMADA_ID.test(console.trim());
  // An application is made of both.
  const validLogin = !application || !client.trim() === !token.trim();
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
    if (!name.trim() || !validHost || !validPort || !validAdom || !validConsole || !validLogin)
      return;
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
        ...(cloud && !aruba && console.trim() ? { console: console.trim() } : {}),
        ...(sites && site.trim() ? { site: site.trim() } : {}),
      },
      api && token.trim()
        ? { user: application ? client.trim() : '', password: token.trim() }
        : null,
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
          data={LIVE_KINDS.filter(isDeviceKind).map((k) => ({
            value: k,
            label: t(`live.kind.${k}`),
          }))}
          value={kind}
          allowDeselect={false}
          searchable
          nothingFoundMessage={t('live.noSystem')}
          onChange={(value) => value && changeKind(value as LiveKind)}
          data-testid="select-device-kind"
        />
        {aruba && (
          <Select
            label={t('live.region')}
            description={t('live.centralRegionHint')}
            data={CENTRAL_HOSTS.map((value) => ({
              value,
              label: t(`live.centralRegions.${centralRegionOf(value)}`),
            }))}
            value={central}
            allowDeselect={false}
            searchable
            onChange={(value) => value && setCentral(value)}
            data-testid="select-device-region"
          />
        )}
        {application && (
          <>
            {omada && cloud && (
              <Select
                label={t('live.region')}
                data={OMADA_CLOUD_HOSTS.map((value) => ({
                  value,
                  label: t(`live.regions.${regionOf(value)}`),
                }))}
                value={region}
                allowDeselect={false}
                onChange={(value) => value && setRegion(value)}
                data-testid="select-device-region"
              />
            )}
            <TextInput
              label={t('live.clientId')}
              description={t(aruba ? 'live.applicationCentralHint' : 'live.applicationHint')}
              value={client}
              maxLength={100}
              autoComplete="off"
              onChange={(event) => setClient(event.currentTarget.value)}
              error={tried && !validLogin && !client.trim() && t('live.applicationBoth')}
              data-testid="input-device-client"
            />
            <PasswordInput
              label={t('live.clientSecret')}
              description={t('live.secretHint')}
              value={token}
              maxLength={500}
              autoComplete="new-password"
              onChange={(event) => setToken(event.currentTarget.value)}
              error={tried && !validLogin && !token.trim() && t('live.applicationBoth')}
              data-testid="input-device-token"
            />
          </>
        )}
        {meraki && (
          <Select
            label={t('live.region')}
            data={MERAKI_HOSTS.map((value) => ({
              value,
              label: t(`live.merakiRegions.${merakiRegionOf(value)}`),
            }))}
            value={dashboard}
            allowDeselect={false}
            onChange={(value) => value && setDashboard(value)}
            data-testid="select-device-region"
          />
        )}
        {api && !application && (
          <PasswordInput
            label={t(
              unifi || meraki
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
        {cloud && !aruba && (
          <TextInput
            label={t(omada ? 'live.omadaId' : meraki ? 'live.organization' : 'live.console')}
            description={t(
              omada ? 'live.omadaIdHint' : meraki ? 'live.organizationHint' : 'live.consoleHint',
            )}
            value={console}
            maxLength={200}
            onChange={(event) => setConsole(event.currentTarget.value)}
            error={tried && !validConsole && t('live.omadaIdWrong')}
            data-testid="input-device-console"
          />
        )}
        {sites && (
          <TextInput
            label={t(meraki ? 'live.network' : 'live.site')}
            description={t(meraki ? 'live.networkHint' : 'live.siteHint')}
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
