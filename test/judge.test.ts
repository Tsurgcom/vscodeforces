import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { helperTemplate } from '../src/helper-templates';
import { HelperError, findHelpers, helperPath, parseHelper } from '../src/helpers';
import { type Program, check, interact } from '../src/judging';
import { builtinLanguages, fillTemplate, isInstalled, toolOf } from '../src/languages';
import type { TestCase } from '../src/model';
import { build, execute, runTest } from '../src/runner';
import { type Shape, misfit } from '../src/shape';
import { Store } from '../src/store';
import { type StressOptions, checkBrute, stress } from '../src/stress';

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'judge-'))));
after(() => rm(folder, { recursive: true, force: true }));

const python = builtinLanguages.python.run[0];
const program = async (name: string, text: string): Promise<Program> => {
  const file = join(folder, name);
  await writeFile(file, text);
  return { file, command: [python, file] };
};
const sample = (input: string, expected = '') => ({ input, expected });

// Files

test('helper files are named after the solution', () => {
  assert.deepEqual(parseHelper('2301/C.gen.py'), { stem: '2301/C', role: 'gen' });
  assert.deepEqual(parseHelper('a.b.checker.cpp'), { stem: 'a.b', role: 'checker' });
  for (const name of ['2301/C.cpp', 'C.md', 'gen.py', '.gen.py', 'C.gen/x.py', 'C.generator.py']) assert.equal(parseHelper(name), undefined, name);
  assert.equal(helperPath('2301/C.cpp', 'brute', '.py'), '2301/C.brute.py');
});

test('helpers are found beside the solution, in configured languages only', async () => {
  const root = join(folder, 'find');
  await mkdir(root);
  for (const name of ['C.cpp', 'C.gen.py', 'C.brute.exe', 'C.checker.md', 'CC.judge.py', 'C.judge.rs']) await writeFile(join(root, name), '');
  const found = await findHelpers(join(root, 'C.cpp'), Object.values(builtinLanguages));
  assert.deepEqual(found, { gen: join(root, 'C.gen.py'), judge: join(root, 'C.judge.rs') });
  assert.deepEqual(await findHelpers(join(root, 'none', 'C.cpp'), Object.values(builtinLanguages)), {});
});

test('a helper belongs to its problem without being its solution', async () => {
  const root = join(folder, 'store');
  await mkdir(root);
  const store = await Store.open(root);
  const add = (id: string, source: string) => store.save({ id, contestId: 1, index: id.slice(1), name: id, tests: [], source });
  await add('1A', '1/A.cpp');
  assert.equal(store.findByFile(join(root, '1', 'A.checker.py'))?.id, '1A');
  assert.equal(store.roleOf(join(root, '1', 'A.checker.py')), 'checker');
  for (const name of ['A.cpp', 'A.py', 'A.md', 'B.gen.py']) assert.equal(store.roleOf(join(root, '1', name)), undefined, name);

  // No solution may take the name of a helper, and no helper that of a solution.
  assert.equal(store.freeSource('1/A.gen.cpp', '1B'), '1/A.gen-1B.cpp');
  await add('1C', '1/X.brute.cpp');
  assert.equal(store.roleOf(join(root, '1', 'X.brute.cpp')), undefined, 'it is the solution of 1C');
  assert.equal(store.freeSource('1/X.cpp', '1D'), '1/X-1D.cpp');
  assert.equal(store.freeSource('1/Y.cpp', '1D'), '1/Y.cpp');
});

// Checkers

const judgeOutput = async (name: string, source: string, output: string, expected = '') => check(await program(name, source), sample('5', expected), output, folder);

test('a checker gets input, output and answer, and its exit code decides', async () => {
  const source = `import sys
a, b, c = (open(p).read().strip() for p in sys.argv[1:4])
if a != "5" or c != "ans": sys.exit(9)
if b != "good": print("bad output", b, file=sys.stderr); sys.exit(int(b))
`;
  assert.deepEqual(await judgeOutput('ok.py', source, 'good', 'ans'), { outcome: 'passed', by: 'checker' });
  for (const code of ['1', '2']) {
    assert.deepEqual(await judgeOutput('ok.py', source, code, 'ans'), { outcome: 'wrong', by: 'checker', message: `bad output ${code}` });
  }
  assert.equal((await judgeOutput('quiet.py', 'import sys; print("said on stdout"); sys.exit(1)', '')).message, 'said on stdout');
});

