// The sockets of the patch panels (#32): the survey from the PC. Every socket is linked by hand
// to any port of a device of the client, or marked free; the app proposes the likely ports, from
// the descriptions and from the order of the panels above a switch, and shows what the shows see
// on every port (MACs, LLDP/CDP neighbours, PoE). A proposal is only a proposal until it is
// confirmed.

import {
  Alert,
  Badge,
  Box,
  Button,
  Group,
  NumberInput,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  type MantineSize,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconExternalLink,
} from '@tabler/icons-react';
import {
  hostKey,
  portKey,
  portLive,
  sequenceLabels,
  socketOf,
  socketProblems,
  socketProposals,
  socketStatus,
  withSocket,
  withSockets,
  type DeviceModel,
  type DeviceState,
  type InfraDevice,
  type Infrastructure,
  type PanelSocket,
  type Rack,
  type RackFile,
  type RackItem,
  type SocketDevice,
  type SocketProblem,
  type SocketProposal,
} from '@ncv/core';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { portFill, type SocketLook } from './Front';

type Change = (file: RackFile) => RackFile;

/** What the sockets of a rack need to know of the client. */
export interface SocketTools {
  file: RackFile;
  rack: Rack;
  /** Devices of the site of the rack, for the proposals. */
  siteDevices: SocketDevice[];
  /** Every device of the client, those of the site first: any port can be chosen by hand. */
  devices: InfraDevice[];
  byKey: ReadonlyMap<string, InfraDevice>;
  modelOf(key: string): DeviceModel | null;
  stateOf(key: string): DeviceState | null;
  problems: SocketProblem[];
  proposals(item: RackItem): Map<number, SocketProposal[]>;
}

/** The site of the devices without one: a rack needs the name of a site. */
export const NO_SITE = '-';
/** The virtual controller of a cluster is one of its access points: it is in no rack (#85). */
export const rackable = (d: InfraDevice) => d.type !== 'wireless';

/** What the client has, for its sockets. */
export interface SocketSource {
  infra: Infrastructure;
  modelOf(key: string): DeviceModel | null;
  stateOf(key: string): DeviceState | null;
}

export function socketTools(
  { infra, modelOf, stateOf }: SocketSource,
  file: RackFile,
  rack: Rack,
): SocketTools {
  const byKey = new Map(infra.devices.map((d) => [d.key, d]));
  const siteName = (id: string) => infra.sites.find((s) => s.id === id)?.name || NO_SITE;
  const siteDevices = infra.devices
    .filter((d) => rackable(d) && siteName(d.site) === rack.site)
    .flatMap((d) => {
      const model = modelOf(d.key);
      return model ? [{ hostname: d.hostname, model }] : [];
    });
  const cache = new Map<string, ReturnType<typeof socketProposals>>();
  return {
    file,
    rack,
    siteDevices,
    devices: infra.devices,
    byKey,
    modelOf,
    stateOf,
    problems: socketProblems(file, (hostname) => {
      const device = byKey.get(hostKey(hostname));
      const model = device ? modelOf(device.key) : null;
      return model ? model.interfaces.map((i) => i.name) : null;
    }),
    proposals(panel) {
      let cached = cache.get(panel.id);
      if (!cached) {
        cached = socketProposals(file, rack, panel, siteDevices);
        cache.set(panel.id, cached);
      }
      return cached;
    },
  };
}

/** The name of a patch panel: its label, or "Patch panel". */
export const panelName = (t: TFunction, item: RackItem) => item.label ?? t('rack.kind.patch-panel');

const problemsOf = (tools: SocketTools, item: RackItem, n: number) =>
  tools.problems.filter((p) => p.rack === tools.rack.id && p.item === item.id && p.n === n);

/** How every socket of a panel is drawn. */
export function socketLooks(
  t: TFunction,
  tools: SocketTools,
  item: RackItem,
  proposals: Map<number, SocketProposal[]>,
): SocketLook[] {
  return Array.from({ length: item.ports ?? 24 }, (_, i) => {
    const n = i + 1;
    const socket = socketOf(item, n);
    const status = socketStatus(socket);
    const name = socket?.label ? `${n} · ${socket.label}` : String(n);
    const problem = problemsOf(tools, item, n).length > 0;
    if (status === 'linked') {
      const device = tools.byKey.get(hostKey(socket!.device!));
      const model = device ? tools.modelOf(device.key) : null;
      return {
        n,
        state: 'linked',
        ...(model ? { fill: portFill(model, socket!.port!) } : {}),
        problem,
        title: `${name} → ${socket!.device} ${socket!.port}`,
      };
    }
    if (status === 'free')
      return { n, state: 'free', problem, title: `${name} · ${t('rack.socket.free')}` };
    const proposed = (proposals.get(n) ?? []).length > 0;
    return {
      n,
      state: proposed ? 'proposed' : 'unknown',
      problem,
      title: `${name} · ${t(proposed ? 'rack.socket.proposed' : 'rack.socket.unknown')}`,
    };
  });
}

