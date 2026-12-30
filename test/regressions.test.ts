import katex from 'katex';
import { KATEX, forKatex } from '../webview/tex';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { type ApiContest, type ApiSubmission, describeVerdict, isStale } from '../src/api';
import { asksForReals, markOutput, sameOutput } from '../src/checker';
import { javaClasses } from '../src/java';
import { type Language, builtinLanguages, isInstalled, languageForFile, resolveLanguages } from '../src/languages';
import { type Problem, parseContestId, parseProblemRef } from '../src/model';
import { expandHome } from '../src/paths';
import { addSubmissions, emptyProgress } from '../src/progress';
import { CompileError, build, exec, runTest } from '../src/runner';
import { Store } from '../src/store';
import { findLimits } from '../webview/limits';

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'studio-'))));
after(() => rm(folder, { recursive: true, force: true }));

const [python] = builtinLanguages.python.run;
const cpp = { ...builtinLanguages.cpp, compile: ['g++', '-O1', '-o', '${out}', '${file}'] };
const file = async (name: string, text: string) => {
  const path = join(folder, name);
  await writeFile(path, text);
  return path;
};
const solve = async (language: Language, path: string, input = '', limit = 5000) =>
  runTest((await build(language, path, join(folder, 'build'))).command, { input, expected: '' }, folder, limit);

test('a second build of the same file survives the first being stopped', async t => {
  if (!(await isInstalled('g++'))) return t.skip('g++ is not installed');
  const path = await file('twice.cpp', '#include <iostream>\nint main() { std::cout << 7; }');
  const root = join(folder, 'twice');
  const stop = new AbortController();
  const first = build(cpp, path, root, stop.signal).catch(error => error);
  setTimeout(() => stop.abort(), 50);
  const others = await Promise.all([build(cpp, path, root), build(cpp, path, root)]);
  assert.ok((await first) instanceof CompileError);
  for (const { command } of others) assert.equal((await exec(command, { cwd: folder, timeoutMs: 5000 })).stdout, '7');
  assert.equal((await readdir(root)).length, 1, 'nothing left behind');
});

test('a changed header means a new build, and old builds go away', async t => {
  if (!(await isInstalled('g++'))) return t.skip('g++ is not installed');
  const path = await file('main.cpp', '#include "lib.h"\n#include <iostream>\nint main() { std::cout << value; }');
  await file('lib.h', 'const int value = 1;');
  assert.equal((await solve(cpp, path)).stdout, '1');
  await file('lib.h', 'const int value = 2;');
  assert.equal((await solve(cpp, path)).stdout, '2');
  assert.equal((await readdir(join(folder, 'build'))).length, 1);
});

test('deep recursion works', async t => {
  if (!(await isInstalled('g++'))) return t.skip('g++ is not installed');
  const path = await file('deep.cpp', '#include <cstdio>\nint f(int n) { volatile char pad[100]; pad[0] = 1; return n ? f(n - 1) + pad[0] : 0; }\nint main() { printf("%d", f(1000000)); }');
  assert.equal((await solve(builtinLanguages.cpp, path)).stdout, '1000000');
});

test('a child that keeps the output open does not hold up a stop', async () => {
  const script = await file('stay.py', 'import subprocess, sys, time\nsubprocess.Popen([sys.executable, "-c", "import time; time.sleep(8)"], start_new_session=True)\ntime.sleep(8)\n');
  const started = Date.now();
  assert.equal((await exec([python, script], { cwd: folder, timeoutMs: 300 })).ended, 'timeout');
  assert.ok(Date.now() - started < 3000);
});

test('java classes', () => {
  const main = 'public static void main(String[] args) { if (true) { } }';
  assert.deepEqual(javaClasses(`public class Main { ${main} }`), { main: 'Main', file: 'Main' });
  assert.deepEqual(javaClasses(`class Pair { int a; } class Solution { ${main} }`), { main: 'Solution', file: 'Solution' });
  assert.deepEqual(javaClasses(`// class Wrong {\npublic final class C { String s = "class X {"; static class In { } ${main} } class After { }`), { main: 'C', file: 'C' });
  assert.deepEqual(javaClasses(`class Runner { ${main} } public class Shown { }`), { main: 'Runner', file: 'Shown' });
});

