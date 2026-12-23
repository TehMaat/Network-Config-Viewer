// A rack with the cables from its sockets to the ports of the switches being replaced, or of the
// new one (#98). The places on the fronts are those the core counts the crossings and the lengths
// with.

import {
  hostKey,
  itemTop,
  portId,
  portSpots,
  socketSpot,
  type FrontSpot,
  type PlannedCable,
  type Rack,
  type RackItem,
  type SourcePort,
  type SwitchConversion,
  type SwitchSource,
} from '@ncv/core';
import { Text } from '@mantine/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DragGhost, press, useFrontDrag } from './frontDrag';
import { socketName } from './cabling';

/** Height of a unit. */
const UH = 40;
const RAIL = 28;
const NAME = 140;
/** From a column to the next one, and the size of a port. */
const COL = 18;
const W = 16;
const H = 13;
/** From the middle of the unit to the middle of each row. */
const ROW = 8;
const X0 = RAIL + NAME + 14;
const PAD = 12;

export interface PortLook {
  port: SourcePort;
  fill: string;
  vlans: string;
}

interface Cell {
  key: string;
  x: number;
  y: number;
  label: string;
  title: string;
  fill?: string;
  uplink?: boolean;
  /** The old port of a socket or of a port. */
  source?: string;
  /** A port of the new switch, to drop on. */
  target?: string;
  socket?: PlannedCable;
}

const short = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

