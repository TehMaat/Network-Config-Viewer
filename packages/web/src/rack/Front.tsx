// The front of an item of a rack (#31), drawn from the ports the app knows: the ports of a
// switch, or of a member of its stack, with the colour of their VLAN as on the port panel; the
// physical ports of a FortiGate, coloured by the VLANs and addresses on them; the sockets of a
// patch panel. A click on a port opens the device on that port. When the model is in the NetBox
// devicetype-library (#43) the front has every port of the model, with its medium (copper,
// SFP, QSFP), management and console apart; a port the configuration does not have is empty.

import {
  deviceFront,
  fortigatePortUse,
  portVlanRole,
  type DeviceModel,
  type FrontPort,
  type Interface,
} from '@ncv/core';
import { useMemo, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { NEUTRAL, vlanColors } from '../views/colors';

const W = 14;
const H = 12;
const GAP = 2;
const GROUP_GAP = 6;
const BLOCK_GAP = 14;
const PAD = 3;
/** Height of the drawing of the ports: two rows. */
export const FRONT_HEIGHT = PAD * 2 + H * 2 + GAP;

interface Placed<T> {
  item: T;
  x: number;
  y: number;
}

/** Two rows, odd on top and even below, in groups of six columns, as on most switches. */
function rows<T>(items: T[], x0: number, oneRow = false): { placed: Placed<T>[]; width: number } {
  const placed: Placed<T>[] = [];
  let maxX = x0;
  items.forEach((item, index) => {
    const column = oneRow ? index : Math.floor(index / 2);
    const x = x0 + column * (W + GAP) + Math.floor(column / 6) * GROUP_GAP;
    const y = oneRow ? PAD + (H + GAP) / 2 : PAD + (index % 2) * (H + GAP);
    placed.push({ item, x, y });
    maxX = Math.max(maxX, x + W);
  });
  return { placed, width: maxX - x0 };
}

/** The VLAN colours of a device: those of its VLANs, or of the VLAN interfaces of a FortiGate. */
export function deviceColors(model: DeviceModel): Map<number, string> {
  const ids =
    model.vlans.length > 0
      ? model.vlans.map((v) => v.id)
      : model.interfaces.filter((i) => i.vlanId !== undefined).map((i) => i.vlanId!);
  return vlanColors([...new Set(ids)]);
}

interface Look {
  fill: string;
  stripes?: string[];
  down: boolean;
  l3: boolean;
  text: string;
}

function switchLook(port: Interface, colors: Map<number, string>): Look {
  const sp = port.switchport;
  const base = { down: port.shutdown, l3: sp?.mode === 'routed', text: port.name };
  if (port.shutdown) return { ...base, fill: 'var(--ncv-port-down)' };
  if (!sp) return { ...base, fill: NEUTRAL };
  if (sp.mode === 'routed') return { ...base, fill: 'var(--ncv-port-l3)' };
  if (sp.mode === 'trunk' || sp.mode === 'general') {
    const stripes: string[] = [];
    if (sp.nativeVlan !== undefined && colors.has(sp.nativeVlan)) {
      stripes.push(colors.get(sp.nativeVlan)!);
    }
    for (const [id, color] of colors) {
      if (stripes.length >= 4) break;
      if (id !== sp.nativeVlan && portVlanRole(port, id) === 'tagged') stripes.push(color);
    }
    if (stripes.length < 2) stripes.push('var(--ncv-port-stripe)');
    return { ...base, fill: '', stripes };
  }
  return { ...base, fill: colors.get(sp.accessVlan ?? 1) ?? NEUTRAL };
}

/** A port of the model that the configuration does not have. */
const EMPTY: Look = { fill: 'var(--ncv-port-stripe)', down: false, l3: false, text: '' };

function fortigateLook(model: DeviceModel, port: FrontPort, colors: Map<number, string>): Look {
  const use = fortigatePortUse(model, port.name);
  const base = { down: use.shutdown, l3: false, text: port.name };
  if (use.shutdown) return { ...base, fill: 'var(--ncv-port-down)' };
  if (use.vlans.length > 1) {
    return { ...base, fill: '', stripes: use.vlans.slice(0, 4).map((v) => colors.get(v)!) };
  }
  if (use.vlans.length === 1) return { ...base, fill: colors.get(use.vlans[0]!)! };
  if (use.l3) return { ...base, l3: true, fill: 'var(--ncv-port-l3)' };
  return { ...base, fill: 'var(--ncv-port-stripe)' };
}

/** The ports of a device of the client, or of a member of its stack. */
export function DeviceFront({
  model,
  member,
  itemId,
  onPort,
  portNote,
}: {
  model: DeviceModel;
  member: number;
  /** The item in the rack: the patterns of its trunks are its own. */
  itemId: string;
  onPort(port: string): void;
  /** The socket of a patch panel cabled to the port (#32), added to its title. */
  portNote?(port: string): string | undefined;
}) {
  const { t } = useTranslation();
  const colors = useMemo(() => deviceColors(model), [model]);
  const { ports, consoles } = useMemo(() => deviceFront(model, member), [model, member]);
  /** The names the configuration knows: its ports and the members of its aggregates. */
  const named = useMemo(
    () => new Set(model.interfaces.flatMap((i) => [i.name, ...(i.members ?? [])])),
    [model],
  );
  const switchLike = ports.some((p) => p.interface?.position);
  const lookOf = (port: FrontPort): Look =>
    switchLike
      ? port.interface
        ? switchLook(port.interface, colors)
        : EMPTY
      : named.has(port.name)
        ? fortigateLook(model, port, colors)
        : EMPTY;
  const front = ports.filter((p) => !p.uplink);
  const apart: Cell[] = [
    ...ports.filter((p) => p.uplink).map((port): Cell => ({ port })),
    ...Array.from({ length: Math.min(consoles, 2) }, (_, n): Cell => ({ console: n + 1 })),
  ];
  const a = rows(
    front.map((port): Cell => ({ port })),
    PAD,
  );
  const b = rows(apart, PAD + a.width + (front.length > 0 && apart.length > 0 ? BLOCK_GAP : 0));
  const width = Math.max(PAD * 2 + a.width + (apart.length > 0 ? BLOCK_GAP + b.width : 0), 40);
  const placed = [...a.placed, ...b.placed];
  if (ports.length === 0) {
    return (
      <span className="ncv-rack-noports" data-testid="rack-front-empty">
        {t('rack.noPorts')}
      </span>
    );
  }
  const prefix = `rk-${itemId}-`;
  return (
    <svg
      width={width}
      height={FRONT_HEIGHT}
      viewBox={`0 0 ${width} ${FRONT_HEIGHT}`}
      className="ncv-rack-front"
      data-testid="rack-front"
      role="group"
      aria-label={t('rack.front')}
    >
      <defs>
        {placed.map(({ item }) => {
          if (!('port' in item)) return null;
          const look = lookOf(item.port);
          if (!look.stripes) return null;
          const size = 3 * look.stripes.length;
          return (
            <pattern
              key={item.port.name}
              id={`${prefix}${idOf(item.port.name)}`}
              patternUnits="userSpaceOnUse"
              width={size}
              height={size}
              patternTransform="rotate(45)"
            >
              {look.stripes.map((color, i) => (
                <rect key={i} x={i * 3} y={0} width={3} height={size} fill={color} />
              ))}
            </pattern>
          );
        })}
      </defs>
      {placed.map(({ item, x, y }) => {
        if (!('port' in item)) {
          return (
            <g
              key={`console-${item.console}`}
              transform={`translate(${x} ${y})`}
              data-testid="rack-console"
            >
              <title>{t('rack.console')}</title>
              <rect width={W} height={H} rx={2} className="ncv-rack-console" />
              <text x={W / 2} y={H / 2 + 3} textAnchor="middle" className="ncv-rack-socket-label">
                C
              </text>
            </g>
          );
        }
        const port = item.port;
        const look = lookOf(port);
        const known = switchLike ? !!port.interface : named.has(port.name);
        const fill = look.stripes ? `url(#${prefix}${idOf(port.name)})` : look.fill;
        const poe = port.interface?.poe && port.interface.poe.mode !== 'never' && !look.down;
        const medium = port.medium && port.medium !== 'copper' ? ` ncv-port-${port.medium}` : '';
        return (
          <g
            key={port.name}
            transform={`translate(${x} ${y})`}
            className={known ? 'ncv-port' : 'ncv-port ncv-port-absent'}
            role={known ? 'button' : undefined}
            tabIndex={known ? 0 : undefined}
            aria-label={port.name}
            data-testid="rack-port"
            data-name={port.name}
            data-medium={port.medium ?? ''}
            data-known={known ? 'yes' : 'no'}
            // A port the configuration does not have opens nothing: the click and the drag
            // go to the item, as on the rest of its front.
            {...(known
              ? {
                  onPointerDown: (e: PointerEvent) => e.stopPropagation(),
                  onClick: (e: MouseEvent) => {
                    e.stopPropagation();
                    onPort(port.name);
                  },
                  onKeyDown: (e: KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      onPort(port.name);
                    }
                  },
                }
              : {})}
          >
            <title>
              {[
                port.name,
                port.mgmt ? t('rack.mgmtPort') : undefined,
                port.medium && port.medium !== 'copper'
                  ? t(`rack.medium.${port.medium}`)
                  : undefined,
                known ? port.interface?.description : t('rack.notConfigured'),
                portNote?.(port.name),
              ]
                .filter(Boolean)
                .join(' · ')}
            </title>
            <rect
              width={W}
              height={H}
              rx={port.medium && port.medium !== 'copper' ? 0 : 2}
              fill={fill}
              className={`ncv-port-box${medium}`}
            />
            {port.medium && port.medium !== 'copper' && (
              <line x1={3} y1={2.5} x2={W - 3} y2={2.5} className="ncv-port-cage" />
            )}
            {look.down && <line x1={2} y1={H - 2} x2={W - 2} y2={2} className="ncv-port-cross" />}
            <text
              x={W / 2}
              y={H / 2 + 3}
              textAnchor="middle"
              className={
                look.down
                  ? 'ncv-rack-port-label ncv-port-label-down'
                  : look.l3
                    ? 'ncv-rack-port-label ncv-port-label-l3'
                    : look.fill === 'var(--ncv-port-stripe)'
                      ? 'ncv-rack-port-label ncv-rack-port-label-empty'
                      : 'ncv-rack-port-label'
              }
            >
              {port.label}
            </text>
            {poe && <circle cx={3} cy={3} r={1.8} className="ncv-mark-poe" />}
          </g>
        );
      })}
    </svg>
  );
}

