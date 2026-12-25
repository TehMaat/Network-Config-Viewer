// The survey of the sockets in front of the rack, on a phone (#127): one patch panel, one socket at
// a time, with large buttons. The sockets are those of the racks (#32). With the assistance, the
// server follows the ports of some devices, and the one that changes when a cable is unplugged is
// proposed for the socket.

import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Group,
  Loader,
  Paper,
  Progress,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconPlug,
  IconPlugOff,
} from '@tabler/icons-react';
import {
  likelyPort,
  linkedPorts,
  portKey,
  socketOf,
  socketStatus,
  withSocket,
  type PanelSocket,
  type PortChange,
  type Rack,
  type RackFile,
  type RackItem,
} from '@ncv/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DevicesDocument } from '../archive/useDevices';
import type { SaveState } from '../archive/useSavedDocument';
import { RackSaveState } from '../rack/RackView';
import {
  NO_SITE,
  panelName,
  PortOnSite,
  PortSelect,
  socketTools,
  type SocketSource,
  type SocketTools,
} from '../rack/Sockets';
import { AssistDialog } from './AssistDialog';
import { nextToSurvey } from './next';
import { usePortWatch, type PortWatching } from './usePortWatch';

interface Props extends SocketSource {
  client: string;
  racks: RackFile;
  onChange(change: (file: RackFile) => RackFile): void;
  saveState: SaveState;
  devices: DevicesDocument;
  /** Without it, the devices cannot be followed. */
  canEdit: boolean;
  /** The window with the devices that are read. */
  onDevices(): void;
}

interface Place {
  rack: Rack;
  item: RackItem;
}

