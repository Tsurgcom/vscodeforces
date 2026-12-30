/** The public Codeforces API. It allows one call every two seconds, so calls queue up here. */

const BASE = 'https://codeforces.com/api/';
const SPACING = 2100;

export interface ApiProblem {
  contestId?: number;
  index: string;
  name: string;
  rating?: number;
  tags: string[];
}

export interface ApiContest {
  id: number;
  name: string;
  phase: 'BEFORE' | 'CODING' | 'PENDING_SYSTEM_TEST' | 'SYSTEM_TEST' | 'FINISHED';
  durationSeconds: number;
  startTimeSeconds?: number;
}

export interface RoundProblem extends ApiProblem {
  /** Participants who solved it in the round. Unknown if Codeforces did not say. */
  solvedCount?: number;
}

interface Standings {
  problems: ApiProblem[];
  rows: { problemResults: { points: number }[] }[];
}

export interface ApiSubmission {
  id: number;
  contestId?: number;
  creationTimeSeconds: number;
  author?: { participantType: string };
  problem: ApiProblem;
  programmingLanguage: string;
  verdict?: string;
  /** `PRETESTS` while a round is running. The full tests come after it. */
  testset?: string;
  passedTestCount: number;
  timeConsumedMillis: number;
  memoryConsumedBytes: number;
}

export interface ApiUser {
  handle: string;
  rating?: number;
  rank?: string;
  maxRating?: number;
  titlePhoto?: string;
}

export const UNREACHABLE = "Couldn't reach Codeforces. Check your connection.";

export class ApiError extends Error {}

export class Api {
  private tail: Promise<unknown> = Promise.resolve();
  private last = -Infinity;

  private call<T>(method: string, params: Record<string, string | number> = {}): Promise<T> {
    // Only the starts are spaced out, so that a slow answer does not hold up a submission.
    const turn = this.tail.then(async () => {
      // Not the time of day, which can be set back by hours.
      const wait = this.last + SPACING - performance.now();
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      this.last = performance.now();
    });
    this.tail = turn;
    return turn.then(() => this.request<T>(method, params));
  }

  private async request<T>(method: string, params: Record<string, string | number>): Promise<T> {
    const url = new URL(method, BASE);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      text = await response.text();
    } catch {
      throw new ApiError(UNREACHABLE);
    }
    let body: { status: 'OK'; result: T } | { status: 'FAILED'; comment: string } | undefined;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON when Codeforces is down: an error page.
    }
    if (body?.status === 'OK') return body.result;
    throw new ApiError(body?.comment ?? `Codeforces answered with an error (${response.status}).`);
  }

  async problemset() {
    const { problems, problemStatistics } = await this.call<{
      problems: ApiProblem[];
      problemStatistics: { contestId?: number; index: string; solvedCount: number }[];
    }>('problemset.problems');
    const solved = new Map(problemStatistics.map(s => [`${s.contestId}${s.index}`, s.solvedCount]));
    return problems
      .filter(p => p.contestId !== undefined)
      .map(p => ({
        id: `${p.contestId}${p.index}`,
        contestId: p.contestId!,
        index: p.index,
        name: p.name,
        rating: p.rating,
        tags: p.tags.filter(tag => !tag.startsWith('*')),
        solvedCount: solved.get(`${p.contestId}${p.index}`) ?? 0,
      }));
  }

  contests() {
    return this.call<ApiContest[]>('contest.list', { gym: 'false' });
  }

  /**
   * The problems of a round that has started, and how many participants have solved each.
   * Codeforces refuses this call if it asks for fewer rows, so the whole table comes along.
   * Everyone gets the same copy, which its servers keep for a minute.
   */
  async contestProblems(contestId: number): Promise<RoundProblem[]> {
    const { problems, rows } = await this.call<Standings>('contest.standings', { contestId });
    return withSolved(problems, rows);
  }

  submissions(handle: string, count?: number) {
    return this.call<ApiSubmission[]>('user.status', { handle, ...(count ? { from: 1, count } : {}) });
  }

  async user(handle: string) {
    return (await this.call<ApiUser[]>('user.info', { handles: handle }))[0];
  }
}

export type CatalogProblem = Awaited<ReturnType<Api['problemset']>>[number];

/** Adds up the columns of the standings. */
export const withSolved = (problems: ApiProblem[], rows: Standings['rows']): RoundProblem[] =>
  problems.map((problem, i) => ({ ...problem, solvedCount: rows.filter(row => row.problemResults[i]?.points > 0).length }));

const VERDICTS: Record<string, string> = {
  OK: 'Accepted',
  WRONG_ANSWER: 'Wrong answer',
  TIME_LIMIT_EXCEEDED: 'Time limit exceeded',
  MEMORY_LIMIT_EXCEEDED: 'Memory limit exceeded',
  IDLENESS_LIMIT_EXCEEDED: 'Idleness limit exceeded',
  RUNTIME_ERROR: 'Runtime error',
  COMPILATION_ERROR: 'Compilation error',
  PRESENTATION_ERROR: 'Presentation error',
  CHALLENGED: 'Hacked',
  PARTIAL: 'Partially correct',
  SKIPPED: 'Skipped',
  REJECTED: 'Rejected',
};

/** Turns a submission into words. `final` is false while Codeforces is still judging. */
export function describeVerdict(submission: ApiSubmission): { final: boolean; accepted: boolean; text: string } {
  const { verdict, testset } = submission;
  if (!verdict || verdict === 'SUBMITTED') return { final: false, accepted: false, text: 'In queue' };
  if (verdict === 'TESTING') return { final: false, accepted: false, text: `Running on test ${submission.passedTestCount + 1}` };
  if (verdict === 'OK') return { final: true, accepted: true, text: testset === 'PRETESTS' ? 'Pretests passed' : 'Accepted' };
  const text = VERDICTS[verdict] ?? verdict.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
  const test = failedTest(submission);
  return { final: true, accepted: false, text: test ? `${text} on test ${test}` : text };
}

/** The number of the test a submission failed, for verdicts that come from a test. */
export function failedTest({ verdict, passedTestCount }: ApiSubmission): number | undefined {
  return /ANSWER|LIMIT|RUNTIME|PRESENTATION/.test(verdict ?? '') ? passedTestCount + 1 : undefined;
}

const MINUTE = 60_000;

/** Whether a contest list is out of date: old, or a round in it has started or ended since. */
export function isStale(contests: ApiContest[], fetchedAt: number, now: number): boolean {
  const age = now - fetchedAt;
  // Before it was fetched: the clock was wrong then.
  if (age > 30 * MINUTE || age < 0) return true;
  if (age < MINUTE) return false;
  return contests.some(({ phase, startTimeSeconds: start = 0, durationSeconds }) => {
    if (phase === 'FINISHED') return false;
    const moments = [start * 1000, (start + durationSeconds) * 1000];
    // Due to start, but not started when we asked: rounds get put off at the last minute.
    if (phase === 'BEFORE' && moments[0] <= fetchedAt && age > 2 * MINUTE) return true;
    // After the end come system tests, whose own end is not announced.
    return moments.some(moment => moment > fetchedAt && moment <= now) || (moments[1] <= now && age > 5 * MINUTE);
  });
}