test('a checker that breaks is never a wrong answer', async () => {
  const broken = {
    exception: 'x = [][0]',
    syntax: 'if:',
    testlibFail: 'import sys; print("FAIL no answer", file=sys.stderr); sys.exit(3)',
    // There are no signals on Windows. Elsewhere, faulthandler would undo the limit that keeps the desktop from reporting the crash.
    signal: process.platform === 'win32' ? 'import faulthandler; faulthandler._sigsegv()' : 'import os, signal; os.kill(os.getpid(), signal.SIGSEGV)',
  };
  for (const [name, source] of Object.entries(broken)) {
    const result = await judgeOutput(`${name}.py`, source, '1');
    assert.equal(result.outcome, 'checker-failed', name);
    assert.match(result.note!, new RegExp(`^${name}\\.py (crashed|failed)`));
  }
});

test('a run is judged by the checker, but only if it ended well', async () => {
  const solution = await program('sol.py', 'print(input()[::-1])');
  const seen: string[] = [];
  const run = (input: string) => runTest(solution.command, sample(input, 'x'), folder, 5000, undefined, undefined, async output => (seen.push(output.trim()), { outcome: 'passed', by: 'checker' }));
  assert.equal((await run('abc')).outcome, 'passed');
  assert.equal((await run('')).outcome, 'crashed');
  assert.deepEqual(seen, ['cba']);
});

// Judges

const JUDGE = `import sys
secret = int(open(sys.argv[1]).read())
for line in sys.stdin:
    kind, x = line.split()
    if kind == "!": sys.exit(0 if int(x) == secret else f"It was {secret}")
    print("<" if secret < int(x) else ">=", flush=True)
sys.exit("No answer")
`;
const SEARCH = `lo, hi = 1, 100
while lo < hi:
    mid = (lo + hi + 1) // 2
    print("?", mid, flush=True)
    if input() == "<": hi = mid - 1
    else: lo = mid
print("!", lo)
`;
/** Enough for two interpreters to start, on a slow machine too. */
const SHORT = 700;
const talk = async (solution: string, judge = JUDGE, limit = 3000, signal?: AbortSignal) =>
  interact((await program('talk.py', solution)).command, await program('talk.judge.py', judge), sample('42'), folder, limit, signal);

test('a solution and a judge talk to each other', async () => {
  const result = await talk(SEARCH);
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(result.transcript!.slice(0, 3), [
    { from: 'solution', text: '? 51\n' },
    { from: 'judge', text: '<\n' },
    { from: 'solution', text: '? 26\n' },
  ]);
  assert.equal(result.transcript!.at(-1)!.text, '! 42\n');
});

test('the judge rejects', async () => {
  const result = await talk('print("! 7")');
  assert.deepEqual([result.outcome, result.message, result.note], ['wrong', 'It was 42', undefined]);
  // It need not wait for a solution that goes on.
  const started = Date.now();
  assert.equal((await talk('import time\nprint("! 7", flush=True)\ntime.sleep(9)', JUDGE, 9000)).outcome, 'wrong');
  assert.ok(Date.now() - started < 8000);
});

test('it says who ended early', async () => {
  const silent = await talk('pass');
  assert.deepEqual([silent.outcome, silent.message, silent.note], ['wrong', 'No answer', 'Your solution ended before the judge did.']);
  const crashed = await talk('print("? 5", flush=True)\ninput()\nx = [][0]');
  assert.deepEqual([crashed.outcome, crashed.exit], ['crashed', 'exit code 1']);
  assert.match(crashed.stderr, /IndexError/);
  const after = await talk('print("! 42", flush=True)\nwhile True: input()');
  assert.deepEqual([after.outcome, after.note], ['crashed', 'The judge had already accepted the answer.']);
  const on = await talk('import time\nprint("! 42", flush=True)\ntime.sleep(9)', JUDGE, SHORT);
  assert.deepEqual([on.outcome, on.note], ['timeout', 'The judge had ended, but your solution kept running.']);
});