test('java solutions run whatever their class is called', async t => {
  if (!(await isInstalled('javac'))) return t.skip('javac is not installed');
  const body = 'public static void main(String[] a) { System.out.print(5); }';
  assert.equal((await solve(builtinLanguages.java as typeof cpp, await file('A.java', `public class Main { ${body} }`))).stdout, '5');
  await assert.rejects(build(builtinLanguages.java, await file('B.java', 'public class Main { int x = y; }'), join(folder, 'build')), /^\S*\s*B\.java:1/);
});

test('languages are found on the submit menu and by extension', () => {
  const menu = ['GNU G++17 7.3.0', 'GNU G++20 13.2 (64 bit, winlibs)', 'GNU G++23 14.2 (64 bit, msys2)', 'Clang++20 Diagnostics'];
  const pick = (options: string[]) => builtinLanguages.cpp.submitAs.map(p => options.find(o => new RegExp(p, 'i').test(o))).find(Boolean);
  assert.equal(pick(menu), menu[2]);
  assert.equal(pick([menu[3], menu[1]]), menu[1]);
  const languages = resolveLanguages({ pypy: { extension: '.py', run: ['pypy3', '${file}'] } });
  assert.equal(languageForFile(languages, 'A.py', 'python'), languages.python);
  assert.equal(languageForFile(languages, 'A.py', 'pypy'), languages.pypy);
  assert.equal(languageForFile(languages, 'A.rs', 'pypy'), languages.rust);
});

test('real answers', () => {
  assert.ok(!sameOutput('5', '5.0'), 'a whole number was asked for');
  assert.ok(sameOutput('0', '0.0000000000', 1e-6));
  assert.ok(!sameOutput('5', '6', 1e-6));
  assert.equal(asksForReals('an absolute value'), undefined);
  const wrong = (expected: string, actual: string) => markOutput(expected, actual).flat().filter(p => p.wrong).map(p => p.text);
  assert.deepEqual(wrong('1 2 3', '1\n2\n4'), ['4']);
  assert.deepEqual(wrong('1\n2', '\n1\n2'), []);
});

test('real answers are as exact as the statement wants them', () => {
  const asks = (text: string) => asksForReals(`Your answer is considered correct if its absolute or relative error ${text}`);
  assert.equal(asks('does not exceed 10^-6.'), 1e-6);
  assert.equal(asks('does not exceed $$$10^{-9}$$$. Formally, let your answer be $$$a$$$'), 1e-9);
  assert.equal(asks('won\'t exceed <span class="tex-span">10<sup class="upper-index"> - 4</sup></span>.'), 1e-4);
  assert.equal(asks('is at most 1e-7'), 1e-7);
  assert.equal(asks('is small'), 1e-6);
  // What `cout` prints without being told how many digits.
  assert.ok(!sameOutput('0.333333333333', '0.333333', 1e-9));
  assert.ok(sameOutput('0.333333333333', '0.3333333334', 1e-9));
  assert.ok(sameOutput('0.33333', '0.33335', 1e-4));
  // A sample may show fewer digits than are asked for.
  assert.ok(sameOutput('0.333333', '0.333333333333', 1e-9));
  assert.ok(!sameOutput('0.5', '0.54', 1e-9));
});

test('verdicts that change later', () => {
  const resolve = (contestId: number, index: string) => `${contestId}${index}`;
  const send = (id: number, verdict: string): ApiSubmission =>
    ({ id, verdict, creationTimeSeconds: id, problem: { contestId: 4, index: 'A', name: 'x', tags: [] } }) as unknown as ApiSubmission;
  const progress = emptyProgress('me');
  addSubmissions(progress, [send(102, 'OK')], resolve);
  assert.equal(progress.problems['4A'].solved, 102);
  addSubmissions(progress, [send(102, 'CHALLENGED')], resolve);
  assert.equal(progress.problems['4A'].solved, undefined, 'hacked');
  addSubmissions(progress, [send(104, 'WRONG_ANSWER'), send(103, 'TESTING')], resolve);
  addSubmissions(progress, [send(103, 'OK')], resolve);
  assert.equal(progress.problems['4A'].solved, 103, 'judged after a newer one');
  assert.equal(progress.problems['4A'].tries, 1);
  assert.equal(describeVerdict({ ...send(1, 'OK'), testset: 'PRETESTS' }).text, 'Pretests passed');
  assert.equal(describeVerdict(send(1, 'SUBMITTED')).final, false);
});

