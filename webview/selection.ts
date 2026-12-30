/**
 * Which rows of a list are selected, by the rules of VS Code's own lists. Knows nothing of what the rows
 * look like. Nothing here is changed in place, so a list can tell by `===` whether it has to be drawn again.
 */
export interface Selection {
  readonly rows: Rows;
  readonly selected: ReadonlySet<string>;
  /** The row that the keyboard is on. It need not be selected. */
  readonly current?: string;
  /** Where a range begins. */
  readonly anchor?: string;
}

/** The rows from top to bottom. Make them once for each change to the list, and not for every drawing. */
export interface Rows {
  readonly keys: readonly string[];
  readonly places: ReadonlyMap<string, number>;
  /** Rows such as headings, which the arrow keys reach but nobody can select. Leave out those that they should skip. */
  readonly fixed: ReadonlySet<string>;
}

export const rowsOf = (keys: readonly string[], fixed: Iterable<string> = []): Rows => ({ keys, places: new Map(keys.map((key, i) => [key, i])), fixed: new Set(fixed) });

export const startWith = (rows: Rows): Selection => ({ rows, selected: new Set() });

const only = ({ fixed }: Rows, keys: readonly string[]): ReadonlySet<string> => new Set(fixed.size ? keys.filter(key => !fixed.has(key)) : keys);

/** `one` is a plain click, `toggle` one with Ctrl or Cmd, and `range` one with Shift. */
export function select(list: Selection, key: string, how: 'one' | 'toggle' | 'range' = 'one'): Selection {
  const { rows, selected } = list;
  const place = rows.places.get(key);
  if (place === undefined) return list;
  if (how === 'range') {
    const anchor = list.anchor ?? list.current ?? key;
    const from = rows.places.get(anchor)!;
    return { rows, selected: only(rows, rows.keys.slice(Math.min(from, place), Math.max(from, place) + 1)), current: key, anchor };
  }
  if (how === 'one' || rows.fixed.has(key)) return { rows, selected: how === 'one' ? only(rows, [key]) : selected, current: key, anchor: key };
  const next = new Set(selected);
  if (!next.delete(key)) next.add(key);
  return { rows, selected: next, current: key, anchor: key };
}

/** Ctrl or Cmd+A. */
export const selectAll = (list: Selection): Selection => ({ ...list, selected: only(list.rows, list.rows.keys) });

/** Escape goes back to the current row. */
export const selectOne = (list: Selection): Selection => (list.current === undefined ? { ...list, selected: new Set() } : select(list, list.current));

/** The arrow keys: goes some rows down, or up if `by` is below zero, as far as there are any. The selection only comes along with Shift. */
export function move(list: Selection, by: number, extend = false): Selection {
  const { rows, current } = list;
  if (!rows.keys.length) return list;
  const from = current === undefined ? (by > 0 ? -1 : rows.keys.length) : rows.places.get(current)!;
  const key = rows.keys[Math.max(0, Math.min(rows.keys.length - 1, from + by))];
  return extend ? select(list, key, 'range') : { ...list, current: key, anchor: key };
}

/** Takes over the rows of a list that has changed. Those that are gone are forgotten, and in place of the current one comes the next. */
export function follow(list: Selection, rows: Rows): Selection {
  if (list.rows === rows) return list;
  const here = (key: string | undefined) => (key !== undefined && rows.places.has(key) ? key : undefined);
  const place = list.current === undefined ? undefined : list.rows.places.get(list.current);
  return {
    rows,
    selected: new Set([...list.selected].filter(key => rows.places.has(key) && !rows.fixed.has(key))),
    current: here(list.current) ?? (place === undefined ? undefined : rows.keys[Math.min(place, rows.keys.length - 1)]),
    anchor: here(list.anchor),
  };
}

/** The rows that an action on one of them is about, from top to bottom: the selection if the row is part of it, and otherwise only the row. */
export function targets({ rows, selected }: Selection, key: string): string[] {
  if (!selected.has(key)) return rows.fixed.has(key) ? [] : [key];
  return [...selected].sort((a, b) => rows.places.get(a)! - rows.places.get(b)!);
}