/** The port of a socket, by device and interface, as the select of the ports has it. */
const optionOf = (device: string, port: string) => `${hostKey(device)}|${port}`;

/** What the shows see on a port: state, VLAN, MACs, neighbours, PoE. */
export function PortOnSite({
  tools,
  device,
  port,
  compact = false,
  withStatus = true,
}: {
  tools: SocketTools;
  device: string;
  port: string;
  compact?: boolean;
  /** Not where the port is followed now: the shows say how it was. */
  withStatus?: boolean;
}) {
  const { t } = useTranslation();
  const known = tools.byKey.get(hostKey(device));
  const model = known ? tools.modelOf(known.key) : null;
  const iface = model?.interfaces.find((i) => i.name === port);
  if (!known || !model) {
    return (
      <Text size="xs" c="orange">
        {t('rack.socket.missingDevice', { name: device })}
      </Text>
    );
  }
  if (!iface) {
    return (
      <Text size="xs" c="orange">
        {t('rack.socket.missingPort', { name: device, port })}
      </Text>
    );
  }
  const state = tools.stateOf(known.key);
  const live = portLive(iface, state);
  const sp = iface.switchport;
  const vlan = iface.shutdown
    ? t('rack.socket.shutdown')
    : sp?.mode === 'access' || (sp && !sp.mode)
      ? t('rack.socket.access', { vlan: sp.accessVlan ?? 1 })
      : sp?.mode === 'trunk' || sp?.mode === 'general'
        ? t('rack.socket.trunk')
        : iface.ipv4[0]
          ? `${iface.ipv4[0].ip}/${iface.ipv4[0].prefix}`
          : '';
  const parts = [
    iface.description,
    vlan,
    withStatus && live.status ? live.status.statusText : '',
    live.macs.length > 0 ? t('rack.socket.macs', { count: live.macs.length }) : '',
    ...live.neighbors.map((n) => [n.device, n.platform].filter(Boolean).join(' · ')),
    live.poe?.watts ? t('rack.socket.poe', { watts: live.poe.watts }) : '',
  ].filter(Boolean);
  if (compact) {
    return (
      <Text size="xs" c="dimmed" data-testid="rack-port-summary">
        {parts.join(' · ') || t('rack.socket.nothingKnown')}
      </Text>
    );
  }
  return (
    <Stack gap={2} data-testid="rack-port-on-site" data-device={known.hostname} data-port={port}>
      {iface.description && <Text size="sm">{iface.description}</Text>}
      {(vlan || live.status) && (
        <Text size="sm">{[vlan, live.status?.statusText].filter(Boolean).join(' · ')}</Text>
      )}
      {!state && (
        <Text size="xs" c="dimmed" data-testid="rack-port-no-state">
          {t('rack.socket.noState')}
        </Text>
      )}
      {live.macs.slice(0, 4).map((m) => (
        <Text key={m.mac} size="xs" ff="monospace" data-testid="rack-port-mac">
          {[m.mac, m.vlan !== undefined ? `VLAN ${m.vlan}` : '', m.arp[0]?.ip]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      ))}
      {live.macs.length > 4 && (
        <Text size="xs" c="dimmed">
          {t('rack.socket.moreMacs', { count: live.macs.length - 4 })}
        </Text>
      )}
      {live.noMac && (
        <Text size="xs" c="orange">
          {t('rack.socket.noMac')}
        </Text>
      )}
      {live.neighbors.map((n) => (
        <Text key={`${n.protocol}-${n.device}`} size="xs" data-testid="rack-port-neighbor">
          {t('rack.socket.neighbor', {
            protocol: n.protocol.toUpperCase(),
            device: [n.device, n.platform].filter(Boolean).join(' · '),
          })}
        </Text>
      ))}
      {live.poe && (
        <Text size="xs">
          {t('rack.socket.poeState', {
            state: live.poe.oper,
            watts: live.poe.watts ?? 0,
            device: live.poe.device ?? '',
          })}
        </Text>
      )}
    </Stack>
  );
}

/** Any port of the client, by device: those of the site first. */
export function PortSelect({
  tools,
  socket,
  size,
  onChange,
}: {
  tools: SocketTools;
  socket: PanelSocket;
  size: MantineSize;
  onChange(port: { device: string; port: string } | null): void;
}) {
  const { t } = useTranslation();
  const siteKeys = new Set(tools.siteDevices.map((d) => hostKey(d.hostname)));
  const data = [...tools.devices]
    .sort((a, b) => Number(!siteKeys.has(a.key)) - Number(!siteKeys.has(b.key)))
    .flatMap((d) => {
      const model = tools.modelOf(d.key);
      const items = (model?.interfaces ?? [])
        .filter((i) => i.kind === 'physical' || i.kind === 'management')
        .map((i) => ({
          value: optionOf(d.hostname, i.name),
          label: i.description ? `${i.name} · ${i.description}` : i.name,
        }));
      return items.length > 0 ? [{ group: d.hostname, items }] : [];
    });
  const value = socketStatus(socket) === 'linked' ? optionOf(socket.device!, socket.port!) : null;
  return (
    <Select
      key={value ?? ''}
      size={size}
      label={t('rack.socket.port')}
      placeholder={t('rack.socket.choosePort')}
      data={data}
      value={value}
      searchable
      clearable
      limit={300}
      nothingFoundMessage={t('rack.socket.noPort')}
      onChange={(v) => {
        if (!v) return onChange(null);
        const [key, ...rest] = v.split('|');
        const device = tools.byKey.get(key!);
        if (device) onChange({ device: device.hostname, port: rest.join('|') });
      }}
      data-testid="rack-socket-port"
      comboboxProps={{ withinPortal: true }}
    />
  );
}

/** One socket: its label, the port behind it or free, the proposals, what is on the port. */
export function SocketPanel({
  tools,
  item,
  n,
  onSocket,
  onBack,
  onChange,
  onOpenDevice,
}: {
  tools: SocketTools;
  item: RackItem;
  n: number;
  onSocket(n: number): void;
  onBack(): void;
  onChange(change: Change): void;
  onOpenDevice(key: string, port?: string): void;
}) {
  const { t } = useTranslation();
  const socket: PanelSocket = socketOf(item, n) ?? { n };
  const status = socketStatus(socket);
  const proposals = tools.proposals(item).get(n) ?? [];
  const ports = item.ports ?? 24;
  const change = (patch: Partial<PanelSocket>) =>
    onChange((f) => withSocket(f, tools.rack.id, item.id, n, (s) => ({ ...s, ...patch })));
  const link = (device: string, port: string) => change({ device, port, free: undefined });
  const linked = status === 'linked' ? tools.byKey.get(hostKey(socket.device!)) : undefined;
  const problems = problemsOf(tools, item, n);

  return (
    <Stack gap="sm" data-testid="rack-socket-panel" data-n={n} data-status={status}>
      <Box>
        <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
          {tools.rack.name} · {panelName(t, item)}
        </Text>
        <Group gap="xs" align="center">
          <Title order={4} data-testid="rack-socket-title">
            {t('rack.socket.title', { n })}
          </Title>
          <Badge
            variant="light"
            color={status === 'linked' ? 'teal' : status === 'free' ? 'gray' : 'orange'}
            data-testid="rack-socket-status"
          >
            {t(`rack.socket.${status}`)}
          </Badge>
        </Group>
      </Box>
      <Group gap={6}>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconArrowLeft size={14} />}
          disabled={n <= 1}
          onClick={() => onSocket(n - 1)}
          data-testid="btn-socket-previous"
        >
          {t('rack.socket.previous')}
        </Button>
        <Button
          size="xs"
          variant="default"
          rightSection={<IconArrowRight size={14} />}
          disabled={n >= ports}
          onClick={() => onSocket(n + 1)}
          data-testid="btn-socket-next"
        >
          {t('rack.socket.next')}
        </Button>
      </Group>
      <TextInput
        key={`label-${n}`}
        size="xs"
        label={t('rack.socket.label')}
        defaultValue={socket.label ?? ''}
        maxLength={100}
        onChange={(e) => change({ label: e.currentTarget.value })}
        data-testid="rack-socket-label"
      />
      <PortSelect
        key={`port-${n}`}
        size="xs"
        tools={tools}
        socket={socket}
        onChange={(port) =>
          port ? link(port.device, port.port) : change({ device: undefined, port: undefined })
        }
      />
      <Group gap={6}>
        <Button
          size="xs"
          variant={status === 'free' ? 'filled' : 'default'}
          onClick={() => change({ free: true, device: undefined, port: undefined })}
          data-testid="btn-socket-free"
        >
          {t('rack.socket.markFree')}
        </Button>
        <Button
          size="xs"
          variant="subtle"
          disabled={status === 'unknown'}
          onClick={() => change({ free: undefined, device: undefined, port: undefined })}
          data-testid="btn-socket-unknown"
        >
          {t('rack.socket.markUnknown')}
        </Button>
      </Group>
      {problems.map((p) => (
        <Alert
          key={p.kind}
          color="red"
          variant="light"
          p="xs"
          icon={<IconAlertTriangle size={16} />}
          data-testid="rack-socket-problem"
          data-kind={p.kind}
        >
          <Text size="sm">
            {t(`rack.socketProblem.${p.kind}`, { n, panel: panelName(t, item) })}
          </Text>
        </Alert>
      ))}
      {status === 'linked' && (
        <Stack gap={4}>
          <Text fw={600} size="sm">
            {t('rack.socket.onPort', { device: socket.device, port: socket.port })}
          </Text>
          <PortOnSite tools={tools} device={socket.device!} port={socket.port!} />
          {linked && (
            <Button
              size="xs"
              variant="light"
              leftSection={<IconExternalLink size={14} />}
              onClick={() => onOpenDevice(linked.key, socket.port)}
              data-testid="btn-socket-open"
            >
              {t('rack.socket.open', { name: linked.hostname, port: socket.port })}
            </Button>
          )}
        </Stack>
      )}
      {status !== 'linked' && proposals.length > 0 && (
        <Stack gap={6} data-testid="rack-socket-proposals">
          <Text fw={600} size="sm">
            {t('rack.socket.proposals')}
          </Text>
          <Text size="xs" c="dimmed">
            {t('rack.socket.proposalsHelp')}
          </Text>
          {proposals.map((p) => (
            <Stack
              key={portKey(p.device, p.port)}
              gap={4}
              className="ncv-rack-proposal"
              data-testid="rack-socket-proposal"
              data-device={p.device}
              data-port={p.port}
              data-reason={p.reason}
            >
              <Text size="sm" fw={600}>
                {p.device} {p.port}
              </Text>
              <Text size="xs" c="dimmed">
                {t(`rack.reason.${p.reason}`, { description: p.description ?? '' })}
              </Text>
              <PortOnSite tools={tools} device={p.device} port={p.port} compact />
              <Group>
                <Button
                  size="compact-xs"
                  variant="light"
                  leftSection={<IconCheck size={12} />}
                  onClick={() => link(p.device, p.port)}
                  data-testid="btn-socket-confirm"
                >
                  {t('rack.socket.confirm')}
                </Button>
              </Group>
            </Stack>
          ))}
        </Stack>
      )}
      <TextInput
        key={`note-${n}`}
        size="xs"
        label={t('rack.socket.note')}
        defaultValue={socket.note ?? ''}
        maxLength={500}
        onChange={(e) => change({ note: e.currentTarget.value })}
        data-testid="rack-socket-note"
      />
      <Button size="xs" variant="subtle" onClick={onBack} data-testid="btn-socket-back">
        {t('rack.socket.back')}
      </Button>
    </Stack>
  );
}

