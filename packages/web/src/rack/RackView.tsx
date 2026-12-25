// The racks of the client (#31): for every site one rack or more, with the devices of the
// client and generic items in their units. The fronts are drawn from the ports the app knows,
// with the colours of their VLANs; a click on a port opens the device on that port. Items are
// moved by dragging them, or with the arrows of the keyboard, only where there is room.

import {
  Alert,
  Badge,
  Box,
  Button,
  Group,
  Menu,
  Modal,
  NumberInput,
  Paper,
  ScrollArea,
  Select,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconArrowDown,
  IconArrowsExchange,
  IconArrowUp,
  IconDeviceMobile,
  IconDownload,
  IconExternalLink,
  IconFileImport,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react';
import {
  allItemIds,
  defaultItemHeight,
  deviceFront,
  deviceHeight,
  deviceType,
  fits,
  freeUnit,
  hostKey,
  isSwitchConvertible,
  itemTop,
  ITEM_UNITS,
  moveItem,
  newRackId,
  PATCH_PANEL_PORTS,
  placementsOf,
  RACK_ITEM_KINDS,
  RACK_UNITS,
  rackProblems,
  linkedPorts,
  portKey,
  withRack,
  type DeviceModel,
  type DeviceState,
  type InfraDevice,
  type Infrastructure,
  type NetboxContext,
  type Rack,
  type RackFile,
  type RackItem,
  type RackItemKind,
  type RackProblem,
} from '@ncv/core';
import {
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { DevicesDocument } from '../archive/useDevices';
import type { SaveState as SaveStateValue } from '../archive/useSavedDocument';
import { safeFileName, saveBlob } from '../export/download';
import { elementPicture } from '../export/picture';
import { DeviceFront, PatchPanelFront, type SocketLook } from './Front';
import { ImportNetbox } from './ImportNetbox';
import { ImportSockets } from './ImportSockets';
import { position } from './position';
import {
  NO_SITE,
  panelName,
  rackable,
  socketLooks,
  SocketPanel,
  SocketsSurvey,
  socketTools,
} from './Sockets';

/** Height of a unit in the drawing, in pixels. */
const UH = 40;

type Change = (file: RackFile) => RackFile;

/** The site and the rack looked at last: the view opens there again while the page is open. */
const lastSeen: { site: string | null; rack: string | null } = { site: null, rack: null };
function remember(site: string | null, rack: string | null) {
  lastSeen.site = site;
  lastSeen.rack = rack;
}

export interface RackViewProps {
  infra: Infrastructure;
  modelOf(key: string): DeviceModel | null;
  /** The real state of a device from its shows (#32): MACs, neighbours and PoE of the ports. */
  stateOf(key: string): DeviceState | null;
  racks: RackFile;
  onChange(change: Change): void;
  saveState: SaveStateValue;
  /** Base of the names of the exported files. */
  exportName: string;
  /** Opens the views of a device of the client, on a port when there is one. */
  onOpenDevice(key: string, port?: string): void;
  /** The cabling of the switch that takes the place of one (#98). */
  onPlanSwitch(key: string): void;
  /** The survey of the sockets in front of the rack (#127), in a client. */
  onSurvey?(): void;
  /** The client whose NetBox can be read (#129), with its list of the devices. */
  netbox?: { client: string; devices: DevicesDocument };
  /** Only the racks of this site, by name: the page of the site (#56). */
  site?: string;
  /** Inside another page, which has the title and scrolls. */
  embedded?: boolean;
}

/** Where the racks are: in the client, being written, or only in this tab. */
export function RackSaveState({ state }: { state: SaveStateValue }) {
  const { t } = useTranslation();
  const color = {
    tab: 'orange',
    loading: 'dimmed',
    saving: 'dimmed',
    saved: 'teal',
    error: 'red',
    readonly: 'orange',
    conflict: 'red',
  };
  return (
    <Text size="xs" c={color[state]} data-testid="rack-save-state" data-state={state}>
      {t(`rack.save.${state}`)}
    </Text>
  );
}

/** Units of a stack: one member when the configuration has no stack. */
/** The units of a stack; the modules and the fabric extenders of a Nexus are not (#77). */
const membersOf = (model: DeviceModel | null) =>
  Math.max(model?.stack.filter((s) => !s.kind).length ?? 0, 1);

export default function RackView({
  infra,
  modelOf,
  stateOf,
  racks,
  onChange,
  saveState,
  exportName,
  onOpenDevice,
  onPlanSwitch,
  onSurvey,
  netbox,
  site: onlySite,
  embedded = false,
}: RackViewProps) {
  const { t } = useTranslation();
  const all = useMemo(() => racks.racks ?? [], [racks]);
  const siteName = (id: string) => infra.sites.find((s) => s.id === id)?.name || NO_SITE;
  const siteLabel = (name: string) => (name === NO_SITE ? t('map.noSite') : name);
  // The sites of the map with devices, then those named only by a rack (a site renamed since).
  const sites = useMemo(() => {
    if (onlySite !== undefined) return [onlySite];
    const names = infra.sites
      .filter((s) => s.devices.length > 0)
      .map((s) => s.name || NO_SITE)
      .concat(all.map((r) => r.site));
    return [...new Set(names)];
  }, [infra, all, onlySite]);
  const byKey = useMemo(() => new Map(infra.devices.map((d) => [d.key, d])), [infra]);
  const deviceOfItem = (item: RackItem) =>
    item.kind === 'device' && item.device ? byKey.get(hostKey(item.device)) : undefined;

  const [site, setSite] = useState<string | null>(lastSeen.site);
  const currentSite =
    onlySite ?? (site && sites.includes(site) ? site : (all[0]?.site ?? sites[0] ?? null));
  const siteRacks = all.filter((r) => r.site === currentSite);
  const [rackId, setRackId] = useState<string | null>(lastSeen.rack);
  const rack = siteRacks.find((r) => r.id === rackId) ?? siteRacks[0] ?? null;
  const [selected, setSelected] = useState<string | null>(null);
  const item = rack?.items.find((i) => i.id === selected) ?? null;
  /** The socket chosen on the patch panel chosen (#32). */
  const [socket, setSocket] = useState<number | null>(null);
  const select = (id: string | null, n: number | null = null) => {
    setSelected(id);
    setSocket(n);
  };
  /** The unit chosen in the drawing for a new item. */
  const [slot, setSlot] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  /** The sockets from a file (#94). */
  const [importing, setImporting] = useState<'file' | 'netbox' | null>(null);
  const [exportFailed, setExportFailed] = useState(false);
  const drawing = useRef<HTMLDivElement>(null);

  const chooseSite = (name: string) => {
    remember(name, null);
    setSite(name);
    setRackId(null);
    select(null);
    setSlot(null);
  };
  const chooseRack = (id: string | null) => {
    remember(currentSite, id);
    setRackId(id);
    select(null);
    setSlot(null);
  };

  /** What NetBox is compared with (#129). */
  const context = useMemo<NetboxContext>(
    () => ({
      racks,
      devices: infra.devices.map((d) => {
        const model = modelOf(d.key);
        return {
          hostname: d.hostname,
          stacked: membersOf(model) > 1,
          ports: (model?.interfaces ?? [])
            .filter((i) => i.kind === 'physical' || i.kind === 'management')
            .map((i) => i.name),
        };
      }),
      siteOf: (hostname) => {
        const at = byKey.get(hostKey(hostname))?.site;
        return infra.sites.find((s) => s.id === at)?.name;
      },
    }),
    [racks, infra, modelOf, byKey],
  );

  const hostnames = useMemo(() => infra.devices.map((d) => d.hostname), [infra]);
  const problems = rack
    ? rackProblems(
        rack,
        hostnames,
        (item) => {
          const device = deviceOfItem(item);
          const model = device ? modelOf(device.key) : null;
          return model ? deviceFront(model, item.member ?? 1).notInType : [];
        },
        // A device moved to another site on the map, still in this rack (#56).
        (host) => {
          const device = byKey.get(hostKey(host));
          return device ? siteName(device.site) : undefined;
        },
      )
    : [];

  // The sockets of the patch panels (#32): proposals from the devices of the site of the rack.
  const tools = rack ? socketTools({ infra, modelOf, stateOf }, racks, rack) : null;
  /** The socket in front of a port, for the title of the port in the drawing. */
  const linked = linkedPorts(racks);
  const socketOfPort = (device: string, port: string) =>
    (linked.get(portKey(device, port)) ?? [])
      .map(
        (p) =>
          `${panelName(t, p.item)} · ${p.socket.n}${p.socket.label ? ` (${p.socket.label})` : ''}`,
      )
      .join(', ') || undefined;

  const exportPicture = async (format: 'png' | 'svg') => {
    if (!drawing.current || !rack) return;
    setExportFailed(false);
    try {
      const background = getComputedStyle(drawing.current).backgroundColor;
      const blob = await elementPicture(drawing.current, format, background);
      saveBlob(blob, `${safeFileName(exportName)}-rack-${safeFileName(rack.name)}.${format}`);
    } catch {
      setExportFailed(true);
    }
  };

  const shownRacks = onlySite !== undefined ? siteRacks : all;
  const body = (
    <Stack p={embedded ? 0 : 'md'} gap="sm" data-testid="rack-view">
      <Group justify="space-between" align="flex-end" gap="xs">
        <Box>
          {!embedded && <Title order={3}>{t('rack.title')}</Title>}
          <Text size="sm" c="dimmed" data-testid="rack-summary">
            {t('rack.summary', {
              racks: t('rack.racks', { count: shownRacks.length }),
              items: t('rack.items', {
                count: shownRacks.reduce((n, r) => n + r.items.length, 0),
              }),
            })}
          </Text>
        </Box>
        <RackSaveState state={saveState} />
      </Group>
      {sites.length === 0 ? (
        <Text c="dimmed" data-testid="rack-no-sites">
          {t('rack.noDevices')}
        </Text>
      ) : (
        <>
          <Group
            gap={6}
            data-testid="rack-sites"
            display={onlySite !== undefined ? 'none' : undefined}
          >
            {sites.map((name) => (
              <Button
                key={name}
                size="xs"
                variant={name === currentSite ? 'filled' : 'default'}
                onClick={() => chooseSite(name)}
                data-testid="rack-site"
                data-site={name}
                data-active={name === currentSite ? 'yes' : 'no'}
                rightSection={
                  <Badge size="xs" variant="light" color="gray" circle>
                    {all.filter((r) => r.site === name).length}
                  </Badge>
                }
              >
                {siteLabel(name)}
              </Button>
            ))}
          </Group>
          <Group justify="space-between" gap="xs" wrap="nowrap" align="flex-end">
            <Tabs value={rack?.id ?? null} onChange={chooseRack} style={{ flex: 1, minWidth: 0 }}>
              <Tabs.List>
                {siteRacks.map((r) => (
                  <Tabs.Tab key={r.id} value={r.id} data-testid="rack-tab" data-rack={r.name}>
                    {r.name}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs>
            <Group gap={6} wrap="nowrap">
              <Button
                size="xs"
                variant="light"
                leftSection={<IconPlus size={14} />}
                onClick={() => setCreating(true)}
                data-testid="btn-rack-new"
              >
                {t('rack.new.button')}
              </Button>
              {netbox ? (
                <Menu position="bottom-end" withinPortal>
                  <Menu.Target>
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconFileImport size={14} />}
                      data-testid="btn-rack-import"
                    >
                      {t('rack.import.menu')}
                    </Button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item
                      disabled={!rack}
                      onClick={() => setImporting('file')}
                      data-testid="btn-sockets-import"
                    >
                      {t('rack.import.fromFile')}
                    </Menu.Item>
                    <Menu.Item
                      onClick={() => setImporting('netbox')}
                      data-testid="btn-netbox-import"
                    >
                      {t('rack.import.fromNetbox')}
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              ) : (
                rack && (
                  <Button
                    size="xs"
                    variant="light"
                    leftSection={<IconFileImport size={14} />}
                    onClick={() => setImporting('file')}
                    data-testid="btn-sockets-import"
                  >
                    {t('rack.import.button')}
                  </Button>
                )
              )}
              {onSurvey && (
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconDeviceMobile size={14} />}
                  onClick={onSurvey}
                  data-testid="btn-rack-survey"
                >
                  {t('survey.button')}
                </Button>
              )}
              {rack && (
                <Menu position="bottom-end" withinPortal>
                  <Menu.Target>
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconDownload size={14} />}
                      data-testid="btn-rack-export"
                    >
                      {t('rack.export.button')}
                    </Button>
                  </Menu.Target>
                  <Menu.Dropdown>
                    <Menu.Item
                      onClick={() => void exportPicture('png')}
                      data-testid="btn-rack-export-png"
                    >
                      {t('rack.export.png')}
                    </Menu.Item>
                    <Menu.Item
                      onClick={() => void exportPicture('svg')}
                      data-testid="btn-rack-export-svg"
                    >
                      {t('rack.export.svg')}
                    </Menu.Item>
                  </Menu.Dropdown>
                </Menu>
              )}
            </Group>
          </Group>
          {exportFailed && (
            <Text size="xs" c="red" data-testid="rack-export-error">
              {t('rack.export.error')}
            </Text>
          )}
          {!rack ? (
            <Text c="dimmed" data-testid="rack-empty">
              {t('rack.empty', { site: siteLabel(currentSite ?? NO_SITE) })}
            </Text>
          ) : (
            <>
              <Text size="sm" c="dimmed">
                {t('rack.help')}
              </Text>
              <Box className="ncv-rack-layout">
                <Paper withBorder className="ncv-rack-canvas">
                  <RackDrawing
                    ref={drawing}
                    rack={rack}
                    problems={problems}
                    selected={item?.id ?? null}
                    selectedSocket={socket}
                    slot={slot}
                    modelOf={modelOf}
                    deviceOfItem={deviceOfItem}
                    socketLooks={(panel) => socketLooks(t, tools!, panel, tools!.proposals(panel))}
                    socketOfPort={socketOfPort}
                    onSelect={(id) => {
                      select(id);
                      setSlot(null);
                    }}
                    onSocket={(id, n) => {
                      select(id, n);
                      setSlot(null);
                    }}
                    onSlot={(unit) => {
                      select(null);
                      setSlot(unit);
                    }}
                    onMove={(id, unit) => onChange((f) => moveItem(f, rack.id, id, unit))}
                    onPort={(key, port) => onOpenDevice(key, port)}
                  />
                </Paper>
                <Paper withBorder p="sm" className="ncv-rack-panel" data-testid="rack-panel">
                  {item && item.kind === 'patch-panel' && socket !== null && tools ? (
                    <SocketPanel
                      tools={tools}
                      item={item}
                      n={socket}
                      onSocket={(n) => setSocket(n)}
                      onBack={() => setSocket(null)}
                      onChange={onChange}
                      onOpenDevice={onOpenDevice}
                    />
                  ) : item ? (
                    <ItemPanel
                      key={item.id}
                      rack={rack}
                      item={item}
                      device={deviceOfItem(item)}
                      modelOf={modelOf}
                      siteLabel={siteLabel(rack.site)}
                      onChange={onChange}
                      onClose={() => select(null)}
                      onOpenDevice={onOpenDevice}
                      onPlanSwitch={onPlanSwitch}
                      survey={
                        item.kind === 'patch-panel' && tools ? (
                          <SocketsSurvey
                            tools={tools}
                            item={item}
                            onSocket={(n) => setSocket(n)}
                            onChange={onChange}
                          />
                        ) : null
                      }
                    />
                  ) : (
                    <RackPanel
                      key={rack.id}
                      rack={rack}
                      racks={racks}
                      sites={sites}
                      siteLabel={siteLabel}
                      devices={infra.devices.filter(
                        (d) => rackable(d) && siteName(d.site) === rack.site,
                      )}
                      problems={problems}
                      socketProblems={tools!.problems
                        .filter((p) => p.rack === rack.id)
                        .map((p) => {
                          const panel = rack.items.find((i) => i.id === p.item);
                          return {
                            kind: p.kind,
                            text: t(`rack.socketProblem.${p.kind}`, {
                              n: p.n,
                              panel: panel ? panelName(t, panel) : '',
                            }),
                            item: p.item,
                            n: p.n,
                          };
                        })}
                      onProblem={(id, n) => select(id, n)}
                      modelOf={modelOf}
                      slot={slot}
                      onChange={onChange}
                      onAdded={(id) => {
                        select(id);
                        setSlot(null);
                      }}
                      onRemoved={() => chooseRack(null)}
                      onMovedSite={(name) => {
                        remember(name, rack.id);
                        setSite(name);
                        setRackId(rack.id);
                      }}
                      itemName={(i) => itemName(t, i, deviceOfItem(i), modelOf)}
                    />
                  )}
                </Paper>
              </Box>
            </>
          )}
        </>
      )}
    </Stack>
  );

  return (
    <>
      {embedded ? (
        body
      ) : (
        <ScrollArea h="calc(100dvh - var(--app-shell-header-height, 56px))" type="auto">
          {body}
        </ScrollArea>
      )}
      {importing === 'file' && (
        <ImportSockets
          racks={racks}
          templateRacks={shownRacks}
          devices={infra.devices}
          modelOf={modelOf}
          exportName={exportName}
          siteLabel={siteLabel}
          onImport={onChange}
          onClose={() => setImporting(null)}
        />
      )}
      {importing === 'netbox' && netbox && (
        <ImportNetbox
          client={netbox.client}
          document={netbox.devices}
          context={context}
          sites={sites}
          siteLabel={siteLabel}
          onImport={(change, plan) => {
            onChange(change);
            // Where something has changed: the racks of the site open can be the same as before.
            const at = [...plan.racks, ...plan.items].find(
              (r) => r.status === 'new' || r.status === 'changed',
            );
            if (at && at.site !== currentSite) chooseSite(at.site);
          }}
          onClose={() => setImporting(null)}
        />
      )}
      <NewRackDialog
        opened={creating}
        sites={sites}
        site={currentSite}
        siteLabel={siteLabel}
        onClose={() => setCreating(false)}
        onCreate={(values) => {
          const id = newRackId(
            'r',
            all.map((r) => r.id),
          );
          onChange((f) => ({ ...f, racks: [...(f.racks ?? []), { id, ...values, items: [] }] }));
          setCreating(false);
          setSite(values.site);
          remember(values.site, id);
          setRackId(id);
          select(null);
          setSlot(null);
        }}
      />
    </>
  );
}

/** The name of an item and the line under it. */
function itemName(
  t: TFunction,
  item: RackItem,
  device: InfraDevice | undefined,
  modelOf: (key: string) => DeviceModel | null,
): { name: string; detail: string } {
  if (item.kind === 'device') {
    const model = device ? modelOf(device.key) : null;
    const stacked = membersOf(model) > 1 || item.member !== undefined;
    const host = device?.hostname ?? item.device ?? '';
    const name = stacked ? `${host} · ${item.member ?? 1}` : host;
    const detail = device
      ? [device.model, item.label].filter(Boolean).join(' · ')
      : t('rack.missingDevice');
    return { name, detail };
  }
  const kind = t(`rack.kind.${item.kind}`);
  const ports = item.kind === 'patch-panel' ? t('rack.sockets', { count: item.ports ?? 24 }) : '';
  return item.label
    ? { name: item.label, detail: item.note ?? kind }
    : { name: kind, detail: item.note ?? ports };
}

interface DrawingProps {
  ref: Ref<HTMLDivElement>;
  rack: Rack;
  problems: RackProblem[];
  selected: string | null;
  selectedSocket: number | null;
  slot: number | null;
  modelOf(key: string): DeviceModel | null;
  deviceOfItem(item: RackItem): InfraDevice | undefined;
  socketLooks(panel: RackItem): SocketLook[];
  socketOfPort(device: string, port: string): string | undefined;
  onSelect(id: string): void;
  onSocket(id: string, n: number): void;
  onSlot(unit: number): void;
  onMove(id: string, unit: number): void;
  onPort(key: string, port: string): void;
}

interface Drag {
  id: string;
  pointer: number;
  startY: number;
  start: number;
  unit: number;
  moved: boolean;
}

/** The rack as it is: the units numbered from the bottom, the items in them. */
function RackDrawing({
  ref,
  rack,
  problems,
  selected,
  selectedSocket,
  slot,
  modelOf,
  deviceOfItem,
  socketLooks: looksOf,
  socketOfPort,
  onSelect,
  onSocket,
  onSlot,
  onMove,
  onPort,
}: DrawingProps) {
  const { t } = useTranslation();
  const [drag, setDrag] = useState<Drag | null>(null);
  const troubled = new Set(problems.flatMap((p) => p.items));
  const units = Array.from({ length: rack.units }, (_, i) => rack.units - i);
  const taken = new Set(rack.items.flatMap((i) => range(i.unit, itemTop(i))));
  const topOf = (unit: number, height: number) => (rack.units - (unit + height - 1)) * UH;

  const down = (e: ReactPointerEvent<HTMLDivElement>, item: RackItem) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({
      id: item.id,
      pointer: e.pointerId,
      startY: e.clientY,
      start: item.unit,
      unit: item.unit,
      moved: false,
    });
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>, item: RackItem) => {
    if (!drag || drag.id !== item.id || drag.pointer !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    const unit = clamp(drag.start - Math.round(dy / UH), 1, rack.units - item.height + 1);
    setDrag({ ...drag, unit, moved: drag.moved || Math.abs(dy) > 4 });
  };
  const up = (item: RackItem) => {
    if (!drag || drag.id !== item.id) return;
    setDrag(null);
    if (!drag.moved) onSelect(item.id);
    else if (drag.unit !== item.unit && fits(rack, drag.unit, item.height, item.id)) {
      onMove(item.id, drag.unit);
    }
  };

  return (
    <div className="ncv-rack-drawing" ref={ref} data-testid="rack-drawing" data-rack={rack.name}>
      <div className="ncv-rack-title">{rack.name}</div>
      <div className="ncv-rack-frame" style={{ height: rack.units * UH }}>
        <div className="ncv-rack-numbers">
          {units.map((u) => (
            <div key={u} className="ncv-rack-number" style={{ height: UH }}>
              {u}
            </div>
          ))}
        </div>
        <div className="ncv-rack-units">
          {units
            .filter((u) => !taken.has(u))
            .map((u) => (
              <button
                key={u}
                type="button"
                className={`ncv-rack-slot${slot === u ? ' ncv-rack-slot-chosen' : ''}`}
                style={{ top: topOf(u, 1), height: UH }}
                aria-label={t('rack.slot', { unit: u })}
                data-testid="rack-slot"
                data-unit={u}
                onClick={() => onSlot(u)}
              />
            ))}
          {rack.items.map((item) => {
            const dragging = drag?.id === item.id && drag.moved;
            const unit = dragging ? drag.unit : item.unit;
            const blocked = dragging && !fits(rack, unit, item.height, item.id);
            const device = deviceOfItem(item);
            const model = device ? modelOf(device.key) : null;
            const { name, detail } = itemName(t, item, device, modelOf);
            return (
              <div
                key={item.id}
                className={`ncv-rack-item ncv-rack-item-${item.kind}${
                  item.id === selected ? ' ncv-rack-item-selected' : ''
                }${troubled.has(item.id) ? ' ncv-rack-item-problem' : ''}${
                  dragging ? ' ncv-rack-item-dragging' : ''
                }${blocked ? ' ncv-rack-item-blocked' : ''}`}
                style={{ top: topOf(unit, item.height), height: item.height * UH }}
                role="button"
                tabIndex={0}
                aria-label={`${name} · ${position(t, { ...item, unit })}`}
                data-testid="rack-item"
                data-id={item.id}
                data-kind={item.kind}
                data-name={name}
                data-unit={item.unit}
                data-selected={item.id === selected ? 'yes' : 'no'}
                onPointerDown={(e) => down(e, item)}
                onPointerMove={(e) => move(e, item)}
                onPointerUp={() => up(item)}
                onPointerCancel={() => setDrag(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(item.id);
                  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    const to = item.unit + (e.key === 'ArrowUp' ? 1 : -1);
                    if (fits(rack, to, item.height, item.id)) onMove(item.id, to);
                  }
                }}
              >
                {item.kind === 'cable-manager' || item.kind === 'blank' ? (
                  <span className="ncv-rack-band">{item.label ?? t(`rack.kind.${item.kind}`)}</span>
                ) : (
                  <>
                    <div className="ncv-rack-name">
                      <span className="ncv-rack-name-main">{name}</span>
                      {detail && <span className="ncv-rack-name-detail">{detail}</span>}
                    </div>
                    <div className="ncv-rack-ports">
                      {item.kind === 'device' && model && device ? (
                        <DeviceFront
                          model={model}
                          member={item.member ?? 1}
                          itemId={item.id}
                          onPort={(port) => onPort(device.key, port)}
                          portNote={(port) => socketOfPort(device.hostname, port)}
                        />
                      ) : item.kind === 'patch-panel' ? (
                        <PatchPanelFront
                          ports={item.ports ?? 24}
                          sockets={looksOf(item)}
                          selected={item.id === selected ? selectedSocket : null}
                          onSocket={(n) => onSocket(item.id, n)}
                        />
                      ) : null}
                    </div>
                    {troubled.has(item.id) && (
                      <IconAlertTriangle size={16} className="ncv-rack-warning" />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

/** A row of the detail: a name and its value. */
function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <Text size="sm" c="dimmed" w={90} style={{ flexShrink: 0 }}>
        {label}
      </Text>
      <Text size="sm" data-testid={testId}>
        {value}
      </Text>
    </Group>
  );
}

/** An item chosen in the drawing: what it is, where, and how to change it. */
function ItemPanel({
  rack,
  item,
  device,
  modelOf,
  siteLabel,
  onChange,
  onClose,
  onOpenDevice,
  onPlanSwitch,
  survey,
}: {
  rack: Rack;
  item: RackItem;
  survey?: ReactNode;
  device: InfraDevice | undefined;
  modelOf(key: string): DeviceModel | null;
  siteLabel: string;
  onChange(change: Change): void;
  onClose(): void;
  onOpenDevice(key: string, port?: string): void;
  onPlanSwitch(key: string): void;
}) {
  const { t } = useTranslation();
  const { name, detail } = itemName(t, item, device, modelOf);
  const model = device ? modelOf(device.key) : null;
  const members = membersOf(model);
  const type = deviceType(model?.model ?? device?.model);
  const [height, setHeight] = useState<number | string>(item.height);
  const heightFits = typeof height === 'number' && fits(rack, item.unit, height, item.id);
  const change = (patch: Partial<RackItem>) =>
    onChange((f) =>
      withRack(f, rack.id, (r) => ({
        ...r,
        items: r.items.map((i) => {
          if (i.id !== item.id) return i;
          const next: RackItem = { ...i, ...patch };
          if (!next.label) delete next.label;
          if (!next.note) delete next.note;
          return next;
        }),
      })),
    );
  const moveBy = (delta: number) =>
    onChange((f) => moveItem(f, rack.id, item.id, item.unit + delta));
  return (
    <Stack gap="sm" data-testid="rack-item-panel" data-id={item.id}>
      <Box>
        <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
          {rack.name} · {siteLabel}
        </Text>
        <Title order={4} data-testid="rack-item-name">
          {name}
        </Title>
        {detail && (
          <Text size="sm" c="dimmed">
            {detail}
          </Text>
        )}
      </Box>
      <Stack gap={4}>
        <Row label={t('rack.field.kind')} value={t(`rack.kind.${item.kind}`)} />
        <Row
          label={t('rack.field.position')}
          value={position(t, item)}
          testId="rack-item-position"
        />
        {device?.model && <Row label={t('rack.field.model')} value={device.model} />}
        {item.kind === 'device' && device && (
          <Row
            label={t('rack.field.deviceType')}
            value={
              type
                ? [type.name, type.fullDepth ? t('rack.fullDepth') : ''].filter(Boolean).join(' · ')
                : t('rack.typeMissing')
            }
            testId="rack-item-type"
          />
        )}
        {item.kind === 'device' && members > 1 && (
          <Row
            label={t('rack.field.member')}
            value={t('rack.memberOf', { member: item.member ?? 1, total: members })}
          />
        )}
        {item.kind === 'patch-panel' && (
          <Row label={t('rack.field.ports')} value={String(item.ports ?? 24)} />
        )}
      </Stack>
      {item.kind === 'device' && !device && (
        <Alert
          color="orange"
          variant="light"
          icon={<IconAlertTriangle size={16} />}
          data-testid="rack-item-missing"
        >
          {t('rack.missingText', { name: item.device ?? '' })}
        </Alert>
      )}
      {device && (
        <Button
          variant="light"
          leftSection={<IconExternalLink size={16} />}
          onClick={() => onOpenDevice(device.key)}
          data-testid="btn-rack-open-device"
        >
          {t('rack.open', { name: device.hostname })}
        </Button>
      )}
      {device && model && isSwitchConvertible(model) && (
        <Button
          variant="default"
          leftSection={<IconArrowsExchange size={16} />}
          onClick={() => onPlanSwitch(device.key)}
          data-testid="btn-rack-plan"
        >
          {t('switchMigration.cabling.plan')}
        </Button>
      )}
      <Group gap={6}>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconArrowUp size={14} />}
          disabled={!fits(rack, item.unit + 1, item.height, item.id)}
          onClick={() => moveBy(1)}
          data-testid="btn-rack-item-up"
        >
          {t('rack.up')}
        </Button>
        <Button
          size="xs"
          variant="default"
          leftSection={<IconArrowDown size={14} />}
          disabled={!fits(rack, item.unit - 1, item.height, item.id)}
          onClick={() => moveBy(-1)}
          data-testid="btn-rack-item-down"
        >
          {t('rack.down')}
        </Button>
      </Group>
      <TextInput
        size="xs"
        label={t('rack.field.label')}
        defaultValue={item.label ?? ''}
        maxLength={100}
        onChange={(e) => change({ label: e.currentTarget.value.trim() })}
        data-testid="rack-item-label"
      />
      <TextInput
        size="xs"
        label={t('rack.field.note')}
        defaultValue={item.note ?? ''}
        maxLength={500}
        onChange={(e) => change({ note: e.currentTarget.value.trim() })}
        data-testid="rack-item-note"
      />
      <Group gap="xs" align="flex-end" wrap="nowrap">
        <NumberInput
          size="xs"
          label={t('rack.field.height')}
          value={height}
          min={ITEM_UNITS.min}
          max={ITEM_UNITS.max}
          allowDecimal={false}
          onChange={setHeight}
          error={height !== item.height && !heightFits ? t('rack.noRoomHeight') : undefined}
          data-testid="rack-item-height"
          style={{ flex: 1 }}
        />
        <Button
          size="xs"
          variant="default"
          disabled={!heightFits || height === item.height}
          onClick={() => typeof height === 'number' && change({ height })}
          data-testid="btn-rack-item-height"
        >
          {t('rack.apply')}
        </Button>
      </Group>
      {item.kind === 'device' && members > 1 && (
        <Select
          size="xs"
          label={t('rack.field.member')}
          data={range(1, members).map(String)}
          value={String(item.member ?? 1)}
          allowDeselect={false}
          onChange={(v) => v && change({ member: Number(v) })}
          data-testid="rack-item-member"
        />
      )}
      {item.kind === 'patch-panel' && (
        <Select
          size="xs"
          label={t('rack.field.ports')}
          data={PATCH_PANEL_PORTS.map(String)}
          value={String(item.ports ?? 24)}
          allowDeselect={false}
          onChange={(v) => v && change({ ports: Number(v) as RackItem['ports'] })}
          data-testid="rack-item-ports"
        />
      )}
      {survey}
      <Group justify="space-between">
        <Button size="xs" variant="subtle" onClick={onClose} data-testid="btn-rack-item-close">
          {t('rack.back')}
        </Button>
        <Button
          size="xs"
          color="red"
          variant="light"
          leftSection={<IconTrash size={14} />}
          onClick={() => {
            onChange((f) =>
              withRack(f, rack.id, (r) => ({
                ...r,
                items: r.items.filter((i) => i.id !== item.id),
              })),
            );
            onClose();
          }}
          data-testid="btn-rack-item-remove"
        >
          {t('rack.removeItem')}
        </Button>
      </Group>
    </Stack>
  );
}

interface Draft {
  kind: RackItemKind;
  device: string | null;
  member: number;
  ports: (typeof PATCH_PANEL_PORTS)[number];
  label: string;
  height: number | string;
  unit: number | string;
}

/** The rack with nothing chosen: how to add items, the devices still to place, what is wrong. */
function RackPanel({
  rack,
  racks,
  sites,
  siteLabel,
  devices,
  problems,
  socketProblems: socketTroubles,
  onProblem,
  modelOf,
  slot,
  onChange,
  onAdded,
  onRemoved,
  onMovedSite,
  itemName: nameOf,
}: {
  rack: Rack;
  racks: RackFile;
  sites: string[];
  siteLabel(name: string): string;
  devices: InfraDevice[];
  problems: RackProblem[];
  socketProblems: { kind: string; text: string; item: string; n: number }[];
  onProblem(item: string, n: number): void;
  modelOf(key: string): DeviceModel | null;
  slot: number | null;
  onChange(change: Change): void;
  onAdded(id: string): void;
  onRemoved(): void;
  onMovedSite(site: string): void;
  itemName(item: RackItem): { name: string };
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Draft>(() => ({
    kind: 'patch-panel',
    device: null,
    member: 1,
    ports: 24,
    label: '',
    height: 1,
    unit: freeUnit(rack, 1) ?? '',
  }));
  const [confirm, setConfirm] = useState(false);
  // A unit chosen in the drawing goes into the form.
  const [seenSlot, setSeenSlot] = useState(slot);
  if (slot !== seenSlot) {
    setSeenSlot(slot);
    if (slot !== null) setDraft((d) => ({ ...d, unit: slot }));
  }
  const byKey = new Map(devices.map((d) => [d.key, d]));
  const device = draft.device ? byKey.get(draft.device) : undefined;
  const members = membersOf(device ? modelOf(device.key) : null);
  const knownHeight = device ? deviceHeight(device.model) : undefined;

  /** Devices of the site, member by member, not yet in a rack of the client. */
  const toPlace = devices.flatMap((d) => {
    const placed = new Set(placementsOf(racks, d.hostname).map((p) => p.item.member ?? 1));
    return range(1, membersOf(modelOf(d.key)))
      .filter((m) => !placed.has(m))
      .map((member) => ({ device: d, member, stacked: membersOf(modelOf(d.key)) > 1 }));
  });

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const chooseKind = (kind: RackItemKind) =>
    set({
      kind,
      height: kind === 'device' ? (knownHeight ?? '') : defaultItemHeight(kind, draft.ports),
    });
  const chooseDevice = (key: string | null, member = 1) => {
    const d = key ? byKey.get(key) : undefined;
    const height = d ? deviceHeight(d.model) : undefined;
    setDraft((old) => ({
      ...old,
      kind: 'device',
      device: key,
      member,
      height: height ?? '',
      unit: (height && freeUnit(rack, height)) ?? old.unit,
    }));
  };

  const height = typeof draft.height === 'number' ? draft.height : null;
  const unit = typeof draft.unit === 'number' ? draft.unit : null;
  const ready =
    height !== null && unit !== null && (draft.kind !== 'device' || draft.device !== null);
  const room = ready && fits(rack, unit, height);

  const add = () => {
    if (!ready || !room) return;
    const id = newRackId('i', allItemIds(racks));
    const label = draft.label.trim();
    const item: RackItem = {
      id,
      kind: draft.kind,
      unit,
      height,
      ...(draft.kind === 'device' && device
        ? { device: device.hostname, ...(members > 1 ? { member: draft.member } : {}) }
        : {}),
      ...(draft.kind === 'patch-panel' ? { ports: draft.ports } : {}),
      ...(label ? { label } : {}),
    };
    onChange((f) => withRack(f, rack.id, (r) => ({ ...r, items: [...r.items, item] })));
    setDraft((d) => ({ ...d, label: '', device: null, unit: '' }));
    onAdded(id);
  };

  const [units, setUnits] = useState<number | string>(rack.units);
  const highest = Math.max(0, ...rack.items.map(itemTop));
  const unitsOk = typeof units === 'number' && units >= Math.max(highest, RACK_UNITS.min);

  return (
    <Stack gap="md" data-testid="rack-rack-panel">
      <Box>
        <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
          {siteLabel(rack.site)}
        </Text>
        <Title order={4}>{rack.name}</Title>
        <Text size="sm" c="dimmed">
          {t('rack.rackDetail', {
            units: rack.units,
            free: rack.units - rack.items.reduce((n, i) => n + i.height, 0),
          })}
        </Text>
      </Box>

      {(problems.length > 0 || socketTroubles.length > 0) && (
        <Stack gap={4} data-testid="rack-problems">
          {socketTroubles.map((p) => (
            <Alert
              key={`${p.item}-${p.n}-${p.kind}`}
              color="red"
              variant="light"
              p="xs"
              icon={<IconAlertTriangle size={16} />}
              data-testid="rack-problem"
              data-kind={`socket-${p.kind}`}
              style={{ cursor: 'pointer' }}
              onClick={() => onProblem(p.item, p.n)}
            >
              <Text size="sm">{p.text}</Text>
            </Alert>
          ))}
          {problems.map((p, n) => (
            <Alert
              key={n}
              color="orange"
              variant="light"
              p="xs"
              icon={<IconAlertTriangle size={16} />}
              data-testid="rack-problem"
              data-kind={p.kind}
            >
              <Text size="sm">
                {t(`rack.problem.${p.kind}`, {
                  ports: (p.ports ?? []).join(', '),
                  site: p.site ? siteLabel(p.site) : '',
                  names: p.items
                    .map((id) => rack.items.find((i) => i.id === id))
                    .filter((i): i is RackItem => !!i)
                    .map((i) => nameOf(i).name)
                    .join(', '),
                })}
              </Text>
            </Alert>
          ))}
        </Stack>
      )}

      <Stack gap="xs" data-testid="rack-add">
        <Text fw={600} size="sm">
          {t('rack.add.title')}
        </Text>
        <Text size="xs" c="dimmed">
          {t('rack.add.help')}
        </Text>
        <Select
          size="xs"
          label={t('rack.field.kind')}
          data={RACK_ITEM_KINDS.map((k) => ({ value: k, label: t(`rack.kind.${k}`) }))}
          value={draft.kind}
          allowDeselect={false}
          onChange={(v) => v && chooseKind(v as RackItemKind)}
          data-testid="rack-add-kind"
          comboboxProps={{ withinPortal: true }}
        />
        {draft.kind === 'device' && (
          <>
            <Select
              size="xs"
              label={t('rack.field.device')}
              placeholder={t('rack.add.choose')}
              data={devices.map((d) => ({ value: d.key, label: d.hostname }))}
              value={draft.device}
              onChange={(v) => chooseDevice(v)}
              searchable
              data-testid="rack-add-device"
              comboboxProps={{ withinPortal: true }}
            />
            {members > 1 && (
              <Select
                size="xs"
                label={t('rack.field.member')}
                data={range(1, members).map(String)}
                value={String(draft.member)}
                allowDeselect={false}
                onChange={(v) => v && set({ member: Number(v) })}
                data-testid="rack-add-member"
                comboboxProps={{ withinPortal: true }}
              />
            )}
            {device && knownHeight === undefined && (
              <Text size="xs" c="orange" data-testid="rack-add-unknown-height">
                {t('rack.add.unknownHeight', { model: device.model ?? '—' })}
              </Text>
            )}
          </>
        )}
        {draft.kind === 'patch-panel' && (
          <Select
            size="xs"
            label={t('rack.field.ports')}
            data={PATCH_PANEL_PORTS.map(String)}
            value={String(draft.ports)}
            allowDeselect={false}
            onChange={(v) => {
              const ports = Number(v) as Draft['ports'];
              set({ ports, height: defaultItemHeight('patch-panel', ports) });
            }}
            data-testid="rack-add-ports"
            comboboxProps={{ withinPortal: true }}
          />
        )}
        <TextInput
          size="xs"
          label={t('rack.field.label')}
          placeholder={t(`rack.add.labelPlaceholder.${draft.kind}`)}
          value={draft.label}
          maxLength={100}
          onChange={(e) => set({ label: e.currentTarget.value })}
          data-testid="rack-add-label"
        />
        <Group gap="xs" grow>
          <NumberInput
            size="xs"
            label={t('rack.field.height')}
            value={draft.height}
            min={ITEM_UNITS.min}
            max={ITEM_UNITS.max}
            allowDecimal={false}
            onChange={(v) => set({ height: v })}
            data-testid="rack-add-height"
          />
          <NumberInput
            size="xs"
            label={t('rack.field.unit')}
            value={draft.unit}
            min={1}
            max={rack.units}
            allowDecimal={false}
            onChange={(v) => set({ unit: v })}
            data-testid="rack-add-unit"
          />
        </Group>
        {ready && !room && (
          <Text size="xs" c="red" data-testid="rack-add-no-room">
            {t('rack.add.noRoom')}
          </Text>
        )}
        <Button
          size="xs"
          leftSection={<IconPlus size={14} />}
          disabled={!ready || !room}
          onClick={add}
          data-testid="btn-rack-add"
        >
          {t('rack.add.button')}
        </Button>
      </Stack>

      <Stack gap={6} data-testid="rack-to-place">
        <Text fw={600} size="sm">
          {t('rack.toPlace.title')}
        </Text>
        {toPlace.length === 0 ? (
          <Text size="xs" c="dimmed">
            {t('rack.toPlace.none')}
          </Text>
        ) : (
          <Group gap={6}>
            {toPlace.map(({ device: d, member, stacked }) => (
              <Button
                key={`${d.key}-${member}`}
                size="compact-xs"
                variant="default"
                leftSection={<IconPlus size={12} />}
                onClick={() => chooseDevice(d.key, member)}
                data-testid="rack-to-place-device"
                data-name={d.hostname}
                data-member={member}
              >
                {stacked ? `${d.hostname} · ${member}` : d.hostname}
              </Button>
            ))}
          </Group>
        )}
      </Stack>

      <Stack gap="xs" data-testid="rack-settings">
        <Text fw={600} size="sm">
          {t('rack.settings.title')}
        </Text>
        <TextInput
          size="xs"
          label={t('rack.field.name')}
          defaultValue={rack.name}
          maxLength={100}
          onChange={(e) => {
            const name = e.currentTarget.value.trim();
            if (name) onChange((f) => withRack(f, rack.id, (r) => ({ ...r, name })));
          }}
          data-testid="rack-name"
        />
        <Select
          size="xs"
          label={t('rack.field.site')}
          data={sites.map((s) => ({ value: s, label: siteLabel(s) }))}
          value={rack.site}
          allowDeselect={false}
          onChange={(v) => {
            if (!v || v === rack.site) return;
            onChange((f) => withRack(f, rack.id, (r) => ({ ...r, site: v })));
            onMovedSite(v);
          }}
          data-testid="rack-site-select"
          comboboxProps={{ withinPortal: true }}
        />
        <Group gap="xs" align="flex-end" wrap="nowrap">
          <NumberInput
            size="xs"
            label={t('rack.field.units')}
            value={units}
            min={RACK_UNITS.min}
            max={RACK_UNITS.max}
            allowDecimal={false}
            onChange={setUnits}
            error={
              !unitsOk && units !== '' ? t('rack.settings.unitsTooFew', { highest }) : undefined
            }
            data-testid="rack-units"
            style={{ flex: 1 }}
          />
          <Button
            size="xs"
            variant="default"
            disabled={!unitsOk || units === rack.units}
            onClick={() =>
              typeof units === 'number' &&
              onChange((f) => withRack(f, rack.id, (r) => ({ ...r, units })))
            }
            data-testid="btn-rack-units"
          >
            {t('rack.apply')}
          </Button>
        </Group>
        <Button
          size="xs"
          color="red"
          variant="light"
          leftSection={<IconTrash size={14} />}
          onClick={() => setConfirm(true)}
          data-testid="btn-rack-remove"
        >
          {t('rack.settings.remove')}
        </Button>
      </Stack>

      <Modal
        opened={confirm}
        onClose={() => setConfirm(false)}
        title={t('rack.settings.removeTitle')}
      >
        <Stack>
          <Text size="sm">
            {t('rack.settings.removeText', { name: rack.name, count: rack.items.length })}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirm(false)}>
              {t('rack.cancel')}
            </Button>
            <Button
              color="red"
              data-testid="btn-rack-remove-confirm"
              onClick={() => {
                setConfirm(false);
                onChange((f) => withRack(f, rack.id, () => null));
                onRemoved();
              }}
            >
              {t('rack.settings.removeConfirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

/** A new rack: its name, its site and its units. */
function NewRackDialog({
  opened,
  sites,
  site,
  siteLabel,
  onClose,
  onCreate,
}: {
  opened: boolean;
  sites: string[];
  site: string | null;
  siteLabel(name: string): string;
  onClose(): void;
  onCreate(values: { name: string; site: string; units: number }): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [units, setUnits] = useState<number | string>(24);
  const target = chosen ?? site;
  const ok = name.trim() !== '' && target !== null && typeof units === 'number';
  const close = () => {
    setName('');
    setChosen(null);
    setUnits(24);
    onClose();
  };
  return (
    <Modal opened={opened} onClose={close} title={t('rack.new.title')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          onCreate({ name: name.trim(), site: target, units: units as number });
          setName('');
          setChosen(null);
          setUnits(24);
        }}
      >
        <Stack>
          <TextInput
            label={t('rack.field.name')}
            placeholder={t('rack.new.namePlaceholder')}
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.currentTarget.value)}
            data-autofocus
            data-testid="rack-new-name"
          />
          <Select
            label={t('rack.field.site')}
            data={sites.map((s) => ({ value: s, label: siteLabel(s) }))}
            value={target}
            allowDeselect={false}
            onChange={setChosen}
            data-testid="rack-new-site"
          />
          <NumberInput
            label={t('rack.field.units')}
            value={units}
            min={RACK_UNITS.min}
            max={RACK_UNITS.max}
            allowDecimal={false}
            onChange={setUnits}
            data-testid="rack-new-units"
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={close}>
              {t('rack.cancel')}
            </Button>
            <Button type="submit" disabled={!ok} data-testid="btn-rack-create">
              {t('rack.new.create')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