export default function SurveyView(props: Props) {
  const { client, racks, onChange, saveState, devices, canEdit, onDevices } = props;
  const { infra, modelOf, stateOf } = props;
  const { t } = useTranslation();
  const panels = useMemo<Place[]>(
    () =>
      (racks.racks ?? []).flatMap((rack) =>
        rack.items
          .filter((item) => item.kind === 'patch-panel')
          .sort((a, b) => b.unit - a.unit)
          .map((item) => ({ rack, item })),
      ),
    [racks],
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const place = panels.find((p) => p.item.id === chosen) ?? panels[0] ?? null;
  const [n, setN] = useState(() => (place ? (nextToSurvey(place.item, 0) ?? 1) : 1));
  /** The last socket done, to go back to it when it was wrong. */
  const [last, setLast] = useState<{ item: string; n: number; text: string } | null>(null);
  const [asking, setAsking] = useState(false);

  // Any port of the client can be behind a socket.
  const known = useMemo(
    () =>
      infra.devices.flatMap((d) => {
        const model = modelOf(d.key);
        return model ? [{ hostname: d.hostname, model }] : [];
      }),
    [infra, modelOf],
  );
  const watching = usePortWatch(client, known);

  if (!place) {
    return (
      <Stack className="ncv-survey" data-testid="survey-view">
        <Title order={3}>{t('survey.title')}</Title>
        <Text c="dimmed" data-testid="survey-empty">
          {t('survey.noPanels')}
        </Text>
      </Stack>
    );
  }

  const { rack, item } = place;
  const tools = socketTools({ infra, modelOf, stateOf }, racks, rack);
  const ports = item.ports ?? 24;
  const numbers = Array.from({ length: ports }, (_, i) => i + 1);
  const at = Math.min(n, ports);
  const done = numbers.filter((x) => socketStatus(socketOf(item, x)) !== 'unknown').length;

  const go = (to: number, found?: { device: string; port: string }) => {
    setN(to);
    watching.next(found);
  };
  const choose = (id: string | null) => {
    const next = panels.find((p) => p.item.id === id);
    if (!next) return;
    setChosen(next.item.id);
    setLast(null);
    go(nextToSurvey(next.item, 0) ?? 1);
  };
  const change = (patch: Partial<PanelSocket>) =>
    onChange((f) => withSocket(f, rack.id, item.id, at, (s) => ({ ...s, ...patch })));
  /** The socket is done: on to the next one that is not. */
  const finish = (patch: Partial<PanelSocket>, text: string) => {
    change(patch);
    setLast({ item: item.id, n: at, text });
    const { device, port } = patch;
    go(nextToSurvey(item, at) ?? at, device && port ? { device, port } : undefined);
  };

  return (
    <Stack className="ncv-survey" gap="sm" data-testid="survey-view">
      <Group justify="space-between" align="flex-end" gap="xs">
        <Title order={3}>{t('survey.title')}</Title>
        <RackSaveState state={saveState} />
      </Group>
      <Select
        size="md"
        label={t('survey.panel')}
        data={panels.map((p) => ({
          value: p.item.id,
          label: [
            panelName(t, p.item),
            p.rack.name,
            p.rack.site === NO_SITE ? t('map.noSite') : p.rack.site,
          ].join(' · '),
        }))}
        value={item.id}
        allowDeselect={false}
        onChange={choose}
        data-testid="survey-panel"
      />
      <Assistance
        watching={watching}
        names={new Map((devices.doc.devices ?? []).map((d) => [d.id, d.name]))}
        canEdit={canEdit}
        onStart={() => setAsking(true)}
      />
      <Box>
        <Text size="sm" c="dimmed" data-testid="survey-progress" data-done={done}>
          {t('survey.progress', { done, count: ports })}
        </Text>
        <Progress value={(done / ports) * 100} color="teal" size="sm" mt={4} aria-hidden />
      </Box>
      <Box className="ncv-survey-grid" role="group" aria-label={t('survey.sockets')}>
        {numbers.map((x) => {
          const status = socketStatus(socketOf(item, x));
          return (
            <UnstyledButton
              key={x}
              className="ncv-survey-socket"
              data-status={status}
              aria-pressed={x === at}
              aria-label={`${t('rack.socket.title', { n: x })}, ${t(`rack.socket.${status}`)}`}
              onClick={() => go(x)}
              data-testid="survey-socket"
              data-n={x}
            >
              {x}
            </UnstyledButton>
          );
        })}
      </Box>
      <SocketCard
        key={`${item.id}-${at}`}
        tools={tools}
        item={item}
        n={at}
        watching={watching}
        onChange={change}
        onFinish={finish}
        onSocket={(to) => go(to)}
      />
      {last?.item === item.id && last.n !== at && (
        <Button
          variant="subtle"
          size="sm"
          h="auto"
          py={6}
          styles={{ label: { whiteSpace: 'normal' } }}
          onClick={() => go(last.n)}
          data-testid="survey-last"
        >
          {t('survey.last', { n: last.n, what: last.text })}
        </Button>
      )}
      {canEdit && (
        <AssistDialog
          client={client}
          document={devices}
          watching={watching}
          nearby={rack.items.flatMap((i) => (i.device ? [i.device] : []))}
          opened={asking}
          onClose={() => setAsking(false)}
          onDevices={() => {
            setAsking(false);
            onDevices();
          }}
        />
      )}
    </Stack>
  );
}

/** Whether some devices are followed, and how each of them is. */
function Assistance({
  watching,
  names,
  canEdit,
  onStart,
}: {
  watching: PortWatching;
  names: ReadonlyMap<string, string>;
  canEdit: boolean;
  onStart(): void;
}) {
  const { t } = useTranslation();
  if (!canEdit) return null;
  if (!watching.active) {
    return (
      <Button
        size="md"
        variant="light"
        leftSection={<IconPlugOff size={18} />}
        onClick={onStart}
        data-testid="btn-assist"
      >
        {t('survey.assist.button')}
      </Button>
    );
  }
  return (
    <Paper withBorder p="xs" data-testid="assist-state">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Stack gap={4}>
          {Object.entries(watching.devices).map(([id, d]) => (
            <Box
              key={id}
              data-testid="assist-watched"
              data-name={names.get(id)}
              data-state={d.state}
            >
              <Group gap={6} wrap="nowrap">
                {d.state === 'watching' ? (
                  <IconPlug size={16} color="var(--mantine-color-teal-6)" aria-hidden />
                ) : d.state === 'failed' ? (
                  <IconAlertTriangle size={16} color="var(--mantine-color-red-6)" aria-hidden />
                ) : (
                  <Loader size={14} />
                )}
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  <Text span fw={600} inherit>
                    {names.get(id)}
                  </Text>
                  : {t(`survey.assist.state.${d.state}`)}
                </Text>
              </Group>
              {d.state === 'failed' && (
                <Text size="xs" c="red">
                  {t(`live.error.${d.error}`, { defaultValue: t('live.error.generic') })}
                </Text>
              )}
              {d.state === 'watching' && d.missing.length > 0 && (
                <Text size="xs" c="orange" data-testid="assist-unknown">
                  {t('survey.assist.unknown', { names: d.missing.join(', ') })}
                </Text>
              )}
            </Box>
          ))}
        </Stack>
        <Group gap={4} wrap="nowrap">
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={onStart}
            data-testid="btn-assist-more"
          >
            {t('survey.assist.change')}
          </Button>
          <Button
            size="compact-sm"
            variant="subtle"
            color="red"
            onClick={watching.stop}
            data-testid="btn-assist-stop"
          >
            {t('survey.assist.stop')}
          </Button>
        </Group>
      </Group>
    </Paper>
  );
}

const COLOR = { linked: 'teal', free: 'gray', unknown: 'orange' } as const;
/** Proposals from the descriptions and the order: on a phone only the first ones. */
const PROPOSALS = 2;

function SocketCard({
  tools,
  item,
  n,
  watching,
  onChange,
  onFinish,
  onSocket,
}: {
  tools: SocketTools;
  item: RackItem;
  n: number;
  watching: PortWatching;
  onChange(patch: Partial<PanelSocket>): void;
  onFinish(patch: Partial<PanelSocket>, text: string): void;
  onSocket(n: number): void;
}) {
  const { t } = useTranslation();
  const socket: PanelSocket = socketOf(item, n) ?? { n };
  const status = socketStatus(socket);
  const ports = item.ports ?? 24;
  const proposals = (tools.proposals(item).get(n) ?? []).slice(0, PROPOSALS);
  const link = ({ device, port }: { device: string; port: string }) =>
    onFinish({ device, port, free: undefined }, `${device} ${port}`);
  return (
    <Paper withBorder p="sm" data-testid="survey-card" data-n={n} data-status={status}>
      <Stack gap="sm">
        <Group justify="space-between" wrap="nowrap">
          <ActionIcon
            size={44}
            variant="default"
            disabled={n <= 1}
            onClick={() => onSocket(n - 1)}
            aria-label={t('rack.socket.previous')}
            data-testid="btn-survey-previous"
          >
            <IconArrowLeft size={20} />
          </ActionIcon>
          <Stack gap={2} align="center">
            <Title order={3}>{t('rack.socket.title', { n })}</Title>
            <Badge variant="light" color={COLOR[status]}>
              {t(`rack.socket.${status}`)}
            </Badge>
          </Stack>
          <ActionIcon
            size={44}
            variant="default"
            disabled={n >= ports}
            onClick={() => onSocket(n + 1)}
            aria-label={t('rack.socket.next')}
            data-testid="btn-survey-next"
          >
            <IconArrowRight size={20} />
          </ActionIcon>
        </Group>
        <TextInput
          size="md"
          label={t('rack.socket.label')}
          defaultValue={socket.label ?? ''}
          maxLength={100}
          autoComplete="off"
          onChange={(e) => onChange({ label: e.currentTarget.value })}
          data-testid="survey-label"
        />
        {status === 'linked' && (
          <Box data-testid="survey-linked">
            <Text fw={600}>
              {t('rack.socket.onPort', { device: socket.device, port: socket.port })}
            </Text>
            <PortOnSite tools={tools} device={socket.device!} port={socket.port!} compact />
          </Box>
        )}
        {watching.active && (
          <Changes tools={tools} item={item} n={n} watching={watching} onLink={link} />
        )}
        {status === 'unknown' &&
          watching.watch.changes.length === 0 &&
          proposals.map((p) => (
            <Stack key={portKey(p.device, p.port)} gap={6} className="ncv-rack-proposal">
              <Text fw={600}>{t('rack.survey.maybe', { port: `${p.device} ${p.port}` })}</Text>
              <Text size="xs" c="dimmed">
                {t(`rack.reason.${p.reason}`, { description: p.description ?? '' })}
              </Text>
              <Button
                size="md"
                variant="light"
                leftSection={<IconCheck size={18} />}
                onClick={() => link(p)}
                data-testid="btn-survey-proposal"
              >
                {t('rack.socket.confirm')}
              </Button>
            </Stack>
          ))}
        <PortSelect
          size="md"
          tools={tools}
          socket={socket}
          onChange={(port) =>
            onChange(port ? { ...port, free: undefined } : { device: undefined, port: undefined })
          }
        />
        <Group grow>
          <Button
            size="md"
            variant={status === 'free' ? 'filled' : 'default'}
            onClick={() =>
              onFinish(
                { free: true, device: undefined, port: undefined },
                t('rack.socket.free').toLowerCase(),
              )
            }
            data-testid="btn-survey-free"
          >
            {t('rack.socket.markFree')}
          </Button>
          <Button
            size="md"
            variant="default"
            disabled={status === 'unknown'}
            onClick={() => onChange({ free: undefined, device: undefined, port: undefined })}
            data-testid="btn-survey-unknown"
          >
            {t('rack.socket.markUnknown')}
          </Button>
        </Group>
        <TextInput
          size="md"
          label={t('rack.socket.note')}
          defaultValue={socket.note ?? ''}
          maxLength={500}
          autoComplete="off"
          onChange={(e) => onChange({ note: e.currentTarget.value })}
          data-testid="survey-note"
        />
      </Stack>
    </Paper>
  );
}

/** More than these are not one cable: the others stay in the number. */
const CHANGES = 4;

/** The ports that have changed since the socket was chosen. */
function Changes({
  tools,
  item,
  n,
  watching,
  onLink,
}: {
  tools: SocketTools;
  item: RackItem;
  n: number;
  watching: PortWatching;
  onLink(port: PortChange): void;
}) {
  const { t } = useTranslation();
  const { changes } = watching.watch;
  const likely = likelyPort(changes);
  const linked = linkedPorts(tools.file);
  const lost = Object.values(watching.devices).some((d) => d.state === 'lost');

  // The eyes are on the rack: the phone says it has found something.
  const found = likely ? portKey(likely.device, likely.port) : null;
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (found && found !== told.current) navigator.vibrate?.(120);
    told.current = found;
  }, [found]);

  return (
    <Box aria-live="polite" data-testid="survey-changes" data-count={changes.length}>
      {lost && (
        <Alert color="orange" variant="light" p="xs" mb="xs" data-testid="survey-lost">
          <Text size="sm">{t('survey.lost')}</Text>
        </Alert>
      )}
      {changes.length === 0 ? (
        <Text size="sm">{t('survey.unplug', { n })}</Text>
      ) : (
        <Stack gap="xs">
          {!likely && <Text size="sm">{t('survey.again')}</Text>}
          {changes.slice(0, CHANGES).map((c) => {
            const key = portKey(c.device, c.port);
            const elsewhere = (linked.get(key) ?? []).find(
              (p) => p.item.id !== item.id || p.socket.n !== n,
            );
            return (
              <Stack
                key={key}
                gap={6}
                className="ncv-rack-proposal"
                data-testid="survey-change"
                data-device={c.device}
                data-port={c.port}
                data-up={c.up}
                data-likely={c === likely}
              >
                <Text fw={700}>
                  {c.device} {c.port}
                </Text>
                <Text size="sm">
                  {t(c.up ? 'survey.wentUp' : 'survey.wentDown')}
                  {c.times > 1 ? `, ${t('survey.times', { count: c.times })}` : ''}
                </Text>
                <PortOnSite
                  tools={tools}
                  device={c.device}
                  port={c.port}
                  compact
                  withStatus={false}
                />
                {elsewhere && (
                  <Text size="sm" c="orange" data-testid="survey-elsewhere">
                    {t('survey.elsewhere', {
                      panel: panelName(t, elsewhere.item),
                      n: elsewhere.socket.n,
                    })}
                  </Text>
                )}
                <Button
                  size="md"
                  variant={c === likely ? 'filled' : 'light'}
                  leftSection={<IconCheck size={18} />}
                  onClick={() => onLink(c)}
                  data-testid="btn-survey-this"
                >
                  {t('survey.this')}
                </Button>
              </Stack>
            );
          })}
          {changes.length > CHANGES && (
            <Text size="sm" c="dimmed">
              {t('survey.moreChanges', { count: changes.length - CHANGES })}
            </Text>
          )}
        </Stack>
      )}
    </Box>
  );
}
