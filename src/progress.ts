import type { ApiSubmission } from './api';

export interface ProblemRecord {
  /** Every judged submission by its id: when it was sent, in seconds, and whether it was accepted. */
  sent: Record<string, [time: number, accepted: boolean]>;
  /** Rejected submissions before the first accepted one. */
  tries: number;
  /** Time of the latest submission, in seconds. */
  last: number;
  /** Time of the first accepted submission, in seconds. */
  solved?: number;
}

/** What a user's submissions say about them. */
export interface Progress {
  version: 3;
  handle: string;
  /** Newest submission covered by a full sync. */
  newest: number;
  problems: Record<string, ProblemRecord>;
  /** Rounds taken part in, live or virtually, with the time of the last submission there. */
  contests: Record<string, number>;
  /** Rounds in the other division that share problems with those. */
  shared: Record<string, number[]>;
}

export const emptyProgress = (handle: string): Progress => ({
  version: 3,
  handle,
  newest: 0,
  problems: {},
  contests: {},
  shared: {},
});

const NOT_A_TRY = new Set(['COMPILATION_ERROR', 'SKIPPED', 'TESTING', 'SUBMITTED']);

/**
 * Adds submissions in any order. One that is already known is replaced, because its
 * verdict can change: by system tests, by a hack, or by a rejudge.
 * `resolve` gives the id a problem has in the problemset.
 */
export function addSubmissions(
  progress: Progress,
  submissions: ApiSubmission[],
  resolve: (contestId: number, index: string, name: string) => string,
) {
  for (const { id: number, problem, verdict, creationTimeSeconds: time, author } of submissions) {
    const { contestId, index, name } = problem;
    if (contestId === undefined) continue;
    const id = resolve(contestId, index, name);
    const counts = verdict !== undefined && !NOT_A_TRY.has(verdict);
    const participation = author?.participantType;
    if (counts && participation && participation !== 'PRACTICE' && participation !== 'MANAGER') {
      progress.contests[contestId] = Math.max(progress.contests[contestId] ?? 0, time);
      const home = parseInt(id, 10);
      const shared = (progress.shared[contestId] ??= []);
      if (home !== contestId && !shared.includes(home)) shared.push(home);
    }
    const sent = progress.problems[id]?.sent ?? {};
    if (counts) sent[number] = [time, verdict === 'OK'];
    else delete sent[number];
    if (Object.keys(sent).length) progress.problems[id] = summarize(sent);
    else delete progress.problems[id];
  }
}

function summarize(sent: ProblemRecord['sent']): ProblemRecord {
  const inOrder = Object.entries(sent)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, submission]) => submission);
  const first = inOrder.findIndex(([, accepted]) => accepted);
  return {
    sent,
    tries: first < 0 ? inOrder.length : first,
    last: Math.max(...inOrder.map(([time]) => time)),
    solved: inOrder[first]?.[0],
  };
}
