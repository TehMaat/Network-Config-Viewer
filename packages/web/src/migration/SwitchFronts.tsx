// The fronts of the old switches and of the new one (#96), one above the other: a port is dragged
// onto the port that takes its place, or clicked before it. A port of the new switch has the
// colour of the VLAN it gets. With the keyboard, Enter on one and then on the other.

import { Box, Group, ScrollArea, Stack, Text } from '@mantine/core';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';

const W = 20;
const H = 17;
const GAP = 3;
const GROUP_GAP = 8;
const BLOCK_GAP = 18;
/** Pixels the pointer moves before a click becomes a drag. */
const DRAG_START = 4;

export interface FrontCell {
  /** A port across the switches (portId) in the old ones, its name in the new one. */
  id: string;
  name: string;
  label: string;
  title: string;
  uplink: boolean;
  medium: 'copper' | 'sfp' | 'qsfp';
  /** The colour of its VLAN; absent for a port that is free, or not carried. */
  fill?: string;
  /** In use, but without a place on the new switch. */
  missing?: boolean;
}

export interface FrontMember {
  key: string;
  name: string;
  cells: FrontCell[];
}

interface Placed {
  cell: FrontCell;
  x: number;
  y: number;
}

/** The number of a port in a colour that reads on the one of the port. */
function labelClass(fill: string | undefined): string {
  if (!fill || fill === 'var(--ncv-port-down)') return 'ncv-port-label ncv-port-label-down';
  return fill === 'var(--ncv-port-l3)' ? 'ncv-port-label ncv-port-label-l3' : 'ncv-port-label';
}

/** Two rows, odd on top and even below, in groups of six columns; the uplinks apart. */
function place(cells: FrontCell[]): { placed: Placed[]; width: number } {
  const placed: Placed[] = [];
  let x0 = 1;
  for (const block of [cells.filter((c) => !c.uplink), cells.filter((c) => c.uplink)]) {
    if (block.length === 0) continue;
    let end = x0;
    block.forEach((cell, n) => {
      const column = Math.floor(n / 2);
      const x = x0 + column * (W + GAP) + Math.floor(column / 6) * GROUP_GAP;
      placed.push({ cell, x, y: 1 + (n % 2) * (H + GAP) });
      end = Math.max(end, x + W);
    });
    x0 = end + BLOCK_GAP;
  }
  return { placed, width: Math.max(x0 - BLOCK_GAP, W) + 1 };
}

/** The port of the new switch under the pointer. */
const targetAt = (e: PointerEvent): string | null =>
  document
    .elementFromPoint(e.clientX, e.clientY)
    ?.closest('[data-front-target]')
    ?.getAttribute('data-front-target') ?? null;

