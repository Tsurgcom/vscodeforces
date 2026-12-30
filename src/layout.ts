/*
 * Decides which group of editors the questions and the code belong in. Nothing in
 * here needs VS Code. See editors.ts for what carries it out.
 */

export type Side = 'left' | 'right';
export const opposite = (side: Side): Side => (side === 'left' ? 'right' : 'left');

/** Where a group is on screen, in any unit. */
export interface Place {
  left: number;
  right: number;
}

export interface Group {
  active: boolean;
  /** Titles of the questions in it. */
  questions: string[];
  contests: number;
  /** Browser tabs that we opened in it. */
  pages?: number;
  /** Paths of the text files in it. */
  files: string[];
  /** Those of them that solve a problem. */
  solutions: string[];
  /** How many tabs there are in all. */
  tabs: number;
  /** Not known in floating windows. */
  place?: Place;
}

/** What `vscode.getEditorLayout` returns. */
export interface EditorLayout {
  /** 0 when the outermost groups stand next to each other, 1 when they are stacked. */
  orientation: 0 | 1;
  groups: LayoutNode[];
}
interface LayoutNode {
  size?: number;
  groups?: LayoutNode[];
}

/** The places of all groups, in the order of their columns. */
export function places({ orientation, groups }: EditorLayout): Place[] {
  const found: Place[] = [];
  const walk = (nodes: LayoutNode[], { left, right }: Place, across: boolean) => {
    const total = nodes.reduce((sum, { size }) => sum + (size ?? 1), 0) || 1;
    let start = left;
    for (const { size, groups } of nodes) {
      const end = start + ((size ?? 1) / total) * (right - left);
      const place = across ? { left: start, right: end } : { left, right };
      if (groups) walk(groups, place, !across);
      else found.push(place);
      start = end;
    }
  };
  walk(groups, { left: 0, right: 1 }, orientation === 0);
  return found;
}

/** The open questions that are too many, given all of them in the order they were last used. The limit is for each contest. */
export function beyond<T extends { contestId: number }>(open: T[], limit: number): T[] {
  const counts = new Map<number, number>();
  return open.toReversed().filter(({ contestId }) => {
    const count = (counts.get(contestId) ?? 0) + 1;
    counts.set(contestId, count);
    return count > limit;
  });
}

const EPSILON = 1e-6;

/** On which side of another place this one is. Neither when one is above the other. */
export function sideOf(place: Place | undefined, other: Place | undefined): Side | undefined {
  if (!place || !other) return undefined;
  if (place.right <= other.left + EPSILON) return 'left';
  return place.left >= other.right - EPSILON ? 'right' : undefined;
}

/** A group that is there for questions. Contests and browser tabs that are open on their own keep their place. */
const isAside = ({ questions, contests, pages = 0, tabs }: Group) => questions.length > 0 || (contests + pages > 0 && contests + pages === tabs);
const isContestAlone = ({ contests, tabs }: Group) => contests > 0 && contests === tabs;

/** The first group that passes the first test that any group passes. Columns count from 1. */
function pick(groups: Group[], ...tests: ((group: Group) => boolean)[]): number | undefined {
  for (const test of tests) {
    const index = groups.findIndex(test);
    if (index >= 0) return index + 1;
  }
  return undefined;
}

/** The column that code opens in, or nothing if it needs a new group. */
export function codeColumn(groups: Group[], file?: string): number | undefined {
  const free = (group: Group) => !isAside(group);
  return pick(
    groups,
    group => free(group) && file !== undefined && group.files.includes(file),
    group => free(group) && group.active && group.solutions.length > 0,
    group => free(group) && group.solutions.length > 0,
    group => free(group) && group.active,
    free,
  );
}

/** The column that questions open in, or nothing if they need a new group. A contest that is `apart` keeps its own to itself. */
export function questionColumn(groups: Group[], apart = false): number | undefined {
  const isFree = (group: Group) => isAside(group) && !(apart && isContestAlone(group));
  return pick(groups, group => group.questions.length > 0 && !group.solutions.length, group => group.questions.length > 0, isFree);
}

/** The column that only has contests in it. */
export const contestColumn = (groups: Group[]) => pick(groups, isContestAlone);

/** Which way a group has to go next to get to a side of another one, and right beside it if it is new. */
export function nextMove(all: Place[], moving: number, other: number, side: Side, isNew = false): Side | undefined {
  const [from, to] = [all[moving - 1], all[other - 1]];
  // They are in different windows.
  if (!from || !to) return undefined;
  const now = sideOf(from, to);
  if (now !== side) return side;
  const between = (place: Place) => sideOf(place, from) === opposite(side) && sideOf(place, to) === side;
  return isNew && all.some(between) ? opposite(side) : undefined;
}

/** The column of a group after another one went from one column to another. */
export function columnAfter(column: number, from: number, to: number): number {
  if (column === from) return to;
  if (from < column && column <= to) return column - 1;
  return to <= column && column < from ? column + 1 : column;
}

/** On which side of all solutions each question is. */
function sides(groups: Group[]): Map<string, Side | undefined> {
  const code = groups.filter(({ solutions }) => solutions.length > 0);
  const found = new Map<string, Side | undefined>();
  for (const { questions, place } of groups) {
    const own = new Set(code.map(other => sideOf(place, other.place)));
    const side = own.size === 1 ? [...own][0] : undefined;
    for (const title of questions) found.set(title, found.has(title) && found.get(title) !== side ? undefined : side);
  }
  return found;
}

const solutionsIn = (groups: Group[]) =>
  groups
    .flatMap(({ solutions }) => solutions)
    .sort()
    .join('\n');

/**
 * What the user did to the questions: `side` if one was dragged to the other side of the code.
 * `halfway` if one is between two solutions now, from where it may still go on.
 */
export function dragged(before: Group[], after: Group[]): { side?: Side; halfway: boolean } {
  // Opening, closing and splitting solutions also changes what is on which side.
  if (solutionsIn(before) !== solutionsIn(after)) return { halfway: false };
  const [old, now] = [sides(before), sides(after)];
  const moved = [...now].find(([title, side]) => side && old.get(title) === opposite(side));
  return { side: moved?.[1], halfway: !moved && [...now].some(([title, side]) => !side && old.get(title)) };
}

const isTogether = ({ questions, contests }: Group) => questions.length > 0 && contests > 0;

/** Whether the contest has a group of its own beside the questions. Nothing if there are not both, if there are some of each, or if the question is among code. */
export function isApart(groups: Group[]): boolean | undefined {
  const together = groups.some(isTogether);
  const alone = groups.some(isContestAlone) && groups.some(({ questions, solutions }) => questions.length > 0 && !solutions.length);
  return together === alone ? undefined : alone;
}

/** What the user made of the contest and the question by dragging one of them: `true` for apart, `false` for together. */
export function rearranged(before: Group[], after: Group[]): boolean | undefined {
  const count = (groups: Group[]) => groups.reduce((sum, { questions, contests }) => sum + questions.length + contests, 0);
  const [old, now] = [isApart(before), isApart(after)];
  // Otherwise something was opened or closed.
  return old !== undefined && now !== old && count(before) === count(after) ? now : undefined;
}
