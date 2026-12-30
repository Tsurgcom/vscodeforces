/**
 * The test a submission failed, as Codeforces tells it: once as data with numbered
 * keys such as `input#7`, once as text on the page. Both are read by `page/page.ts`.
 */
import type { TestCase } from './model';

/** Parts that Codeforces keeps to itself, as it does while a round is running, are absent. */
export interface JudgedTest {
  number: number;
  input?: string;
  answer?: string;
  /** What the checker had to say. */
  comment?: string;
}

/** Answer of the page when asked for a test. `waiting` says to ask again. */
export interface JudgedAnswer {
  waiting: boolean;
  test?: JudgedTest;
}

/** Finds the failed test in the data. It can hold several tests, passed ones too. */
export function testFrom(protocol: Record<string, unknown>, number: number): JudgedTest | undefined {
  if (protocol[`accepted#${number}`] === undefined || String(protocol[`accepted#${number}`]) === 'true') return undefined;
  const part = (name: string) => {
    const value = protocol[`${name}#${number}`];
    return typeof value === 'string' ? value : undefined;
  };
  return { number, input: part('input'), answer: part('answer'), comment: part('checkerStdoutAndStderr') };
}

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
const sameInput = (a: string, b: string) => a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');
const LONG_COMMENT = 300;

/**
 * What to do with a test that Codeforces told about: a test to add, if it is whole and
 * new, and a note to show with the verdict, if there is something to say.
 */
export function bringBack(tests: TestCase[], judged: JudgedTest, interactive = false): { test?: Omit<TestCase, 'id'>; note?: string } {
  const { number, input, answer, comment } = judged;
  const notes: string[] = [];
  let test: Omit<TestCase, 'id'> | undefined;
  // For an interactive problem, this is what the judge reads and not what the solution does.
  if (input?.trim() && !interactive) {
    if (isShortened(input)) {
      notes.push(`Test ${number} is too long to fetch.`);
    } else if (!tests.some(known => sameInput(known.input, input))) {
      const cut = answer !== undefined && isShortened(answer);
      if (cut) notes.push(`The expected output of test ${number} is too long to fetch.`);
      test = { input: tidy(input), expected: cut || answer === undefined ? '' : tidy(answer), sample: false, judgeTest: number };
    }
  }
  const said = comment?.replace(/\s+/g, ' ').trim();
  if (said) notes.push(`Checker: ${said.length > LONG_COMMENT ? `${said.slice(0, LONG_COMMENT)}…` : said}`);
  return { test, note: notes.join(' ') || undefined };
}
