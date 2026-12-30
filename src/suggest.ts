import type { CatalogProblem } from './api';
import type { Progress } from './progress';

export interface Suggestion {
  id: string;
  /** Why it is on the list. */
  reason: string;
}

export interface Suggestions {
  /** Tried before and never solved. */
  unfinished: (Suggestion & { last: number })[];
  /** New problems and those to solve again, easiest first. */
  fresh: Suggestion[];
}

export interface SuggestInput {
  problems: CatalogProblem[];
  progress: Progress;
  level: number;
  /** Problems to leave out: dismissed ones, and ones already open in the folder. */
  skip: (id: string) => boolean;
  /** Problems that are due to be solved again. */
  reviews?: Suggestion[];
  /** Changes the picks. The same seed always gives the same ones. */
  seed: string;
  /** Seconds. */
  now: number;
  contestName: (contestId: number) => string | undefined;
}

const DAY = 86400;
const MIN_LEVEL = 800;
const MAX_LEVEL = 3500;
/** With fewer solved problems than this near a level, there is no telling what someone is weak at. */
const ENOUGH_HISTORY = 15;
const UNFINISHED = 10;

const clampLevel = (rating: number) => Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, Math.round(rating / 100) * 100));

/** The rating of problems to practice: the user's own, or what their recent solves suggest. */
export function estimateLevel(rating: number | undefined, problems: CatalogProblem[], progress: Progress): number {
  if (rating) return clampLevel(rating);
  const recent = problems
    .filter(problem => problem.rating && progress.problems[problem.id]?.solved)
    .sort((a, b) => progress.problems[b.id].solved! - progress.problems[a.id].solved!)
    .slice(0, 40)
    .map(problem => problem.rating!)
    .sort((a, b) => a - b);
  return recent.length ? clampLevel(recent[Math.floor(recent.length * 0.7)]) : MIN_LEVEL;
}

export function suggest(input: SuggestInput): Suggestions {
  const { problems, progress, level } = input;
  const taken = new Set<string>();
  const free = (problem: CatalogProblem) =>
    !taken.has(problem.id) && !progress.problems[problem.id] && !input.skip(problem.id);
  const fresh: (Suggestion & { rating: number })[] = [];
  const add = (picks: CatalogProblem[], reason: (problem: CatalogProblem) => string) => {
    for (const problem of picks) {
      taken.add(problem.id);
      fresh.push({ id: problem.id, reason: reason(problem), rating: problem.rating ?? level });
    }
  };

  const { reviews = [] } = input;
  add(problems.filter(p => reviews.some(({ id }) => id === p.id)), ({ id }) => reviews.find(review => review.id === id)!.reason);
  const leftOver = upsolve(input, free);
  add(leftOver.map(({ problem }) => problem), problem => leftOver.find(item => item.problem === problem)!.reason);

  const near = problems.filter(p => p.rating && p.rating >= level && p.rating <= level + 200);
  const { tags, known } = weakTags(input);
  for (const tag of tags.slice(0, 2)) {
    add(best(near.filter(p => p.tags.includes(tag) && free(p)), 3, input), () =>
      known ? `You have solved few ${tag} problems at this rating` : `Common topic at this rating: ${tag}`,
    );
  }
  const above = problems.filter(p => p.rating && p.rating > level + 200 && p.rating <= level + 400 && free(p));
  add(best(above, 2, input), () => 'Harder than your level');

  return {
    unfinished: unfinished(input).filter(({ id }) => !reviews.some(review => review.id === id)),
    fresh: fresh.sort((a, b) => a.rating - b.rating).map(({ id, reason }) => ({ id, reason })),
  };
}

function unfinished({ problems, progress, now, skip }: SuggestInput): Suggestions['unfinished'] {
  return problems
    .filter(p => {
      const record = progress.problems[p.id];
      return record?.tries && !record.solved && now - record.last < 365 * DAY && !skip(p.id);
    })
    .map(({ id }) => {
      const { tries, last } = progress.problems[id];
      return { id, last, reason: `${tries === 1 ? '1 try' : `${tries} tries`}, ${ago(now - last)}` };
    })
    .sort((a, b) => b.last - a.last)
    .slice(0, UNFINISHED);
}

