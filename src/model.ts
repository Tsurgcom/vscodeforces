export interface TestCase {
  id: string;
  input: string;
  expected: string;
  sample: boolean;
}

export interface Problem {
  /** Contest number followed by index, for example `2301F`. */
  id: string;
  contestId: number;
  index: string;
  name: string;
  contestName?: string;
  rating?: number;
  tags?: string[];
  timeLimitMs?: number;
  memoryLimitMb?: number;
  interactive?: boolean;
  tests: TestCase[];
  /** Solution path relative to the solutions folder, with forward slashes. Absent until the user starts solving. */
  source?: string;
  notes?: string;
  /** When the solution was last opened, in milliseconds. */
  openedAt?: number;
}

export interface ProblemRef {
  contestId: number;
  index: string;
}

/** One problem as read from a Codeforces page. */
export interface ImportedProblem {
  url: string;
  name: string;
  contestName?: string;
  timeLimitMs?: number;
  memoryLimitMb?: number;
  interactive?: boolean;
  statement?: string;
  tests: { input: string; expected: string }[];
}

/** What the tests are called, by id. */
export function testNames(tests: TestCase[]): Map<string, string> {
  let samples = 0;
  let own = 0;
  return new Map(tests.map(test => [test.id, test.sample ? `Sample ${++samples}` : `My test ${++own}`]));
}

export type Outcome = 'passed' | 'wrong' | 'timeout' | 'crashed' | 'too-much-output' | 'finished' | 'stopped';

export interface TestResult {
  outcome: Outcome;
  ms: number;
  stdout: string;
  stderr: string;
  /** Exit code or signal, when the program did not end cleanly. */
  exit?: string;
  /** The answer is a real number, compared with a tolerance. */
  real?: boolean;
}

export type RunState =
  | { phase: 'idle' }
  | { phase: 'compiling' }
  | { phase: 'compile-error'; output: string }
  | { phase: 'running' | 'done'; results: Record<string, TestResult>; pending: string[]; warnings?: string };

export interface SubmissionState {
  problemId: string;
  phase: 'waiting' | 'judging' | 'accepted' | 'rejected' | 'gave-up';
  text: string;
  submissionId?: number;
  detail?: string;
}

/** Problems at or above this number come from the gym. */
const GYM_START = 100000;

export const problemId = (ref: ProblemRef) => `${ref.contestId}${ref.index}`;

export const isGym = (contestId: number) => contestId >= GYM_START;

export const contestUrl = (contestId: number) =>
  `https://codeforces.com/${isGym(contestId) ? 'gym' : 'contest'}/${contestId}`;

export const problemUrl = (ref: ProblemRef) => `${contestUrl(ref.contestId)}/problem/${ref.index}`;

/** Accepts a Codeforces problem URL or a short form such as `4A`, `4/A` or `1521 e2`. */
export function parseProblemRef(text: string): ProblemRef | undefined {
  const value = text.trim();
  const patterns = [
    /codeforces\.[a-z]+\/(?:group\/\w+\/)?(?:contest|gym)\/(\d+)\/problem\/([a-z]\d{0,2}|\d{1,2})(?![a-z0-9])/i,
    /codeforces\.[a-z]+\/problemset\/(?:problem|gymProblem)\/(\d+)\/([a-z]\d{0,2}|\d{1,2})(?![a-z0-9])/i,
    /^(\d{1,7})[\s/-]*([a-z]\d{0,2})$/i,
    /^(\d{1,7})[\s/-]+(\d{1,2})$/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(value);
    if (match) return { contestId: Number(match[1]), index: match[2].toUpperCase() };
  }
  return undefined;
}

export function parseContestId(text: string): number | undefined {
  const match = /(?:contests?|gym)\/(\d+)|^\s*(\d{1,7})\s*$/i.exec(text);
  return match ? Number(match[1] ?? match[2]) : undefined;
}

export const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .toLowerCase();
