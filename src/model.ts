import type { Role } from './helpers';

export interface TestCase {
  id: string;
  input: string;
  expected: string;
  sample: boolean;
  /** Which test of Codeforces this is, if it came from a failed submission. */
  judgeTest?: number;
  /** What the user calls it. Samples keep their names. */
  name?: string;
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
  /** The question's file, if that was made before the problem's name was known. */
  namelessFile?: string;
  /** Address of the round's editorial, once it has been found. */
  editorial?: string;
  /** When the solution was last opened, in milliseconds. */
  openedAt?: number;
  /** The user gave up on it. Its files stay, and working on it again takes this back. */
  abandoned?: boolean;
  /** The user started over after solving it. */
  again?: boolean;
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
  editorial?: string;
  tests: { input: string; expected: string }[];
}

/** What the tests are called, by id. A test with a name keeps its number, so that no other one changes its own. */
export function testNames(tests: TestCase[], given = true): Map<string, string> {
  let samples = 0;
  let own = 0;
  // A test that was moved keeps its number as a name. No other one gets the same.
  const taken = new Set(given ? tests.map(test => !test.sample && cleanName(test.name)) : []);
  const next = (isNamed: boolean) => {
    let number = ++own;
    while (!isNamed && taken.has(`My test ${number}`)) number++;
    if (given && !isNamed) taken.add(`My test ${number}`);
    return `My test ${number}`;
  };
  return new Map(
    tests.map(test => {
      const usual = test.sample ? `Sample ${++samples}` : test.judgeTest ? `Codeforces test ${test.judgeTest}` : next(Boolean(cleanName(test.name)));
      return [test.id, (given && !test.sample && cleanName(test.name)) || usual];
    }),
  );
}

/** A name on one line. The file it comes from may have been written by someone else. */
const cleanName = (name: unknown) => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 100) : '');

/** Gives a test a name, or its usual one back. Returns whether that changed anything. */
export function renameTest(tests: TestCase[], id: string, name: string): boolean {
  const test = tests.find(test => test.id === id);
  if (!test || test.sample) return false;
  const next = cleanName(name) === testNames(tests, false).get(id) ? undefined : cleanName(name) || undefined;
  if (next === test.name) return false;
  if (next) test.name = next;
  else delete test.name;
  return true;
}

/**
 * Moves the user's tests in front of another one of theirs, or to the end. Samples always come first.
 * All tests are still called the same afterwards. Returns nothing if they are in that order already.
 */
export function moveTests(tests: TestCase[], ids: string[], before?: string): TestCase[] | undefined {
  const own = tests.filter(test => !test.sample);
  const isMoving = ({ id }: TestCase) => ids.includes(id);
  const from = own.findIndex(({ id }) => id === before);
  const target = from < 0 ? undefined : own.slice(from).find(test => !isMoving(test));
  const rest = own.filter(test => !isMoving(test));
  rest.splice(target ? rest.indexOf(target) : rest.length, 0, ...own.filter(isMoving));
  if (rest.every((test, i) => test === own[i])) return;

  const names = testNames(tests);
  const moved = [...tests.filter(test => test.sample), ...rest];
  const numbered = rest.filter(test => !test.judgeTest && /^My test \d+$/.test(names.get(test.id)!));
  for (const test of numbered) test.name = names.get(test.id);
  // Only those that would be called something else need a name of their own.
  const usual = testNames(moved, false);
  for (const test of numbered) {
    if (test.name !== usual.get(test.id)) continue;
    delete test.name;
    const now = testNames(moved);
    if (moved.some(({ id }) => now.get(id) !== names.get(id))) test.name = names.get(test.id);
  }
  return moved;
}

/** The same by one place, up or down. */
export function stepTests(tests: TestCase[], ids: string[], by: 1 | -1): TestCase[] | undefined {
  const own = tests.filter(test => !test.sample);
  const places = own.flatMap(({ id }, i) => (ids.includes(id) ? [i] : []));
  const to = by < 0 ? places[0] - 1 : places[places.length - 1] + 2;
  if (!places.length || to < 0 || to > own.length) return;
  return moveTests(tests, ids, own[to]?.id);
}

export type Outcome =
  | 'passed'
  | 'wrong'
  | 'timeout'
  | 'crashed'
  | 'too-much-output'
  | 'finished'
  | 'stopped'
  // The user's own checker or judge went wrong, which says nothing about the solution.
  | 'checker-failed'
  | 'judge-failed';

/** What one side of an interactive test said before the other one spoke. */
export interface Exchange {
  from: 'solution' | 'judge';
  text: string;
}

export interface TestResult {
  outcome: Outcome;
  ms: number;
  stdout: string;
  stderr: string;
  /** The time it had. */
  limitMs?: number;
  /** Exit code or signal, when the program did not end cleanly. */
  exit?: string;
  /** The answer is a real number, which may be off by this much. */
  real?: number;
  /** Set when the user's own program decided, and not a comparison with the expected output. */
  by?: 'checker' | 'judge';
  /** What that program said. */
  message?: string;
  /** How the test went, in our words. */
  note?: string;
  transcript?: Exchange[];
}

export type RunState =
  | { phase: 'idle' }
  /** `pending` are the tests that run next. */
  | { phase: 'compiling'; pending?: string[] }
  | { phase: 'compile-error'; output: string }
  | { phase: 'helper-error'; title: string; output: string; input?: string; advice?: string; wantsChecker?: boolean; file?: { role: Role; name: string } }
  | {
      phase: 'running' | 'done';
      results: Record<string, TestResult>;
      pending: string[];
      warnings?: string;
      /** The code has changed since. */
      stale?: boolean;
      /** `changed` is the file that was saved meanwhile, which ends it. */
      stress?: { passed: number; found?: { seed: number; test: string }; changed?: string };
    };

/** Whether the solution failed, as far as the test can tell. */
export const isRejected = ({ outcome }: TestResult) => ['wrong', 'timeout', 'crashed', 'too-much-output'].includes(outcome);

export interface SubmissionState {
  problemId: string;
  phase: 'waiting' | 'judging' | 'accepted' | 'rejected' | 'gave-up';
  text: string;
  submissionId?: number;
  detail?: string;
  /** What became of the tests of the submission. */
  note?: string;
  failure?: Failure;
}

/** The test that a submission failed, as far as Codeforces shows it, or why it did not compile. */
export interface Failure {
  number?: number;
  input?: string;
  expected?: string;
  output?: string;
  /** What the checker or the compiler said. */
  comment?: string;
}

/** Whether two inputs are the same but for white space. */
export const sameInput = (a: string, b: string) => a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');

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

/** `F. Rank Removal`, or only the letter while the name is unknown. */
export const problemTitle = ({ id, index, name }: Problem) => (name === id ? index : `${index}. ${name}`);

/** The same for a heading of its own, where a lone letter would say too little. */
export const problemHeading = (problem: Problem) => (problem.name === problem.id ? problem.id : problemTitle(problem));

/** Makes a title fit for a file or folder on any system. */
export const fileName = (title: string) => {
  const clean = title.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cut([...clean].slice(0, 60).join('')).replace(/[. ]+$/, '');
};

/** Makes room for endings. Files get longer names for a moment while they are written, and systems count bytes. */
export const cut = (name: string) => {
  const letters = [...name];
  while (new TextEncoder().encode(letters.join('')).length > 180) letters.pop();
  return letters.join('');
};

/** For text of others in a notification, where VS Code would turn `[a](b)` into a link that may run commands. */
export const plain = (text: string) => text.replaceAll('](', ']\u200b(');

export const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .toLowerCase();