export function SwitchFronts({
  sources,
  targets,
  choices,
  onAssign,
}: {
  sources: FrontMember[];
  targets: FrontMember[];
  /** Where every port of the old switches goes. */
  choices: Map<string, string>;
  onAssign(source: string, target: string): void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  const cells = new Map(sources.flatMap((m) => m.cells.map((c) => [c.id, c] as const)));
  const origin = new Map([...choices].map(([source, target]) => [target, source]));
  const active = drag?.id ?? hover ?? selected;
  const assign = (source: string, target: string) => {
    onAssign(source, target);
    setSelected(null);
  };
  const press = (e: KeyboardEvent, act: () => void) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    act();
  };
  const choose = (id: string) => setSelected((s) => (s === id ? null : id));

  const box = (cell: FrontCell, marked: boolean, chosen: boolean) => (
    <>
      <title>{cell.title}</title>
      <rect
        width={W}
        height={H}
        rx={cell.medium === 'copper' ? 3 : 0}
        fill={cell.fill ?? 'var(--ncv-port-stripe)'}
        className={`ncv-port-box${marked ? ' ncv-front-active' : ''}${chosen ? ' ncv-port-selected' : ''}${cell.missing ? ' ncv-front-missing' : ''}`}
      />
      {cell.medium !== 'copper' && (
        <line x1={4} y1={3} x2={W - 4} y2={3} className="ncv-port-cage" />
      )}
      <text x={W / 2} y={H / 2 + 4} textAnchor="middle" className={labelClass(cell.fill)}>
        {cell.label}
      </text>
    </>
  );

  const front = (member: FrontMember, isTarget: boolean) => {
    const { placed, width } = place(member.cells);
    const height = H * 2 + GAP + 2;
    return (
      <Group key={member.key} gap="sm" wrap="nowrap" align="center">
        <Text size="xs" w={170} truncate title={member.name} style={{ flexShrink: 0 }}>
          {member.name}
        </Text>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="ncv-rack-front"
          role="group"
          aria-label={member.name}
          style={{ flexShrink: 0 }}
        >
          {placed.map(({ cell, x, y }) => {
            const source = isTarget ? origin.get(cell.id) : cell.id;
            const marked =
              (active !== null && source === active) ||
              (isTarget && over !== null && cell.id === over);
            const common = {
              transform: `translate(${x} ${y})`,
              tabIndex: 0,
              'aria-label': cell.name,
              onPointerEnter: () => setHover(source ?? null),
              onPointerLeave: () => setHover(null),
            };
            if (isTarget) {
              const act = () => {
                if (selected) assign(selected, cell.id);
                else if (source) choose(source);
              };
              return (
                <g
                  key={cell.id}
                  {...common}
                  className="ncv-port"
                  role="button"
                  data-front-target={cell.id}
                  data-source={source ?? ''}
                  data-testid="switch-front-target"
                  onClick={act}
                  onKeyDown={(e) => press(e, act)}
                >
                  {box(cell, marked, false)}
                </g>
              );
            }
            return (
              <g
                key={cell.id}
                {...common}
                className="ncv-port"
                role="button"
                style={{ touchAction: 'none' }}
                aria-pressed={selected === cell.id}
                data-port={cell.id}
                data-target={choices.get(cell.id) ?? ''}
                data-testid="switch-front-source"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  start.current = { x: e.clientX, y: e.clientY, moved: false };
                }}
                onPointerMove={(e) => {
                  const from = start.current;
                  if (!from) return;
                  if (
                    !from.moved &&
                    Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG_START
                  )
                    return;
                  from.moved = true;
                  setDrag({ id: cell.id, x: e.clientX, y: e.clientY });
                  setOver(targetAt(e));
                }}
                onPointerUp={(e) => {
                  const target = start.current?.moved ? targetAt(e) : null;
                  setDrag(null);
                  setOver(null);
                  if (target) assign(cell.id, target);
                }}
                onPointerCancel={() => {
                  start.current = null;
                  setDrag(null);
                  setOver(null);
                }}
                onClick={() => {
                  // The end of a drag is a click too: it chooses nothing.
                  const moved = start.current?.moved;
                  start.current = null;
                  if (!moved) choose(cell.id);
                }}
                onKeyDown={(e) => press(e, () => choose(cell.id))}
              >
                {box(cell, marked, selected === cell.id)}
              </g>
            );
          })}
        </svg>
      </Group>
    );
  };

  const block = (label: string, members: FrontMember[], isTarget: boolean) => (
    <Stack gap={6}>
      <Text size="xs" fw={600} c="dimmed">
        {label}
      </Text>
      {members.map((m) => front(m, isTarget))}
    </Stack>
  );

  return (
    <Box className="ncv-switch-fronts" data-testid="switch-fronts">
      <Text size="xs" c="dimmed" mb="xs" data-testid="switch-fronts-help">
        {selected
          ? t('switchMigration.fronts.selected', { port: cells.get(selected)?.name ?? '' })
          : t('switchMigration.fronts.help')}
      </Text>
      <ScrollArea type="auto" offsetScrollbars="x">
        <Stack gap="sm" pb={4}>
          {block(t('switchMigration.fronts.from'), sources, false)}
          {block(t('switchMigration.fronts.to'), targets, true)}
        </Stack>
      </ScrollArea>
      {drag && (
        <div className="ncv-front-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>
          {cells.get(drag.id)?.name}
          {over && ` → ${over}`}
        </div>
      )}
    </Box>
  );
}
