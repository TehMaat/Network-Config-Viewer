// What a FortiGate manages (#15, part 4): its FortiSwitches, with the MCLAG pair, and its
// FortiAPs with their profiles and SSIDs. Everything comes from the configuration of the
// FortiGate, and from its shows for the state of the switches.

import { Badge, Box, Group, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { accessPointsOf, isAdopting, ssidsOf } from '@ncv/core';
import type {
  AccessPointLive,
  ApProfile,
  DeviceModel,
  Interface,
  ManagedSwitch,
  WifiClient,
  WifiSsid,
} from '@ncv/core';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable } from './DataTable';
import { ShowSourceButton, SourceButton, useDeviceView } from './source';
import { shortList } from './values';
import { apStatusText, apUplinkText, ssidOptions, ssidTraffic, ssidVlanText } from './wifi';

/** The pair of switches with an inter-chassis trunk, and the trunks spread on both. */
function mclagPair(switches: readonly ManagedSwitch[]) {
  const pair = switches.filter((s) => s.ports.some((p) => p.trunkRole === 'icl'));
  if (pair.length !== 2) return null;
  const trunks = new Map<string, { sw: ManagedSwitch; trunk: Interface }[]>();
  for (const sw of pair) {
    for (const trunk of sw.ports.filter(
      (p) => p.trunkRole === 'mclag' || p.trunkRole === 'fortilink',
    )) {
      trunks.set(trunk.name, [...(trunks.get(trunk.name) ?? []), { sw, trunk }]);
    }
  }
  return { pair, trunks: [...trunks] };
}