export function CabledRack({
  rack,
  when,
  result,
  sources,
  looks,
  selected,
  onSelect,
  onAssign,
}: {
  rack: Rack;
  when: 'before' | 'after';
  result: SwitchConversion;
  sources: SwitchSource[];
  looks: ReadonlyMap<string, PortLook>;
  selected: string | null;
  onSelect(id: string | null): void;
  onAssign(source: string, target: string): void;
}) {
  const { t } = useTranslation();
  const [hover, setHover] = useState<string | null>(null);
  const choose = (id: string) => onSelect(selected === id ? null : id);
  const { drag, over, handlers } = useFrontDrag(onAssign, choose);
  const cabling = result.cabling!;
  const cables = cabling.cables.filter((c) => c.rack === rack.id);
  const active = drag?.id ?? hover ?? selected;

  const top = (item: Pick<RackItem, 'unit' | 'height'>) => (rack.units - itemTop(item)) * UH;
  /** The middle of a unit counted from the bottom: 1.5 between the first and the second. */
  const middle = (unit: number) => (rack.units - unit + 0.5) * UH;
  const at = (y: number, spot: FrontSpot) => ({
    x: X0 + spot.x * COL,
    y: middle(y) + (spot.rows === 1 ? 0 : spot.row ? ROW : -ROW),
  });

  /** Old port → the one of the new switch, and back. */
  const origin = new Map(
    Object.entries(result.choices).flatMap(([id, c]) =>
      c.port && !c.skip ? [[c.port, id] as const] : [],
    ),
  );
  const several = sources.length > 1;
  const hostOf = new Map(result.sources.map((s) => [s.key, s.hostname]));
  const portName = (id: string) => {
    const p = looks.get(id)?.port;
    return p ? [several && hostOf.get(p.device), p.port].filter(Boolean).join(' ') : '';
  };

  const cellsOf = (item: RackItem): Cell[] => {
    const y = item.unit + (item.height - 1) / 2;
    if (item.kind === 'patch-panel') {
      const ports = item.ports ?? 24;
      return Array.from({ length: ports }, (_, i): Cell => {
        const n = i + 1;
        const c = cables.find((x) => x.item === item.id && x.n === n);
        const label = item.sockets?.find((s) => s.n === n)?.label;
        return {
          key: `s${n}`,
          ...at(y, socketSpot(ports, n)),
          label: String(n),
          title: [
            socketName({ n, ...(item.label ? { panel: item.label } : {}) }, t),
            label,
            c && portName(c.id),
            c && looks.get(c.id)?.port.description,
            c && when === 'after' && `→ ${c.target ?? '—'}`,
          ]
            .filter(Boolean)
            .join(' · '),
          ...(c ? { fill: looks.get(c.id)?.fill, source: c.id, socket: c } : {}),
        } as Cell;
      });
    }
    if (item.kind !== 'device') return [];
    if (when === 'after') {
      const place = cabling.places.find((p) => p.rack === rack.id && p.unit === item.unit);
      if (!place || item.device !== result.target.hostname) return [];
      const ports = result.target.ports.filter((p) => p.member === place.member && !p.mgmt);
      const spots = portSpots(ports);
      return ports.map((p): Cell => {
        const source = origin.get(p.name);
        const look = source ? looks.get(source) : undefined;
        return {
          key: p.name,
          ...at(y, spots.get(p.name)!),
          label: String(p.index),
          title: [
            p.name,
            source ? `← ${portName(source)}` : t('switchMigration.fronts.free'),
            look?.port.description,
          ]
            .filter(Boolean)
            .join(' · '),
          uplink: p.uplink,
          target: p.name,
          ...(source && look ? { source, fill: look.fill } : {}),
        };
      });
    }
    const source = sources.find(
      (s) => hostKey(hostOf.get(s.key) ?? s.key) === hostKey(item.device ?? ''),
    );
    if (!source) return [];
    const ports = result.ports.filter(
      (p) => p.device === source.key && p.member === (item.member ?? 1),
    );
    const spots = portSpots(ports.map((p) => ({ name: p.port, index: p.index, uplink: p.uplink })));
    return ports.map((p): Cell => {
      const id = portId(p.device, p.port);
      const look = looks.get(id);
      return {
        key: p.port,
        ...at(y, spots.get(p.port)!),
        label: String(p.index),
        title: [p.port, p.description, look?.vlans].filter(Boolean).join(' · '),
        uplink: p.uplink,
        source: id,
        ...(look && p.use !== 'unused' ? { fill: look.fill } : {}),
      };
    });
  };

  const items = rack.items.map((item) => {
    const isNew =
      when === 'after' &&
      item.kind === 'device' &&
      cabling.places.some((p) => p.rack === rack.id && p.unit === item.unit) &&
      item.device === result.target.hostname;
    const kind = t(`rack.kind.${item.kind}`);
    const place = cabling.places.find((p) => p.unit === item.unit && p.rack === rack.id);
    const name =
      item.kind === 'device'
        ? [item.device, item.member].filter(Boolean).join(' · ')
        : (item.label ?? kind);
    const detail = isNew
      ? place?.model
      : item.kind === 'device'
        ? undefined
        : item.label && item.label !== kind
          ? kind
          : undefined;
    return { item, isNew, name, detail, cells: cellsOf(item) };
  });
  const right = Math.max(X0 + 26 * COL, ...items.flatMap((i) => i.cells.map((c) => c.x + W)));
  const width = right + PAD;
  const height = rack.units * UH;

  const lines = cables.flatMap((c) => {
    const end = c[when];
    if (!end || end.rack !== rack.id) return [];
    const from = at(c.y, c.spot);
    const to = at(end.y, end.spot);
    const down = to.y > from.y ? 1 : -1;
    const y1 = from.y + (down * H) / 2;
    const y2 = to.y - (down * H) / 2;
    const [x1, x2, mid] = [from.x + W / 2, to.x + W / 2, (y1 + y2) / 2];
    return [
      {
        c,
        path: `M ${x1} ${y1} C ${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`,
        fill: looks.get(c.id)?.fill,
      },
    ];
  });

  const draw = (cell: Cell) => {
    const free = !cell.fill || cell.fill === 'var(--ncv-port-stripe)';
    const down = cell.fill === 'var(--ncv-port-down)';
    const marked =
      (active !== null && cell.source === active) || (over !== null && cell.target === over);
    const movable = cell.socket && when === 'after';
    const act = () => {
      if (cell.target && selected && selected !== cell.source) onAssign(selected, cell.target);
      else if (cell.source && cables.some((c) => c.id === cell.source)) choose(cell.source);
    };
    const events = movable
      ? handlers(cell.source!)
      : { onClick: act, onKeyDown: (e: React.KeyboardEvent) => press(e, act) };
    return (
      <g
        key={cell.key}
        transform={`translate(${cell.x} ${cell.y - H / 2})`}
        className={`ncv-port${movable ? ' ncv-cabling-movable' : ''}`}
        role="button"
        tabIndex={cell.source || cell.target ? 0 : -1}
        aria-label={cell.title}
        {...(cell.target ? { 'data-front-target': cell.target } : {})}
        data-source={cell.source ?? ''}
        data-testid={cell.socket ? 'cabling-socket' : cell.target ? 'cabling-port' : 'cabling-cell'}
        onPointerEnter={() => setHover(cell.source ?? null)}
        onPointerLeave={() => setHover(null)}
        {...events}
      >
        <title>{cell.title}</title>
        <rect
          width={W}
          height={H}
          rx={cell.uplink ? 0 : 2}
          fill={cell.fill ?? 'var(--ncv-port-stripe)'}
          className={`ncv-port-box${marked ? ' ncv-front-active' : ''}`}
        />
        <text
          x={W / 2}
          y={H / 2 + 3}
          textAnchor="middle"
          className={`ncv-cabling-number${free || down ? ' ncv-port-label-down' : ''}`}
        >
          {cell.label}
        </text>
      </g>
    );
  };

  return (
    <div data-testid="cabling-rack-drawing" data-rack={rack.name}>
      <Text size="sm" fw={700} mb={4}>
        {`${rack.site} · ${rack.name}`}
      </Text>
      <svg
        width={width}
        height={height + 2}
        viewBox={`0 -1 ${width} ${height + 2}`}
        className="ncv-cabling-rack"
        role="group"
        aria-label={rack.name}
      >
        <rect width={width} height={height} rx={4} className="ncv-cabling-back" />
        <rect width={RAIL} height={height} rx={4} className="ncv-cabling-rail" />
        {Array.from({ length: rack.units }, (_, i) => (
          <text
            key={i}
            x={RAIL / 2}
            y={(i + 0.5) * UH + 4}
            textAnchor="middle"
            className="ncv-cabling-unit"
          >
            {rack.units - i}
          </text>
        ))}
        {items.map(({ item, isNew, name, detail }) => (
          <g key={item.id} transform={`translate(${RAIL + 3} ${top(item)})`}>
            <rect
              y={2}
              width={width - RAIL - 6}
              height={item.height * UH - 4}
              rx={4}
              className={`ncv-cabling-item ncv-cabling-${item.kind}${isNew ? ' ncv-cabling-new' : ''}`}
            />
            <text x={8} y={detail ? UH / 2 - 2 : UH / 2 + 4} className="ncv-cabling-name">
              <title>{name}</title>
              {short(name, 20)}
            </text>
            {detail && (
              <text x={8} y={UH / 2 + 11} className="ncv-cabling-detail-text">
                {short(detail, 24)}
              </text>
            )}
          </g>
        ))}
        {lines.map(({ c, path, fill }) => (
          <path
            key={c.id}
            d={path}
            style={{ stroke: fill }}
            className={`ncv-cable${active === c.id ? ' ncv-cable-active' : active && cables.some((x) => x.id === active) ? ' ncv-cable-dim' : ''}`}
            data-testid="cabling-cable"
            data-source={c.id}
          />
        ))}
        {items.map(({ item, cells }) => (
          <g key={item.id}>{cells.map(draw)}</g>
        ))}
      </svg>
      <DragGhost
        drag={drag}
        over={over}
        name={
          drag ? cables.filter((c) => c.id === drag.id).map((c) => socketName(c, t))[0] : undefined
        }
      />
    </div>
  );
}