test('a deadlock says who was silent', async () => {
  // Python holds back what it prints to a pipe. Only input() would flush it.
  const unflushed = await talk('import sys\nread = sys.stdin.readline\nprint("? 5", flush=True)\nread()\nprint("? 6")\nread()', JUDGE, SHORT);
  assert.equal(unflushed.outcome, 'timeout');
  assert.match(unflushed.note!, /^Your solution did not answer the judge\. It may not flush/);
  const halfLine = await talk('print("? 5", end="", flush=True)\ninput()', JUDGE, SHORT);
  assert.equal(halfLine.note, 'The judge did not answer your solution. The last line has no line break.');
  assert.equal((await talk('input()', JUDGE, SHORT)).note, 'Neither your solution nor the judge printed anything.');
});

test('a judge that breaks is never a wrong answer', async () => {
  const crash = await talk(SEARCH, 'x = [][0]');
  assert.equal(crash.outcome, 'judge-failed');
  assert.match(crash.message!, /IndexError/);
  const eof = await talk('pass', 'input()');
  assert.equal(eof.outcome, 'judge-failed');
  assert.match(eof.note!, /Your solution ended before the judge did\.$/);
});

test('an interactive test can be stopped', async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  const started = Date.now();
  assert.equal((await talk('input()', JUDGE, 9000, stop.signal)).outcome, 'stopped');
  assert.ok(Date.now() - started < 2000);
});

test('floods end', async () => {
  assert.equal((await talk('while True: print("? 5" * 1000)', 'import time\ntime.sleep(5)', 4000)).outcome, 'too-much-output');
});

// Stress tests

const GEN = 'import sys; print(sys.argv[1])';
const stressing = async (over: { gen?: string; brute?: string; solve?: StressOptions['solve']; signal?: AbortSignal; workers?: number; complain?: StressOptions['complain'] }) => {
  const counts: number[] = [];
  const find = await stress({
    generator: await program('s.gen.py', over.gen ?? GEN),
    brute: await program('s.brute.py', over.brute ?? 'print(int(input()) * 2)'),
    solve: over.solve ?? (async test => ({ outcome: Number(test.input) >= 7 ? 'wrong' : 'passed', ms: 1, stdout: '', stderr: '' })),
    cwd: folder,
    signal: over.signal ?? new AbortController().signal,
    onCount: count => counts.push(count),
    workers: over.workers ?? 4,
    complain: over.complain,
  });
  return { find, counts };
};

test('the first failing test is found, whatever finishes first', async () => {
  const { find, counts } = await stressing({
    solve: async test => {
      const seed = Number(test.input);
      await new Promise(resolve => setTimeout(resolve, seed === 7 ? 200 : 0));
      return { outcome: seed >= 7 ? 'wrong' : 'passed', ms: 1, stdout: 'no', stderr: '' };
    },
  });
  assert.deepEqual([find!.seed, find!.input.trim(), find!.expected.trim(), find!.result.outcome], [7, '7', '14', 'wrong']);
  assert.equal(Math.max(...counts), 6);
});