test('contest lists go stale', () => {
  const minute = 60_000;
  const round = { id: 1, name: '', phase: 'BEFORE', startTimeSeconds: 10 * 60, durationSeconds: 7200 } as ApiContest;
  assert.ok(!isStale([round], 0, 5 * minute));
  assert.ok(isStale([round], 0, 11 * minute), 'started since');
  assert.ok(!isStale([round], 11 * minute, 13 * minute));
  assert.ok(isStale([], 0, 31 * minute));
});

test('unusual problem addresses', () => {
  const id = (text: string) => { const ref = parseProblemRef(text); return ref && `${ref.contestId}/${ref.index}`; };
  assert.equal(id('https://codeforces.com/contest/921/problem/01'), '921/01');
  assert.equal(id('1331/0'), '1331/0');
  assert.equal(id('2301'), undefined);
  assert.equal(parseContestId('https://codeforces.com/contests/2301'), 2301);
  assert.equal(expandHome('codeforces'), join(homedir(), 'codeforces'));
});

const problem = (id: string, more: Partial<Problem> = {}): Problem => ({ id, contestId: parseInt(id, 10), index: 'A', name: id, tests: [], ...more });

test('starting a problem keeps the notes that are there', async () => {
  const store = await Store.open(join(folder, 'notes'));
  await mkdir(join(store.root, '4'), { recursive: true });
  await writeFile(join(store.root, '4', 'A.problem'), 'https://codeforces.com/problemset/problem/4/A\nfrom the file\n');
  const known = problem('4A', { notes: 'taken before' });
  await store.save(known);
  await store.start(known, '4/A.py');
  assert.equal(await readFile(join(store.root, '4', 'A.problem'), 'utf8'), '---\nurl: https://codeforces.com/problemset/problem/4/A\n---\n\nfrom the file\n\ntaken before\n');
  await store.reload();
  assert.equal(store.get('4A')!.notes, 'from the file\n\ntaken before\n');
});

test('two problems never share a file', async () => {
  const store = await Store.open(join(folder, 'shared'));
  await store.save(problem('1A', { source: 'A.py' }));
  assert.equal(store.freeSource('a.cpp', '2A'), 'a-2A.cpp');
  assert.equal(store.freeSource('A.cpp', '1A'), 'A.cpp');
});

test('a reload does not undo a change made meanwhile', async () => {
  const store = await Store.open(join(folder, 'race'));
  for (let i = 0; i < 20; i++) {
    const known = store.get('4A') ?? problem('4A');
    known.tests = [{ id: 'a', input: '', expected: '', sample: false }];
    await store.save(known);
    const reloading = store.reload();
    known.tests = [];
    await store.save(known);
    await reloading;
    assert.equal(store.get('4A')!.tests.length, 0);
  }
});

test('solutions are recognised through a linked folder', async () => {
  await mkdir(join(folder, 'real', '4'), { recursive: true });
  // A junction needs no special rights on Windows. Elsewhere this is a link like any other.
  await symlink(join(folder, 'real'), join(folder, 'link'), 'junction');
  const store = await Store.open(join(folder, 'link'));
  await store.save(problem('4A', { source: '4/A.py' }));
  assert.equal(store.findByFile(join(await realpath(join(folder, 'real')), '4', 'A.py'))?.id, '4A');
  assert.equal(store.findByFile(join(folder, 'link', '4', 'A.py'))?.id, '4A');
});

