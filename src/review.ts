import type { Memento } from 'vscode';
import type { ProblemRecord, Progress } from './progress';
import { type Suggestion, ago, random } from './suggest';

/** Kept in VS Code's settings sync along with the saved problems. */
export const EDITORIALS = 'openedEditorials';

const DAY = 86400;
/**
 * A problem that went badly comes back some days after it was solved, then 3 times as many
 * after it was solved again, then 9 times, and then it is done. Went badly means three or more wrong tries,
 * or the editorial was opened before the problem was solved. Opening the editorial when the
 * problem is due starts over. One that is due and gets no attention for 2 months drops out,
 * so years of old submissions never pile up.
 */
const WAITS = [1, 3, 9];
const WRONG_TRIES = 3;
const EXPIRES = 60 * DAY;
/** No more than this many at a time, picked anew each day. */
const AT_ONCE = 3;

/** Replays what happened with one problem. Nothing if there is no reason to review it. Times are in seconds. */
export function reviewOf(record: ProblemRecord | undefined, editorials: number[], now: number, firstDays: number): { due: number; reason: string } | undefined {
  const waits = WAITS.map(times => times * firstDays * DAY);
  const sent = Object.values(record?.sent ?? {});
  const events = [
    ...sent.flatMap(([time, accepted]) => (accepted ? [{ time, solves: true }] : [])),
    ...editorials.map(time => ({ time, solves: false })),
  ].sort((a, b) => a.time - b.time);
  const tries = record?.tries ?? 0;
  /** Absent as long as nothing went badly, and again after the last review. */
  let step: number | undefined;
  let last = { time: 0, solves: false };
  let solved = false;
  let helped = false;
  for (const event of events) {
    const isDue = step !== undefined && event.time >= last.time + waits[step];
    if (!event.solves) {
      // Reading up on a problem right after solving it is no sign of trouble.
      if (solved && !isDue) continue;
      helped = true;
      step = 0;
    } else if (!solved) {
      solved = true;
      step = helped || tries >= WRONG_TRIES ? 0 : undefined;
    } else if (isDue) {
      step = step! + 1 < WAITS.length ? step! + 1 : undefined;
    }
    // Solving it again before it is due, say with cleaner code, only starts the wait anew.
    last = event;
  }
  if (step === undefined) return undefined;
  const when = ago(now - last.time);
  const trouble = helped ? 'Solved after opening the editorial' : `Solved after ${tries} wrong tries`;
  return {
    due: last.time + waits[step],
    reason: !last.solves ? `You opened the editorial ${when} and have not solved it since` : `${trouble}, ${step ? 'and again ' : ''}${when}`,
  };
}

/** Problems to solve again, and what makes them so that the submissions do not show. */
export class ReviewList {
  constructor(
    private readonly memory: Memento,
    /** The id a problem has in the problemset. */
    private readonly resolve: (id: string) => string,
    private readonly onChange: () => void,
    /** Days before the first review. None are due at 0. */
    private readonly firstDays: () => number,
  ) {}

  /** When editorials were opened, in seconds. */
  private get editorials() {
    return this.memory.get<Record<string, number[]>>(EDITORIALS, {});
  }

  /** Call when the user opens the editorial of a problem. */
  async editorialOpened(problemId: string, now = Date.now() / 1000) {
    const id = this.resolve(problemId);
    const known = this.editorials;
    const times = known[id] ?? [];
    if (now - (times.at(-1) ?? 0) < DAY) return;
    await this.memory.update(EDITORIALS, { ...known, [id]: [...times, Math.round(now)] });
    this.onChange();
  }

  /** A few of the problems that are due. Without a handle, nobody knows what was solved. */
  due(progress: Progress, skip: (id: string) => boolean, seed: string, now: number): Suggestion[] {
    const firstDays = this.firstDays();
    if (!progress.handle || firstDays <= 0) return [];
    const { editorials } = this;
    return [...new Set([...Object.keys(progress.problems), ...Object.keys(editorials)])]
      .filter(id => !skip(id))
      .flatMap(id => {
        const review = reviewOf(progress.problems[id], editorials[id] ?? [], now, firstDays);
        return review && review.due <= now && now < review.due + EXPIRES ? [{ id, reason: review.reason }] : [];
      })
      .sort((a, b) => random(`${seed}review${a.id}`) - random(`${seed}review${b.id}`))
      .slice(0, AT_ONCE);
  }
}
