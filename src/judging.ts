import type { ChildProcess } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { discard } from './files';
import type { Exchange, TestCase, TestResult } from './model';
import { type Finished, converse, execute, exitOf, killAfter } from './runner';

/**
 * Tests judged by the user's own program instead of by comparison: a checker,
 * which reads the output afterwards, or a judge, which talks to the solution.
 * Both take the arguments of testlib and answer with its exit codes.
 */

/** Generous, because a helper may be slow without that being the solution's fault. */
export const HELPER_LIMIT = 10_000;
const TRANSCRIPT_LIMIT = 100_000;

export interface Program {
  file: string;
  command: string[];
}

type Verdict = Pick<TestResult, 'outcome' | 'message' | 'note' | 'by'>;

/** What the usual languages print when a program dies, often with the same exit code 1 that means "wrong". */
const DIED = new RegExp(
  [
    '^Traceback \\(most recent call last\\):',
    '^\\s*(Syntax|Indentation|Tab)Error: ',
    '^Exception in thread "',
    '^Error: (Could not find or load|Main method not found)',
    '^Node\\.js v\\d',
    '^(panic|fatal error): ',
    "^thread '.*' (\\(\\d+\\) )?panicked at ",
    '\\(\\w*(Error|Exception)\\)$',
  ].join('|'),
  'm',
);

/** How a helper went wrong, if it did. testlib uses exit code 3 for that, and signals show as codes above 125. */
export function brokenHelper({ ended, signal, code, stderr }: Finished): string | undefined {
  if (ended === 'timeout') return `ran for more than ${HELPER_LIMIT / 1000} s`;
  if (ended === 'overflow') return 'printed too much';
  if (code === 0) return undefined;
  if (signal || code === null) return `crashed (${signal ?? 'no exit code'})`;
  if (code === 3) return 'failed (exit code 3)';
  return code < 0 || code > 125 || DIED.test(stderr) ? `crashed (${exitOf({ code, signal })})` : undefined;
}

const words = ({ stdout, stderr }: Pick<Finished, 'stdout' | 'stderr'>) => (stderr.trim() || stdout.trim()).slice(0, 20_000);

async function withFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'vscodeforces-'));
  try {
    return await work(folder);
  } finally {
    await discard(folder);
  }
}

/** Has the checker look at an output. */
export function check(checker: Program, test: Pick<TestCase, 'input' | 'expected'>, output: string, cwd: string, signal?: AbortSignal): Promise<Verdict> {
  return withFolder(async folder => {
    const files = [test.input, output, test.expected].map((text, i) => ({ text, path: join(folder, ['input', 'output', 'answer'][i]) }));
    await Promise.all(files.map(({ path, text }) => writeFile(path, text)));
    const result = await execute([...checker.command, ...files.map(({ path }) => path)], { cwd, timeoutMs: HELPER_LIMIT, signal });
    if (result.ended === 'aborted') return { outcome: 'stopped' };
    const broken = brokenHelper(result);
    const message = words(result);
    if (broken) return { outcome: 'checker-failed', by: 'checker', note: `${basename(checker.file)} ${broken}.`, message };
    if (result.code === 0) return { outcome: 'passed', by: 'checker' };
    return { outcome: 'wrong', by: 'checker', message: message || `Exit code ${result.code}` };
  });
}

type Side = Exchange['from'];