/** For each recent round, the easiest problem that was never tried. */
function upsolve(input: SuggestInput, free: (problem: CatalogProblem) => boolean) {
  const { progress, now, level } = input;
  const byContest = new Map<number, CatalogProblem[]>();
  const wanted = new Set([...Object.keys(progress.contests).map(Number), ...Object.values(progress.shared).flat()]);
  for (const problem of input.problems) {
    if (!wanted.has(problem.contestId)) continue;
    byContest.set(problem.contestId, [...(byContest.get(problem.contestId) ?? []), problem]);
  }
  return Object.entries(progress.contests)
    .filter(([, time]) => now - time < 180 * DAY)
    .sort((a, b) => b[1] - a[1])
    .flatMap(([contest]) => {
      // The problemset lists a problem of two divisions under one of them only.
      const rounds = [Number(contest), ...(progress.shared[contest] ?? [])];
      const next = rounds
        .flatMap(id => byContest.get(id) ?? [])
        .filter(p => free(p) && (p.rating ?? level) <= level + 400)
        .sort((a, b) => (a.rating ?? level) - (b.rating ?? level) || a.index.localeCompare(b.index))[0];
      if (!next) return [];
      const name = input.contestName(next.contestId) ?? `Contest ${next.contestId}`;
      return [{ problem: next, reason: `Next unsolved problem in ${name}` }];
    })
    .filter(({ problem }, i, all) => all.findIndex(other => other.problem === problem) === i)
    .slice(0, 3);
}

/**
 * Topics solved less often than their share of the problemset near this level.
 * The seed rotates through the five weakest, so the picks differ from day to day.
 */
function weakTags({ problems, progress, level, seed }: SuggestInput) {
  const band = problems.filter(p => p.rating && p.rating >= level - 300 && p.rating <= level + 200);
  const totals = new Map<string, { all: number; solved: number }>();
  let solvedNearby = 0;
  for (const problem of band) {
    const solved = progress.problems[problem.id]?.solved ? 1 : 0;
    solvedNearby += solved;
    for (const tag of problem.tags) {
      const total = totals.get(tag) ?? { all: 0, solved: 0 };
      total.all++;
      total.solved += solved;
      totals.set(tag, total);
    }
  }
  const known = solvedNearby >= ENOUGH_HISTORY;
  const tags = [...totals]
    .filter(([, total]) => total.all >= band.length * 0.05)
    .map(([tag, { all, solved }]) => {
      const expected = (all / band.length) * solvedNearby;
      return { tag, weight: known ? (solved + 1) / (expected + 1) : -all };
    })
    .sort((a, b) => a.weight - b.weight)
    .slice(0, 5)
    .map(({ tag }) => tag)
    .sort((a, b) => random(seed + a) - random(seed + b));
  return { tags, known };
}

/** Well-tested problems first: solved by many and not too old, with some chance mixed in. */
function best(problems: CatalogProblem[], count: number, { seed }: SuggestInput): CatalogProblem[] {
  const newest = Math.max(1, ...problems.map(p => p.contestId));
  const score = (p: CatalogProblem) => Math.log10(p.solvedCount + 1) + p.contestId / newest + 1.5 * random(seed + p.id);
  return problems
    .map(problem => ({ problem, score: score(problem) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map(({ problem }) => problem);
}

/** A number from 0 to 1 that depends only on the text (FNV-1a). */
export function random(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  return (hash >>> 0) / 2 ** 32;
}

export function ago(seconds: number): string {
  const days = Math.floor(seconds / DAY);
  if (days < 1) return 'today';
  if (days < 2) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  if (days < 365) return `${Math.round(days / 30)} months ago`;
  return days < 730 ? 'a year ago' : `${Math.floor(days / 365)} years ago`;
}