export function FortiSwitchView({
  model,
  onOpenSwitch,
}: {
  model: DeviceModel;
  /** Opens the views of a managed switch: its ports and VLANs. */
  onOpenSwitch(serial: string): void;
}) {
  const { t } = useTranslation();
  const { state } = useDeviceView();
  const switches = model.managedSwitches ?? [];
  // The switches of a UniFi application (#61), of an Omada controller (#116) or of a Meraki
  // network (#118): the uplink instead of FortiLink.
  const platform = switches.map((s) => s.platform).find(isAdopting);
  const adopted = platform !== undefined;
  const nameOf = (mac: string) =>
    model.mac === mac ? model.hostname : switches.find((s) => s.mac === mac)?.name;
  const status = (serial: string) => state?.managedSwitches.find((s) => s.serial === serial);
  const columns = useMemo<ColumnDef<ManagedSwitch, unknown>[]>(
    () => [
      { id: 'name', header: t('managed.col.name'), accessorFn: (s) => s.name },
      { id: 'serial', header: t('managed.col.serial'), accessorFn: (s) => s.serial },
      { id: 'model', header: t('managed.col.model'), accessorFn: (s) => s.model ?? '' },
      adopted
        ? {
            id: 'uplink',
            header: t('managed.col.uplink'),
            accessorFn: (s: ManagedSwitch) =>
              s.uplink
                ? `${nameOf(s.uplink.mac) ?? s.uplink.mac} ${s.uplink.port ?? ''}`.trim()
                : '',
          }
        : {
            id: 'fortilink',
            header: t('managed.col.fortilink'),
            accessorFn: (s: ManagedSwitch) => s.fortilink ?? '',
          },
      ...(adopted
        ? [
            {
              id: 'address',
              header: t('managed.col.address'),
              accessorFn: (s: ManagedSwitch) => s.ip ?? '',
            },
          ]
        : []),
      {
        id: 'ports',
        header: t('managed.col.ports'),
        accessorFn: (s) => s.ports.filter((p) => p.kind === 'physical').length,
      },
      {
        id: 'poe',
        header: t('managed.col.poe'),
        accessorFn: (s) => s.ports.filter((p) => p.poe && p.poe.mode !== 'never').length,
      },
      {
        id: 'mclag',
        header: t('managed.col.role'),
        accessorFn: (s) =>
          s.ports.some((p) => p.trunkRole === 'icl') ? t('managed.mclagMember') : '',
      },
      {
        id: 'status',
        header: t(adopted ? 'managed.col.statusNow' : 'managed.col.status'),
        accessorFn: (s) => {
          const live = status(s.serial);
          // The controllers say it with a number.
          return live && adopted ? t(`managed.status.${live.status}`) : (live?.statusText ?? '');
        },
        cell: (c) => {
          const live = status(c.row.original.serial);
          return live ? (
            <Group gap={4} wrap="nowrap">
              <Badge
                size="sm"
                variant="light"
                tt="none"
                color={live.status === 'up' ? 'teal' : 'red'}
                data-testid="managed-status"
              >
                {c.getValue<string>()}
              </Badge>
              <ShowSourceButton item={live} />
            </Group>
          ) : null;
        },
      },
      {
        id: 'src',
        header: '',
        enableSorting: false,
        cell: (c) => <SourceButton src={c.row.original.src} />,
      },
    ],
    // status reads only the state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, state, model],
  );
  const mclag = mclagPair(switches);
  const trunkText = (trunk: Interface) => shortList(trunk.members ?? [], 80);
  return (
    <Stack gap="md" p="md" data-testid="view-fortiswitch">
      <Text size="sm" c="dimmed">
        {t(
          platform === 'omada'
            ? 'managed.introOmada'
            : platform === 'meraki'
              ? 'managed.introMeraki'
              : adopted
                ? 'managed.introUnifi'
                : 'managed.intro',
        )}
      </Text>
      <DataTable
        name="managed-switches"
        data={switches}
        columns={columns}
        getRowId={(s) => s.serial}
        onRowClick={(s) => onOpenSwitch(s.serial)}
        height={260}
      />
      {mclag && (
        <Paper withBorder p="sm" data-testid="mclag">
          <Title order={5} mb={4}>
            {t('managed.mclag.title')}
          </Title>
          <Text size="sm" mb="xs">
            {t('managed.mclag.intro', { a: mclag.pair[0]!.name, b: mclag.pair[1]!.name })}
          </Text>
          <Table withTableBorder fz="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('managed.mclag.trunk')}</Table.Th>
                <Table.Th>{t('managed.mclag.kind')}</Table.Th>
                {mclag.pair.map((sw) => (
                  <Table.Th key={sw.serial}>{sw.name}</Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {mclag.pair[0]!.ports.filter((p) => p.trunkRole === 'icl').map((icl) => (
                <Table.Tr key={icl.name} data-testid="mclag-trunk" data-role="icl">
                  <Table.Td fw={600}>{icl.name}</Table.Td>
                  <Table.Td>{t('managed.mclag.icl')}</Table.Td>
                  {mclag.pair.map((sw) => {
                    const own = sw.ports.find((p) => p.trunkRole === 'icl');
                    return <Table.Td key={sw.serial}>{own ? trunkText(own) : '—'}</Table.Td>;
                  })}
                </Table.Tr>
              ))}
              {mclag.trunks.map(([name, sides]) => (
                <Table.Tr
                  key={name}
                  data-testid="mclag-trunk"
                  data-role={sides[0]!.trunk.trunkRole}
                >
                  <Table.Td fw={600}>
                    {name}
                    {sides[0]!.trunk.description && (
                      <Text span size="xs" c="dimmed" ml={6}>
                        {sides[0]!.trunk.description}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td>{t(`managed.mclag.${sides[0]!.trunk.trunkRole}`)}</Table.Td>
                  {mclag.pair.map((sw) => {
                    const own = sides.find((x) => x.sw.serial === sw.serial);
                    return <Table.Td key={sw.serial}>{own ? trunkText(own.trunk) : '—'}</Table.Td>;
                  })}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Paper>
      )}
    </Stack>
  );
}

const SECURITY_COLOR: Record<string, string> = {
  open: 'red',
  opensystem: 'red',
  captive: 'orange',
};

export function WifiView({ model }: { model: DeviceModel }) {
  const { t } = useTranslation();
  const { state } = useDeviceView();
  const wireless = model.wireless ?? { ssids: [], profiles: [], accessPoints: [] };
  const profileOf = (name: string | undefined) => wireless.profiles.find((p) => p.name === name);
  // UniFi (#61), Omada (#116) and Meraki (#118): every access point sends every SSID; no profiles.
  const adopted = isAdopting(wireless.platform);
  // Aruba Instant (#85): the access points of the shows, zones instead of profiles, clients. A site
  // of Aruba Central (#120) is like it, without zones, and with networks in a tunnel to a gateway.
  const central = wireless.platform === 'aruba-central';
  const instant = wireless.platform === 'instant' || central;
  const accessPoints = useMemo(() => accessPointsOf(model, state), [model, state]);
  const clients = state?.wifiClients ?? [];
  const ssidColumns = useMemo<ColumnDef<WifiSsid, unknown>[]>(
    () => [
      { id: 'ssid', header: t('wifi.col.ssid'), accessorFn: (s) => s.ssid },
      // Aruba Central (#120) does not say the name in the configuration, for whom, RADIUS and the rest.
      ...(central
        ? []
        : [{ id: 'name', header: t('wifi.col.name'), accessorFn: (s: WifiSsid) => s.name }]),
      ...(instant
        ? [
            {
              id: 'enabled',
              header: t('wifi.col.enabled'),
              accessorFn: (s: WifiSsid) => (s.disabled ? t('map.value.no') : t('map.value.yes')),
            },
            ...(central
              ? []
              : [
                  {
                    id: 'usage',
                    header: t('wifi.col.usage'),
                    accessorFn: (s: WifiSsid) =>
                      s.usage ? t(`wifi.usage.${s.usage}`, { defaultValue: s.usage }) : '',
                  },
                ]),
          ]
        : []),
      {
        id: 'security',
        header: t('wifi.col.security'),
        accessorFn: (s) => s.security ?? '',
        cell: (c) => {
          const security = c.getValue<string>();
          return security ? (
            <Badge
              size="sm"
              variant="light"
              tt="none"
              miw="max-content"
              color={SECURITY_COLOR[security] ?? 'gray'}
            >
              {security}
            </Badge>
          ) : null;
        },
      },
      ...(central
        ? []
        : [
            {
              id: 'radius',
              header: t('wifi.col.radius'),
              accessorFn: (s: WifiSsid) => s.radiusServer ?? '',
            },
          ]),
      {
        id: 'vlan',
        header: t('wifi.col.vlan'),
        accessorFn: (s) => (instant ? ssidVlanText(s, t) : (s.vlanId ?? '')),
      },
      ...(instant
        ? [
            {
              id: 'band',
              header: t('wifi.col.band'),
              accessorFn: (s: WifiSsid) => s.band ?? '',
            },
            central
              ? {
                  id: 'bridging',
                  header: t('wifi.col.bridging'),
                  accessorFn: (s: WifiSsid) => ssidTraffic(s, t),
                }
              : {
                  id: 'zone',
                  header: t('wifi.col.zone'),
                  accessorFn: (s: WifiSsid) => s.zones?.join(', ') ?? '',
                },
            ...(central
              ? []
              : [
                  {
                    id: 'options',
                    header: t('wifi.col.options'),
                    accessorFn: (s: WifiSsid) => ssidOptions(s, t),
                  },
                ]),
          ]
        : [
            {
              id: 'bridging',
              header: t('wifi.col.bridging'),
              accessorFn: (s: WifiSsid) =>
                s.localBridging ? t('wifi.bridging') : t('wifi.tunnel'),
            },
          ]),
      {
        id: 'src',
        header: '',
        enableSorting: false,
        cell: (c) => <SourceButton src={c.row.original.src} />,
      },
    ],
    [t, instant, central],
  );
  // Aruba Instant, and what is read with an API (#114, #116): how the access points are now.
  const seen = (adopted || instant) && !!state && state.accessPoints.length > 0;
  const apColumns = useMemo<ColumnDef<AccessPointLive, unknown>[]>(
    () => [
      { id: 'name', header: t('wifi.col.ap'), accessorFn: (a) => a.name },
      ...(instant
        ? [{ id: 'mac', header: 'MAC', accessorFn: (a: AccessPointLive) => a.mac ?? '' }]
        : []),
      { id: 'serial', header: t('managed.col.serial'), accessorFn: (a) => a.serial },
      { id: 'model', header: t('managed.col.model'), accessorFn: (a) => a.model ?? '' },
      ...(adopted || instant
        ? [
            {
              id: 'address',
              header: t('managed.col.address'),
              accessorFn: (a: AccessPointLive) => a.ip ?? '',
            },
          ]
        : [
            {
              id: 'profile',
              header: t('wifi.col.profile'),
              accessorFn: (a: AccessPointLive) => a.profile ?? '',
            },
          ]),
      {
        id: 'ssids',
        header: t('wifi.col.ssids'),
        accessorFn: (a) =>
          instant
            ? ssidsOf(model, a)
                .map((s) => s.ssid)
                .join(', ')
            : adopted
              ? wireless.ssids.map((s) => s.ssid).join(', ')
              : [...new Set(profileOf(a.profile)?.radios.flatMap((r) => r.ssids) ?? [])].join(', '),
      },
      ...(instant
        ? central
          ? [
              {
                id: 'uplink',
                header: t('wifi.col.uplink'),
                accessorFn: apUplinkText,
              },
            ]
          : [
              {
                id: 'zone',
                header: t('wifi.col.zone'),
                accessorFn: (a: AccessPointLive) => a.zone ?? '',
              },
            ]
        : [
            {
              id: 'enabled',
              header: t('wifi.col.enabled'),
              accessorFn: (a: AccessPointLive) =>
                a.enabled ? t('map.value.yes') : t('map.value.no'),
            },
          ]),
      ...(seen
        ? [
            {
              id: 'status',
              header: t(adopted || central ? 'managed.col.statusNow' : 'managed.col.status'),
              accessorFn: (a: AccessPointLive) =>
                !a.live && (adopted || central) ? t('wifi.status.absentUnifi') : apStatusText(a, t),
              cell: (c: CellContext<AccessPointLive, unknown>) => {
                const { live } = c.row.original;
                return (
                  <Group gap={4} wrap="nowrap">
                    <Badge
                      size="sm"
                      variant="light"
                      tt="none"
                      color={live ? 'teal' : 'gray'}
                      miw="max-content"
                      data-testid="ap-status"
                    >
                      {c.getValue<string>()}
                    </Badge>
                    {live && <ShowSourceButton item={live} />}
                  </Group>
                );
              },
            },
            {
              id: 'clients',
              header: t('wifi.col.clients'),
              accessorFn: (a: AccessPointLive) => a.live?.clients ?? '',
            },
            {
              id: 'channels',
              header: t('wifi.col.channels'),
              accessorFn: (a: AccessPointLive) => a.live?.channels.join(', ') ?? '',
            },
          ]
        : []),
      {
        id: 'src',
        header: '',
        enableSorting: false,
        cell: (c) => <SourceButton src={c.row.original.src} />,
      },
    ],
    // profileOf reads only the model.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, model, state],
  );
  const clientColumns = useMemo<ColumnDef<WifiClient, unknown>[]>(
    () => [
      { id: 'client', header: t('wifi.col.client'), accessorFn: (c) => c.name ?? '' },
      { id: 'mac', header: 'MAC', accessorFn: (c) => c.mac },
      { id: 'ip', header: 'IP', accessorFn: (c) => c.ip ?? '' },
      { id: 'system', header: t('wifi.col.system'), accessorFn: (c) => c.system ?? '' },
      { id: 'network', header: t('wifi.col.ssid'), accessorFn: (c) => c.network ?? '' },
      { id: 'ap', header: t('wifi.col.ap'), accessorFn: (c) => c.accessPoint ?? '' },
      { id: 'channel', header: t('wifi.col.channel'), accessorFn: (c) => c.channel ?? '' },
      { id: 'role', header: t('wifi.col.role'), accessorFn: (c) => c.role ?? '' },
      { id: 'signal', header: t('wifi.col.signal'), accessorFn: (c) => c.signal ?? '' },
      {
        id: 'src',
        header: '',
        enableSorting: false,
        cell: (c) => <ShowSourceButton item={c.row.original} />,
      },
    ],
    [t],
  );
  const radios = (p: ApProfile) =>
    p.radios
      .map((r) =>
        [
          t('wifi.radio', { n: r.radio }),
          r.band ?? (r.mode ? t(`wifi.mode.${r.mode}`, { defaultValue: r.mode }) : ''),
          r.ssids.join(', '),
        ]
          .filter(Boolean)
          .join(' · '),
      )
      .join('; ');
  return (
    <Stack gap="md" p="md" data-testid="view-wifi">
      <Box>
        <Title order={5} mb={4}>
          {t('wifi.ssids')}
        </Title>
        <DataTable
          name="ssids"
          data={wireless.ssids}
          columns={ssidColumns}
          getRowId={(s) => s.name}
          height={220}
        />
      </Box>
      <Box>
        <Title order={5} mb={4}>
          {t('wifi.accessPoints')}
        </Title>
        <DataTable
          name="access-points"
          data={accessPoints}
          columns={apColumns}
          getRowId={(a) => a.serial || (a.mac ?? a.name)}
          height={260}
        />
      </Box>
      {clients.length > 0 && (
        <Box>
          <Title order={5} mb={4}>
            {t('wifi.clients')}
          </Title>
          <DataTable
            name="wifi-clients"
            data={clients}
            columns={clientColumns}
            getRowId={(c) => c.mac}
            height={260}
          />
        </Box>
      )}
      {!adopted && !instant && (
        <Paper withBorder p="sm" data-testid="ap-profiles">
          <Title order={5} mb={4}>
            {t('wifi.profiles')}
          </Title>
          <Stack gap={6}>
            {wireless.profiles.map((p) => (
              <Group
                key={p.name}
                gap="xs"
                wrap="nowrap"
                align="flex-start"
                data-testid="ap-profile"
              >
                <Text size="sm" fw={600}>
                  {p.name}
                </Text>
                {p.platform && (
                  <Badge size="sm" variant="default" tt="none">
                    {p.platform}
                  </Badge>
                )}
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {radios(p)}
                </Text>
                <SourceButton src={p.src} />
              </Group>
            ))}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