/** Runs a solution and a judge that read what the other one prints. */
export function interact(
  solution: string[],
  judge: Program,
  test: Pick<TestCase, 'input' | 'expected'>,
  cwd: string,
  timeLimitMs: number,
  signal?: AbortSignal,
): Promise<TestResult> {
  return withFolder(async folder => {
    const [input, output, answer] = ['input', 'output', 'answer'].map(name => join(folder, name));
    await Promise.all([writeFile(input, test.input), writeFile(answer, test.expected)]);

    const stops = { solution: new AbortController(), judge: new AbortController() };
    const stopBoth = () => Object.values(stops).forEach(stop => stop.abort());
    signal?.addEventListener('abort', stopBoth);
    if (signal?.aborted) stopBoth();

    const children: Partial<Record<Side, ChildProcess>> = {};
    const transcript: Exchange[] = [];
    let length = 0;
    let first: Side | undefined;
    /** The solution ran out of time. What the judge says to its end is no part of the exchange. */
    let cut = false;
    const limit = killAfter(timeLimitMs);
    const started = performance.now();
    /** Timers and clocks may differ by a little. */
    const isLate = () => performance.now() - started > limit - 10;
    /** Since when the solution has had to wait for the judge, and for how long in all. */
    let waiting = started;
    let waited = 0;
    const say = (from: Side, text: string) => {
      if (cut) return;
      const last = transcript.at(-1);
      const now = performance.now();
      if (from === 'solution') waiting = now;
      else if (last?.from !== 'judge') waited += now - waiting;
      // The last speaker matters for the verdict, so past the limit only the words are left out.
      const kept = text.slice(0, Math.max(0, TRANSCRIPT_LIMIT - length));
      length += text.length;
      lastText[from] = text;
      if (last?.from === from) last.text += kept;
      else if (kept || last) transcript.push({ from, text: kept });
    };
    const lastText: Record<Side, string> = { solution: '', judge: '' };

    const start = (side: Side, command: string[], timeoutMs: number) => {
      const other: Side = side === 'solution' ? 'judge' : 'solution';
      return converse(command, { cwd, timeoutMs, signal: stops[side].signal }, child => {
        children[side] = child;
        // The other side may be gone. What it no longer reads is lost, as it should be.
        child.stdin!.on('error', () => {});
        const decoder = new StringDecoder('utf8');
        child.stdout!.on('data', (chunk: Buffer) => {
          const text = decoder.write(chunk).replaceAll('\r\n', '\n');
          say(side, text);
          const to = children[other]!.stdin!;
          if (to.writable) to.write(chunk);
        });
        child.stdout!.on('end', () => {
          // The judge learns of the end from here, and may answer it before the exit is noticed.
          if (side === 'solution') cut = isLate();
          children[other]!.stdin!.end();
        });
        child.on('exit', code => {
          first ??= side;
          if (side === 'solution') cut ||= isLate();
          // Once the judge has rejected it, nothing the solution does can matter.
          if (side === 'judge' && code !== 0) stops.solution.abort();
        });
      });
    };

    try {
      const talks = [
        start('solution', solution, limit).then(result => {
          if (result.ended !== 'exit') stops.judge.abort();
          return result;
        }),
        // The solution's time runs out first, so a wait for each other counts as its time limit.
        start('judge', [...judge.command, input, output, answer], limit + HELPER_LIMIT),
      ];
      const [mine, theirs] = await Promise.all(talks);
      // The judge's thinking is not the solution's.
      if (mine.ended === 'exit') mine.ms = Math.max(0, Math.round(mine.ms - waited));
      const result = { ms: mine.ms, stdout: mine.stdout, stderr: mine.stderr, transcript, by: 'judge' as const };
      if (signal?.aborted) return { ...result, outcome: 'stopped' };
      const last = transcript.at(-1)?.from;
      return { ...result, ...decide(mine, theirs, { first, last, unfinished: last && !lastText[last].endsWith('\n'), name: basename(judge.file), timeLimitMs }) };
    } finally {
      stopBoth();
      signal?.removeEventListener('abort', stopBoth);
    }
  });
}

interface Course {
  /** Who ended first. */
  first?: Side;
  /** Who spoke last. */
  last?: Side;
  /** The last line had no line break. */
  unfinished?: boolean;
  name: string;
  timeLimitMs: number;
}

/** Puts the two endings together. Exported for the tests. */
export function decide(mine: Finished, theirs: Finished, { first, last, unfinished, name, timeLimitMs }: Course): Omit<Verdict, 'by'> & { exit?: string } {
  if (mine.ended === 'overflow') return { outcome: 'too-much-output' };
  if (mine.ended === 'timeout') {
    if (first === 'judge') return { outcome: 'timeout', note: 'The judge had ended, but your solution kept running.' };
    if (!last) return { outcome: 'timeout', note: 'Neither your solution nor the judge printed anything.' };
    const [silent, speaker] = last === 'judge' ? ['Your solution', 'the judge'] : ['The judge', 'your solution'];
    const hint = unfinished ? 'The last line has no line break.' : last === 'judge' ? 'It may not flush its output.' : '';
    return { outcome: 'timeout', note: `${silent} did not answer ${speaker}. ${hint}`.trim() };
  }

  const crashed = mine.ended === 'exit' && mine.code !== 0;
  const crash = { outcome: 'crashed' as const, exit: exitOf(mine) };
  // The judge can only stumble over a solution that died, so that comes first.
  if (crashed && first === 'solution') return crash;

  const early = first === 'solution' ? 'Your solution ended before the judge did.' : undefined;
  const broken = theirs.ended === 'aborted' ? undefined : brokenHelper(theirs);
  if (broken) return { outcome: 'judge-failed', note: [`${name} ${broken}.`, early].filter(Boolean).join(' '), message: words(theirs) };
  if (theirs.code !== 0) {
    // Ending right after the last answer is normal. Ending when it was the solution's turn is not.
    return { outcome: 'wrong', note: last === 'solution' ? undefined : early, message: theirs.stderr.trim() || `Exit code ${theirs.code}` };
  }
  if (crashed) return { ...crash, note: 'The judge had already accepted the answer.' };
  return { outcome: mine.ms > timeLimitMs ? 'timeout' : 'passed' };
}
