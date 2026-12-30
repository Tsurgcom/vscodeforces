import { availableParallelism } from 'node:os';
import { basename } from 'node:path';
import { sameOutput } from './checker';
import { HelperError } from './helpers';
import { HELPER_LIMIT, type Program, brokenHelper, check } from './judging';
import type { TestCase, TestResult } from './model';
import { execute } from './runner';

/**
 * Random tests until one fails. Starting processes takes most of the time, so
 * many tests run at once. That can slow a solution past its time limit, which
 * is why a time limit only counts when the test also exceeds it alone.
 */

const WORKERS = Math.max(1, Math.min(8, availableParallelism() >> 1));
/** So many equal tests in a row are no coincidence. */
const SAME = 30;

export interface StressOptions {
  generator: Program;
  /** The slow solution that knows the answers. A judge needs none. */
  brute?: Program;
  /** Says what is wrong with a test, if anything is known to be. */
  complain?: (input: string) => string | undefined;
  solve: (test: Pick<TestCase, 'input' | 'expected'>, signal: AbortSignal) => Promise<TestResult>;
  cwd: string;
  signal: AbortSignal;
  /** Tests passed so far. */
  onCount: (count: number) => void;
  workers?: number;
}

export interface Find {
  /** Also the argument that makes the generator print this test again. */
  seed: number;
  input: string;
  expected: string;
  result: TestResult;
}

interface Progress {
  /** Numbers, because a test may run again after a false alarm. */
  passed: Set<number>;
  first?: string;
  varied: boolean;
}

/** The failing test with the lowest number, or nothing when it was stopped before there was one. */
export async function stress(options: StressOptions): Promise<Find | undefined> {
  const { signal, solve } = options;
  let workers = options.workers ?? WORKERS;
  const progress: Progress = { passed: new Set(), varied: false };
  for (let seed = 1; !signal.aborted; ) {
    const find = await sweep(options, workers, seed, progress);
    if (!find || signal.aborted) return undefined;
    if (find.result.outcome !== 'timeout') return find;
    const alone = await solve(find, signal);
    if (alone.outcome === 'stopped') return undefined;
    if (alone.outcome !== 'passed') return { ...find, result: alone };
    // The other runs slowed it down. Fewer of them make that less likely.
    workers = Math.max(1, workers >> 1);
    progress.passed.add(find.seed);
    options.onCount(progress.passed.size);
    seed = find.seed + 1;
  }
  return undefined;
}

export interface Sample extends Pick<TestCase, 'input' | 'expected'> {
  name: string;
}

/** Makes sure that the slow solution gets the samples right. If it does not, it would only find mistakes that are none. */
export async function checkBrute(brute: Program, samples: Sample[], { checker, real, cwd, signal }: { checker?: Program; real?: number; cwd: string; signal: AbortSignal }): Promise<void> {
  const name = basename(brute.file);
  for (const { name: sample, input, expected } of samples) {
    const result = await execute(brute.command, { cwd, input, timeoutMs: HELPER_LIMIT, signal });
    if (result.ended === 'aborted') return;
    // It may be too slow for a large sample, and still be of use for small tests.
    if (result.ended === 'timeout') continue;
    const broken = brokenHelper(result) ?? (result.code !== 0 ? `ended with exit code ${result.code}` : !result.stdout.trim() ? 'printed nothing' : undefined);
    if (broken) throw new HelperError(`${name} ${broken} on ${sample}`, result.stderr.trim(), input, brute.file);
    const isRight = checker ? (await check(checker, { input, expected }, result.stdout, cwd, signal)).outcome !== 'wrong' : sameOutput(expected, result.stdout, real);
    if (isRight) continue;
    const advice = checker ? undefined : 'If there can be several right answers, create a checker from the menu of this view.';
    throw new HelperError(`${name} gets ${sample} wrong`, `It printed:\n${result.stdout.slice(0, 2000).trimEnd()}\n\nExpected:\n${expected.slice(0, 2000).trimEnd()}`, undefined, brute.file, advice);
  }
}

/** Runs tests side by side from a seed on. When one fails, the ones before it still finish. */
async function sweep(
  { generator, brute, complain, solve, cwd, signal, onCount }: StressOptions,
  workers: number,
  from: number,
  progress: Progress,
): Promise<Find | undefined> {
  const running = new Map<number, AbortController>();
  let next = from;
  let end: { seed: number; find?: Find; error?: unknown } | undefined;
  const finish = (seed: number, outcome: { find?: Find; error?: unknown }) => {
    if (end && end.seed < seed) return;
    end = { seed, ...outcome };
    for (const [other, stop] of running) if (other > seed) stop.abort();
  };
  const stopAll = () => running.forEach(stop => stop.abort());
  signal.addEventListener('abort', stopAll);

  const one = async (seed: number, stop: AbortSignal) => {
    const input = await output(generator, [String(seed)], '', seed, cwd, stop);
    if (input === undefined) return;
    progress.first ??= input;
    progress.varied ||= input !== progress.first;
    if (!progress.varied && seed >= SAME) {
      throw new HelperError(`${basename(generator.file)} prints the same test every time`, 'Use its argument as the random seed.', input, generator.file);
    }
    const complaint = complain?.(input);
    if (complaint) throw new HelperError(`${basename(generator.file)} prints a test that this problem does not allow`, complaint, input, generator.file);
    const expected = brute ? await output(brute, [], input, seed, cwd, stop) : '';
    if (expected === undefined) return;
    const result = await solve({ input, expected }, stop);
    if (stop.aborted || result.outcome === 'stopped') return;
    if (result.outcome === 'checker-failed' || result.outcome === 'judge-failed') {
      throw new HelperError(`${result.outcome === 'judge-failed' ? 'The judge' : 'The checker'} failed on random test ${seed}`, [result.note, result.message].filter(Boolean).join('\n\n'), input);
    }
    if (result.outcome !== 'passed') return finish(seed, { find: { seed, input, expected, result } });
    progress.passed.add(seed);
    onCount(progress.passed.size);
  };
  const worker = async () => {
    while (!end && !signal.aborted) {
      const seed = next++;
      const stop = new AbortController();
      running.set(seed, stop);
      try {
        await one(seed, stop.signal);
      } catch (error) {
        if (!stop.signal.aborted) finish(seed, { error });
      } finally {
        running.delete(seed);
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: workers }, worker));
  } finally {
    signal.removeEventListener('abort', stopAll);
  }
  if (end?.error && !signal.aborted) throw end.error;
  return end?.find;
}

/** What a helper prints for a test. Nothing when it was stopped. */
async function output(program: Program, args: string[], input: string, seed: number, cwd: string, signal: AbortSignal): Promise<string | undefined> {
  const result = await execute([...program.command, ...args], { cwd, input, timeoutMs: HELPER_LIMIT, signal });
  if (result.ended === 'aborted') return undefined;
  const text = result.stdout.replaceAll('\r\n', '\n');
  const problem = brokenHelper(result) ?? (result.code !== 0 ? `ended with exit code ${result.code}` : !text.trim() ? 'printed nothing' : undefined);
  if (problem) throw new HelperError(`${basename(program.file)} ${problem} on random test ${seed}`, result.stderr.trim(), input || undefined, program.file, input ? 'Look at the input as well. The generator may print something that the problem does not allow.' : undefined);
  return text;
}