/** A cell of the front: a port, or a console port (not clickable). */
type Cell = { port: FrontPort } | { console: number };

/** A socket nobody has looked at yet. */
const NOT_SURVEYED: SocketLook['state'] = 'unknown';

/** How a socket of a patch panel is drawn (#32). */
export interface SocketLook {
  n: number;
  /** Cabled to a port: the colour of its VLAN; free; not surveyed, with proposals or not. */
  state: 'linked' | 'free' | 'unknown' | 'proposed';
  fill?: string;
  /** Something does not add up: two sockets on a port, a port that is not there. */
  problem?: boolean;
  title: string;
}

/** The colour of a port as on the port panel: its VLAN, a trunk, an address, shut down. */
export function portFill(
  model: DeviceModel,
  port: string,
  colors: Map<number, string> = deviceColors(model),
): string {
  const iface = model.interfaces.find((i) => i.name === port);
  if (!iface) return NEUTRAL;
  if (iface.position || iface.switchport) {
    const look = switchLook(iface, colors);
    return look.stripes ? look.stripes[0]! : look.fill;
  }
  const look = fortigateLook(
    model,
    { name: port, interface: iface, uplink: false, label: '' },
    colors,
  );
  return look.stripes ? look.stripes[0]! : look.fill;
}

/** The sockets of a patch panel: one row for 24, two for 48; a click on one opens it. */
export function PatchPanelFront({
  ports,
  sockets,
  selected = null,
  onSocket,
}: {
  ports: number;
  sockets?: SocketLook[];
  selected?: number | null;
  onSocket?(n: number): void;
}) {
  const { t } = useTranslation();
  const numbers = Array.from({ length: ports }, (_, i) => i + 1);
  const { placed, width } = rows(numbers, PAD, ports <= 24);
  const lookOf = new Map((sockets ?? []).map((s) => [s.n, s]));
  return (
    <svg
      width={width + PAD * 2}
      height={FRONT_HEIGHT}
      viewBox={`0 0 ${width + PAD * 2} ${FRONT_HEIGHT}`}
      className="ncv-rack-front"
      data-testid="rack-front"
      role="group"
      aria-label={t('rack.sockets', { count: ports })}
    >
      {placed.map(({ item: n, x, y }) => {
        const look = lookOf.get(n);
        const state = look?.state ?? NOT_SURVEYED;
        return (
          <g
            key={n}
            transform={`translate(${x} ${y})`}
            className={`ncv-port ncv-rack-socket-${state}${look?.problem ? ' ncv-rack-socket-problem' : ''}${
              selected === n ? ' ncv-rack-socket-selected' : ''
            }`}
            role="button"
            tabIndex={onSocket ? 0 : -1}
            aria-label={look?.title ?? String(n)}
            data-testid="rack-socket"
            data-n={n}
            data-state={state}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onSocket?.(n);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                onSocket?.(n);
              }
            }}
          >
            {look?.title && <title>{look.title}</title>}
            <rect
              width={W}
              height={H}
              rx={2}
              className="ncv-rack-socket"
              {...(state === 'linked' && look?.fill ? { style: { fill: look.fill } } : {})}
            />
            {state === 'free' && (
              <line x1={2} y1={H - 2} x2={W - 2} y2={2} className="ncv-port-cross" />
            )}
            <text
              x={W / 2}
              y={H / 2 + 3}
              textAnchor="middle"
              className={
                state === 'linked' && look?.fill ? 'ncv-rack-port-label' : 'ncv-rack-socket-label'
              }
            >
              {n}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

const idOf = (name: string) => name.replace(/[^A-Za-z0-9]/g, '_');
