/**
 * The tests of a submission, as Codeforces tells them: once as data with numbered
 * keys such as `input#7`, once as text on the page. Both are read by `page/page.ts`.
 */
import { type Failure, type TestCase, sameInput } from './model';

/** Parts that Codeforces keeps to itself, as it does while a round is running, are absent. */
export interface JudgedTest {
  number: number;
  passed: boolean;
  input?: string;
  answer?: string;
  /** What the solution printed. */
  output?: string;
  /** What the checker had to say. */
  comment?: string;
}

/** What to ask the page of a submission for: its tests up to the one it failed, or why it did not compile. */
export interface JudgedQuestion {
  submissionId: number;
  number?: number;
  compiler?: boolean;
}

/** Answer of the page when asked for tests. `waiting` says to ask again. */
export interface JudgedAnswer {
  waiting: boolean;
  tests?: JudgedTest[];
  /** What the compiler said. */
  compiler?: string;
}

/** The tests in the data, in their order. */
export function testsFrom(protocol: Record<string, unknown>): JudgedTest[] {
  const numbers = Object.keys(protocol).flatMap(key => /^(?:accepted|verdict)#(\d+)$/.exec(key)?.[1] ?? []);
  return [...new Set(numbers.map(Number))]
    .sort((a, b) => a - b)
    .map(number => {
      const part = (name: string) => {
        const value = protocol[`${name}#${number}`];
        return typeof value === 'string' ? value : undefined;
      };
      const accepted = protocol[`accepted#${number}`];
      const passed = accepted === undefined ? part('verdict') === 'OK' : String(accepted) === 'true';
      return { number, passed, input: part('input'), answer: part('answer'), output: part('output'), comment: part('checkerStdoutAndStderr') };
    });
}

/** Which tests of a submission become the user's own. */
export type JudgeTests = 'all' | 'failed' | 'none';

/** Codeforces shows a few hundred characters. Below this, nothing has been cut. */
const NEVER_CUT = 200;

/** Whether Codeforces has cut off the end, which it marks with three dots. */
export function isShortened(text: string): boolean {
  const lines = text.trimEnd().split(/\r?\n/);
  const last = lines.at(-1)!;
  if (!/(\.\.\.|…)$/.test(last)) return false;
  // Unless the dots are the last row of a small grid, as wide as the row above.
  const above = lines.at(-2) ?? '';
  return text.length >= NEVER_CUT || above.length !== last.length || !/^[^\s\d]+$/.test(above);
}

const tidy = (text: string) => `${text.replace(/\r/g, '').trimEnd()}\n`;

export interface Brought {
  /** Tests to add, which are whole and new. */
  tests: Omit<TestCase, 'id'>[];
  failure?: Failure;
  note?: string;
}

/** What to do with the tests that Codeforces told about. `failed` is the one that decided the verdict. */
export function bringBack(known: TestCase[], judged: JudgedTest[], { failed, which, interactive = false }: { failed?: number; which: JudgeTests; interactive?: boolean }): Brought {
  const tests: Omit<TestCase, 'id'>[] = [];
  const notes: string[] = [];
  let failure: Failure | undefined;
  for (const { number, passed, input, answer, output, comment } of judged) {
    const isIt = number === failed;
    if (isIt) {
      const said = comment?.trim();
      if (input?.trim() || output?.trim() || said) failure = { number, input, expected: answer, output, comment: said || undefined };
    }
    // For an interactive problem, this is what the judge reads and not what the solution does.
    if (!input?.trim() || interactive || which === 'none' || (which === 'failed' && !isIt)) continue;
    if (isShortened(input)) {
      if (isIt) notes.push(`Test ${number} is too long to add.`);
      continue;
    }
    if ([...known, ...tests].some(other => sameInput(other.input, input))) continue;
    const cut = answer === undefined || isShortened(answer);
    // Without its answer, a test that passed has nothing to tell.
    if (cut && (passed || !isIt)) continue;
    if (cut && answer !== undefined) notes.push(`The expected output of test ${number} is too long to add.`);
    tests.push({ input: tidy(input), expected: cut ? '' : tidy(answer), sample: false, judgeTest: number });
  }
  const others = tests.filter(({ judgeTest }) => judgeTest !== failed).length;
  if (others) notes.push(`Added ${tests.length} ${tests.length === 1 ? 'test' : 'tests'} from Codeforces.`);
  return { tests, failure, note: notes.join(' ') || undefined };
}
