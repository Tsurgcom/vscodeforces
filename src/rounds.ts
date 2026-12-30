import type { ApiContest, RoundProblem } from './api';
import type { ProgressStatus } from './messages';

const DAY = 86400;

/** Times are in seconds. */
export const isRunning = ({ startTimeSeconds: start = 0, durationSeconds }: ApiContest, now: number) =>
  start <= now && now < start + durationSeconds;

/**
 * The rounds to show with their problems: the user's own, until the day after,
 * and one that runs alone. Divisions that run side by side stay closed until
 * there is a sign of which one the user is in.
 */
export function openRounds(contests: ApiContest[], isMine: (contestId: number) => boolean, now: number): Set<number> {
  const running = contests.filter(contest => isRunning(contest, now));
  const recent = contests.filter(({ phase, startTimeSeconds: start = 0, durationSeconds }) =>
    phase !== 'FINISHED' && start <= now && now < start + durationSeconds + DAY);
  const open = recent.filter(({ id }) => isMine(id));
  return new Set([...open, ...(running.length === 1 ? running : [])].map(({ id }) => id));
}

/** The round to count down: that of the open problem, or else one of the user's that ends soon. */
export function clockRound(contests: ApiContest[], active: number | undefined, isMine: (contestId: number) => boolean, now: number) {
  const running = contests.filter(contest => isRunning(contest, now));
  // Some rounds go on for weeks.
  return running.find(({ id }) => id === active) ?? running.find(({ id, durationSeconds }) => durationSeconds < DAY && isMine(id));
}

/** What goes beside a problem of a round, and what hovering it adds. */
export function describeProblem(
  { index, name, rating, solvedCount }: Pick<RoundProblem, 'index' | 'name' | 'rating' | 'solvedCount'>,
  status: ProgressStatus | undefined,
  tries: number,
) {
  const wrong = `${tries} wrong ${tries === 1 ? 'try' : 'tries'}`;
  // Ratings only come days after the round.
  const count = solvedCount === undefined ? undefined : `${solvedCount.toLocaleString('en')} solved`;
  return {
    description: [rating ?? count, status === 'tried' && (tries === 1 ? '1 try' : `${tries} tries`)].filter(Boolean).join(' · '),
    tooltip: [
      `${index}. ${name}`,
      rating && `Rated ${rating}`,
      solvedCount !== undefined && `Solved by ${solvedCount.toLocaleString()} in the round`,
      status === 'solved' && (tries ? `You solved it after ${wrong}` : 'You solved it'),
      status === 'tried' && `You have ${wrong}`,
    ].filter(Boolean).join('\n'),
  };
}
