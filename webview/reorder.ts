import { useEffect, useRef, useState } from 'preact/hooks';

/** How far the pointer goes before a press is no longer a click. */
const SLACK = 4;
/** How near the edge of the view it has to be for the list to scroll. */
const EDGE = 24;

export interface Drag {
  ids: string[];
  /** The row to put them in front of. Without one they go to the end. */
  before?: string;
}

/** Dragging rows to another place among those in `ids`, which are in the order of the page. */
export function useReorder(ids: string[], elementOf: (id: string) => HTMLElement | null, onDrop: (drag: Drag) => void) {
  const [drag, setDrag] = useState<Drag>();
  const latest = useRef({ ids, elementOf, onDrop });
  latest.current = { ids, elementOf, onDrop };
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => stop.current?.(), []);

  const start = (e: PointerEvent, moving: string[]) => {
    if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || ids.length < 2 || !moving.length) return;
    if ((e.target as Element).closest('button, input')) return;
    stop.current?.();
    let now: Drag | undefined;
    let y = e.clientY;
    const update = () => {
      const { ids, elementOf } = latest.current;
      const before = ids.find(id => {
        const box = elementOf(id)?.getBoundingClientRect();
        return box && y < box.top + box.height / 2;
      });
      if (now && now.before === before) return;
      now = { ids: moving, before };
      setDrag(now);
    };
    const scroll = window.setInterval(() => {
      const by = y < EDGE ? -8 : y > window.innerHeight - EDGE ? 8 : 0;
      if (!now || !by) return;
      window.scrollBy(0, by);
      update();
    }, 16);
    const onMove = (move: PointerEvent) => {
      // Let go outside of the window.
      if (!move.buttons) return finish(false);
      y = move.clientY;
      if (now || Math.abs(y - e.clientY) >= SLACK) update();
    };
    const finish = (isDropped: boolean) => {
      const last = now;
      stop.current?.();
      if (!last) return;
      // The click that ends it is not one on the row.
      const swallow = (click: Event) => click.stopPropagation();
      window.addEventListener('click', swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }));
      if (isDropped) latest.current.onDrop(last);
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== 'Escape' || !now) return;
      key.preventDefault();
      key.stopPropagation();
      finish(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
    window.addEventListener('keydown', onKey, true);
    stop.current = () => {
      window.clearInterval(scroll);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
      window.removeEventListener('keydown', onKey, true);
      stop.current = undefined;
      setDrag(undefined);
    };
  };
  return { drag, start };
}