test('limits in less common wordings', () => {
  const read = (...parts: string[]) => findLimits([parts.map((part, i) => (i % 2 ? { tex: part } : { text: part }))]);
  assert.equal(read('It is guaranteed that the sum of ', 'n', ' and ', 'm', ' over all test cases does not exceed ', '10^5', '.').length, 2);
  assert.equal(read('The sum of ', 'n', ' over all test cases is at most ', '10^5', '.')[0].total, true);
  assert.equal(read('The sum of ', 'k_i', ' does not exceed ', '10^5', '.')[0].total, false);
  assert.equal(read('If ', 't_i > 0', ', then a person enters.').length, 0);
});

test('links inside formulas are links, and only to the web', () => {
  const html = (tex: string) => katex.renderToString(forKatex(tex), KATEX);
  const link = html(String.raw`\href{https://en.wikipedia.org/wiki/Rank_(linear_algebra)}{\text{ranks}}`);
  assert.match(link, /<a href="https:\/\/en\.wikipedia\.org\/wiki\/Rank_\(linear_algebra\)"/);
  assert.doesNotMatch(link, /#cc0000/);
  assert.doesNotMatch(html(String.raw`\href{javascript:alert(1)}{x}`), /<a /);
});

test('a program is timed until it ends, and takes what it started along', { skip: process.platform === 'win32' && 'Windows has no process groups: what outlives its parent cannot be found' }, async () => {
  const result = await runTest(['sh', '-c', 'sleep 47.11 & echo 1'], { input: '', expected: '1' }, folder, 900);
  assert.equal(result.outcome, 'passed');
  assert.ok(result.ms < 500, String(result.ms));
  const left = await exec(['sh', '-c', 'ps -eo args | grep -c "^sleep 47[.]11"'], { cwd: folder, timeoutMs: 5000 });
  assert.equal(left.stdout.trim(), '0');
});

test('a program that ends well leaves nothing running', { skip: process.platform === 'win32' && 'Windows has no process groups' }, async () => {
  const result = await runTest(['sh', '-c', 'sleep 48.12 <&- >&- 2>&- & echo 1'], { input: '', expected: '1' }, folder, 900);
  assert.equal(result.outcome, 'passed');
  const left = await exec(['sh', '-c', 'ps -eo args | grep -c "^sleep 48[.]12"'], { cwd: folder, timeoutMs: 5000 });
  assert.equal(left.stdout.trim(), '0');
});

test('code saved during a compile is not taken for the code before it', { skip: process.platform === 'win32' && 'needs a shell' }, async t => {
  if (!(await isInstalled('g++'))) return t.skip('g++ is not installed');
  const code = (n: number) => `#include <cstdio>\nint main() { puts("${n}"); }\n`;
  const path = await file('saved.cpp', code(1));
  const root = join(folder, 'saved-builds');
  const slow = { ...cpp, compile: ['sh', '-c', 'sleep 0.3; g++ -o "$0" "$1"', '${out}', '${file}'] };
  const first = build(slow, path, root);
  setTimeout(() => void file('saved.cpp', code(2)), 100);
  await first;
  await file('saved.cpp', code(1));
  const { command } = await build(slow, path, root);
  assert.equal((await exec(command, { cwd: folder, timeoutMs: 5000 })).stdout, '1\n');
});

test('another file that changed is compiled again', async t => {
  if (!(await isInstalled('rustc'))) return t.skip('rustc is not installed');
  const path = await file('uses.rs', 'mod help;\nfn main() { println!("{}", help::x()); }\n');
  for (const x of [1, 2]) {
    await file('help.rs', `pub fn x() -> i32 { ${x} }\n`);
    assert.equal((await solve(builtinLanguages.rust, path)).stdout, `${x}\n`);
  }
});

test('a build in use is not old', async t => {
  if (!(await isInstalled('g++'))) return t.skip('g++ is not installed');
  const root = join(folder, 'old-builds');
  const path = await file('kept.cpp', 'int main() {}\n');
  await build(cpp, path, root);
  const [name] = await readdir(root);
  const long = new Date(Date.now() - 31 * 24 * 3600_000);
  await utimes(join(root, name), long, long);
  await build(cpp, path, root);
  await build(cpp, await file('checker.cpp', 'int main() { return 0; }\n'), root);
  assert.ok(await stat(join(root, name)));
});
