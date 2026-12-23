// A port or a socket dragged onto a port of the new switch (#96, #98): with the pointer, or
// clicked before the port that takes its place. The ports of the new switch carry
// data-front-target with their name.

import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/** Pixels the pointer moves before a click becomes a drag. */
const DRAG_START = 4;

/** The port of the new switch under the pointer. */
const targetAt = (e: PointerEvent): string | null =>
  document
    .elementFromPoint(e.clientX, e.clientY)
    ?.closest('[data-front-target]')
    ?.getAttribute('data-front-target') ?? null;

/** Enter and the space bar, as a click. */
export const press = (e: KeyboardEvent, act: () => void) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  act();
};

export interface FrontDrag {
  id: string;
  x: number;
  y: number;
}

export function useFrontDrag(
  onAssign: (source: string, target: string) => void,
  onChoose: (source: string) => void,
) {
  const [drag, setDrag] = useState<FrontDrag | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const handlers = (id: string) => ({
    onPointerDown: (e: PointerEvent<Element>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current = { x: e.clientX, y: e.clientY, moved: false };
    },
    onPointerMove: (e: PointerEvent<Element>) => {
      const from = start.current;
      if (!from) return;
      if (!from.moved && Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG_START) return;
      from.moved = true;
      setDrag({ id, x: e.clientX, y: e.clientY });
      setOver(targetAt(e));
    },
    onPointerUp: (e: PointerEvent<Element>) => {
      const target = start.current?.moved ? targetAt(e) : null;
      setDrag(null);
      setOver(null);
      if (target) onAssign(id, target);
    },
    onPointerCancel: () => {
      start.current = null;
      setDrag(null);
      setOver(null);
    },
    onClick: () => {
      // The end of a drag is a click too: it chooses nothing.
      const moved = start.current?.moved;
      start.current = null;
      if (!moved) onChoose(id);
    },
    onKeyDown: (e: KeyboardEvent) => press(e, () => onChoose(id)),
  });
  return { drag, over, handlers };
}

/** What is being dragged, next to the pointer. */
export function DragGhost({
  drag,
  over,
  name,
}: {
  drag: FrontDrag | null;
  over: string | null;
  name: string | undefined;
}) {
  if (!drag) return null;
  return (
    <div className="ncv-front-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }}>
      {name}
      {over && ` → ${over}`}
    </div>
  );
}