test('a time limit only counts when the test is slow alone', async () => {
  const runs: Record<string, number> = {};
  let running = 0;
  const { find } = await stressing({
    solve: async ({ input }) => {
      const seed = Number(input);
      const again = (runs[seed] = (runs[seed] ?? 0) + 1) > 1;
      running++;
      await new Promise(resolve => setTimeout(resolve, 5));
      if (seed === 3 && again) assert.equal(running, 1, 'alone');
      running--;
      const slow = (seed === 3 && !again) || seed === 9;
      return { outcome: slow ? 'timeout' : 'passed', ms: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(find!.seed, 9);
  assert.equal(runs[3], 2);
});

test('a failing helper is named, and is not a find', async () => {
  const fails = async (over: Parameters<typeof stressing>[0], title: RegExp, output: RegExp) => {
    const error = await stressing(over).then(() => undefined, error => error);
    assert.ok(error instanceof HelperError, String(error));
    assert.match(error.message, title);
    assert.match(error.output, output);
    return error;
  };
  await fails({ gen: 'x = [][0]' }, /^s\.gen\.py crashed \(exit code 1\) on random test 1$/, /IndexError/);
  assert.equal((await fails({ brute: 'x = [][0]' }, /^s\.brute\.py crashed .* test 1$/, /IndexError/)).input, '1\n');
  await fails({ brute: 'pass' }, /^s\.brute\.py wrote nothing to stdout on random test 1$/, /^$/);
  await fails({ gen: 'print(1)' }, /^s\.gen\.py prints the same test every time$/, /seed/);
  const solve: StressOptions['solve'] = async () => ({ outcome: 'checker-failed', ms: 1, stdout: '', stderr: '', note: 'c.py crashed.', message: 'why' });
  await fails({ solve }, /^The checker failed on random test 1$/, /c\.py crashed\.\n\nwhy/);
});

test('a test that the problem does not allow is no find', async () => {
  const complain = (input: string) => (Number(input) === 4 ? 'n is 4.' : undefined);
  const error = await stressing({ complain }).then(() => undefined, error => error);
  assert.deepEqual([error.message, error.advice, error.input], ['s.gen.py prints a test that this problem does not allow', 'n is 4.', '4\n']);
});

test('the slow solution has to get the samples right', async () => {
  const samples = [{ name: 'Sample 1', input: '2\n', expected: '4\n' }, { name: 'Sample 2', input: '3\n', expected: '6\n' }];
  const { signal } = new AbortController();
  const tried = async (source: string, checker?: string) =>
    checkBrute(await program('b.brute.py', source), samples, { cwd: folder, signal, checker: checker === undefined ? undefined : await program('b.checker.py', checker) }).then(() => undefined, (error: HelperError) => error);
  assert.equal(await tried('print(int(input()) * 2)'), undefined);
  assert.equal((await tried('pass'))!.message, 'b.brute.py wrote nothing to stdout on Sample 1');
  assert.match((await tried('x = [][0]'))!.message, /^b\.brute\.py crashed \(exit code 1\) on Sample 1$/);
  const wrong = (await tried('print(int(input()) ** 2)'))!;
  assert.equal(wrong.message, 'b.brute.py gets Sample 2 wrong');
  assert.match(wrong.output, /It printed:\n9\n\nExpected:\n6$/);
  assert.equal(wrong.wantsChecker, true);
  assert.equal(await tried('print(int(input()) ** 2)', 'pass'), undefined, 'a checker may accept other answers');
});

test('a stress test runs until it is stopped', async () => {
  const stop = new AbortController();
  let solved = 0;
  const { find, counts } = await stressing({
    signal: stop.signal,
    solve: async () => {
      if (++solved === 9) stop.abort();
      return { outcome: 'passed', ms: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(find, undefined);
  assert.ok(counts.length > 5);
});

// Templates

/** With all there is: limits by later numbers, numbers below zero, a repeated line, and words. */
const FULL: Shape = {
  steps: [
    { kind: 'line', variables: [{ name: 't', low: 1, high: 100 }] },
    {
      kind: 'repeat',
      count: 't',
      tests: true,
      steps: [
        { kind: 'line', variables: [{ name: 'k', low: 2, high: 'n' }, { name: 'n', low: 2, high: 100000 }, { name: 'q', low: 1, high: 3 }] },
        { kind: 'array', name: 'a', count: 'n', low: -1000000000, high: 1000000000 },
        { kind: 'text', name: 's', low: 1, high: 'n', letters: 'a-z' },
        { kind: 'text', name: 'u', low: 1, high: 100, letters: '01' },
        { kind: 'text', name: 'v', low: 3, high: 100, letters: 'A-Z' },
        { kind: 'repeat', count: 'q', tests: false, steps: [{ kind: 'line', variables: [{ name: 'l', low: 1, high: 'r' }, { name: 'r', low: 1, high: 'n' }] }] },
      ],
    },
  ],
  rules: ['It is guaranteed that \\u is not C:\\'],
};
const GUESS: Pick<TestCase, 'input' | 'expected'> = sample('42 1\n');
for (const [key, language] of Object.entries(builtinLanguages)) {
  test(`the ${language.name} templates work`, async context => {
    if (!(await isInstalled(toolOf(language)!))) return context.skip(`${toolOf(language)} is not installed`);
    const make = async (role: 'gen' | 'checker' | 'judge', shape?: Shape) => {
      const file = join(folder, helperPath(`${key}${shape ? '-full' : ''}.x`, role, language.extension));
      await writeFile(file, fillTemplate(helperTemplate(role, language.extension, { shape })).text);
      return { file, command: (await build(language, file, join(folder, 'build'))).command };
    };
    const [gen, full, checker, judge] = await Promise.all([make('gen'), make('gen', FULL), make('checker'), make('judge')]);
    const generate = async (seed: number) => (await execute([...gen.command, String(seed)], { cwd: folder, timeoutMs: 10_000 })).stdout;
    const tests = await Promise.all([1, 2, 3, 4, 5, 6, 6].map(generate));
    for (const [i, text] of tests.entries()) {
      const [n, ...values] = text.trim().split(/\s+/).map(Number);
      assert.ok(n >= 1 && n <= Math.min(i + 1, 8) && values.length === n && values.every(v => v >= 1 && v <= 10), text);
    }
    assert.equal(tests[5], tests[6], 'the same seed, the same test');
    assert.ok(new Set(tests).size > 3);
    const fitted = await Promise.all([1, 2, 3, 9, 30, 30].map(async seed => (await execute([...full.command, String(seed)], { cwd: folder, timeoutMs: 10_000 })).stdout));
    for (const text of fitted) assert.equal(misfit(FULL.steps, text, true), undefined, text);
    assert.equal(fitted[4], fitted[5]);
    assert.notEqual(fitted[3], fitted[4]);

    // Someone may start them by hand.
    const alone = async ({ command }: Program) => execute(command, { cwd: folder, timeoutMs: 10_000 });
    for (const generator of [gen, full]) assert.deepEqual([(await alone(generator)).code, (await alone(generator)).stderr], [0, '']);
    for (const helper of [checker, judge]) {
      const { code, stderr } = await alone(helper);
      assert.equal(code, 1);
      assert.match(stderr, /^Your tests start this with [^\n]+\.\r?\n$/);
    }

    assert.equal((await check(checker, sample('', '1 2\n3'), '1 2 3\n', folder)).outcome, 'passed');
    for (const output of ['1 2', '1 2 4', '1 2 3 4', '']) assert.equal((await check(checker, sample('', '1 2\n3'), output, folder)).outcome, 'wrong', output);

    const guess = async (source: string) => interact((await program(`${key}.py`, source)).command, judge, GUESS, folder, 5000);
    const right = await guess(SEARCH);
    assert.equal(right.outcome, 'passed', JSON.stringify(right));
    assert.match((await guess('print("! 7")')).message!, /^It was 42, not 7/);
    assert.equal((await guess('print("? 7", flush=True); input()')).message, 'No answer');
  });
}

test("a slow judge does not use up the solution's time", async () => {
  const slow = `import time; time.sleep(1.1)\n${JUDGE}`;
  const polite = `import time\n${SEARCH}`;
  const result = await talk(polite, slow, 1000);
  assert.equal(result.outcome, 'passed');
  assert.ok(result.ms < 1000, String(result.ms));
  assert.equal((await talk(`import time; time.sleep(1.2)\nprint("? 1", flush=True)\ninput()\ntime.sleep(.1)\nprint("! 42")`, JUDGE, 1000)).outcome, 'timeout');
});