/** The survey of a patch panel: how far it is, labels in sequence, proposals, every socket. */
export function SocketsSurvey({
  tools,
  item,
  onSocket,
  onChange,
}: {
  tools: SocketTools;
  item: RackItem;
  onSocket(n: number): void;
  onChange(change: Change): void;
}) {
  const { t } = useTranslation();
  const ports = item.ports ?? 24;
  const proposals = tools.proposals(item);
  const numbers = Array.from({ length: ports }, (_, i) => i + 1);
  const status = numbers.map((n) => socketStatus(socketOf(item, n)));
  const count = (s: string) => status.filter((x) => x === s).length;
  const [prefix, setPrefix] = useState('PDL-');
  const [first, setFirst] = useState<number | string>(1);
  /** Sockets not surveyed whose strongest proposal is a single one of these reasons. */
  const confirmable = (reasons: readonly string[]) =>
    numbers.flatMap((n) => {
      if (status[n - 1] !== 'unknown') return [];
      const list = proposals.get(n) ?? [];
      const best = list[0];
      if (!best || !reasons.includes(best.reason)) return [];
      if (list.filter((p) => p.reason === best.reason).length > 1) return [];
      return [{ n, proposal: best }];
    });
  const fromDescriptions = confirmable(['label', 'panel']);
  const inOrder = confirmable(['order']);
  const confirmAll = (list: { n: number; proposal: SocketProposal }[]) =>
    onChange((f) =>
      withSockets(f, tools.rack.id, item.id, (sockets) =>
        numbers.flatMap((n) => {
          const old = sockets.find((s) => s.n === n);
          const take = list.find((x) => x.n === n);
          if (!take) return old ? [old] : [];
          return [{ ...(old ?? { n }), device: take.proposal.device, port: take.proposal.port }];
        }),
      ),
    );

  return (
    <Stack gap="xs" data-testid="rack-survey">
      <Text fw={600} size="sm">
        {t('rack.survey.title')}
      </Text>
      <Text size="xs" c="dimmed" data-testid="rack-survey-summary">
        {t('rack.survey.summary', {
          linked: count('linked'),
          free: count('free'),
          unknown: count('unknown'),
          proposed: numbers.filter((n) => status[n - 1] === 'unknown' && proposals.has(n)).length,
        })}
      </Text>
      <Group gap="xs" align="flex-end" wrap="nowrap">
        <TextInput
          size="xs"
          label={t('rack.survey.prefix')}
          value={prefix}
          maxLength={60}
          onChange={(e) => setPrefix(e.currentTarget.value)}
          data-testid="rack-survey-prefix"
          style={{ flex: 1 }}
        />
        <NumberInput
          size="xs"
          label={t('rack.survey.first')}
          value={first}
          min={0}
          max={99999}
          allowDecimal={false}
          onChange={setFirst}
          data-testid="rack-survey-first"
          w={90}
        />
        <Button
          size="xs"
          variant="default"
          disabled={typeof first !== 'number'}
          onClick={() =>
            typeof first === 'number' &&
            onChange((f) =>
              withSockets(f, tools.rack.id, item.id, (sockets) =>
                sequenceLabels(ports, prefix, first).map(({ n, label }) => {
                  const old = sockets.find((s) => s.n === n) ?? { n };
                  return { ...old, label: old.label || label };
                }),
              ),
            )
          }
          data-testid="btn-survey-labels"
        >
          {t('rack.survey.labels')}
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        {t('rack.survey.labelsHelp')}
      </Text>
      {(fromDescriptions.length > 0 || inOrder.length > 0) && (
        <Group gap={6}>
          {fromDescriptions.length > 0 && (
            <Button
              size="xs"
              variant="light"
              leftSection={<IconCheck size={14} />}
              onClick={() => confirmAll(fromDescriptions)}
              data-testid="btn-survey-confirm-descriptions"
            >
              {t('rack.survey.confirmDescriptions', { count: fromDescriptions.length })}
            </Button>
          )}
          {inOrder.length > 0 && (
            <Button
              size="xs"
              variant="light"
              leftSection={<IconCheck size={14} />}
              onClick={() => confirmAll(inOrder)}
              data-testid="btn-survey-confirm-order"
            >
              {t('rack.survey.confirmOrder', { count: inOrder.length })}
            </Button>
          )}
        </Group>
      )}
      <Table fz="xs" verticalSpacing={2} highlightOnHover data-testid="rack-survey-table">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>#</Table.Th>
            <Table.Th>{t('rack.socket.label')}</Table.Th>
            <Table.Th>{t('rack.socket.port')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {numbers.map((n) => {
            const s = socketOf(item, n);
            const st = status[n - 1]!;
            const best = proposals.get(n)?.[0];
            return (
              <Table.Tr
                key={n}
                onClick={() => onSocket(n)}
                style={{ cursor: 'pointer' }}
                data-testid="rack-survey-row"
                data-n={n}
                data-status={st}
              >
                <Table.Td>{n}</Table.Td>
                <Table.Td>{s?.label ?? ''}</Table.Td>
                <Table.Td>
                  {st === 'linked' ? (
                    `${s!.device} ${s!.port}`
                  ) : st === 'free' ? (
                    <Text span size="xs" c="dimmed">
                      {t('rack.socket.free')}
                    </Text>
                  ) : best ? (
                    <Text span size="xs" c="orange">
                      {t('rack.survey.maybe', { port: `${best.device} ${best.port}` })}
                    </Text>
                  ) : (
                    <Text span size="xs" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}
