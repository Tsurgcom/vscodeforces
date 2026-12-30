import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { describeVerdict } from '../src/api';
import { markOutput, sameOutput } from '../src/checker';
import { inspectFolder, shorten } from '../src/paths';
import { builtinLanguages, isInstalled, languageForFile, resolveLanguages, toolOf } from '../src/languages';
import { type Problem, parseContestId, parseProblemRef } from '../src/model';
import { CompileError, build, exec, exitOf, runTest } from '../src/runner';
import { Store, sourceFor } from '../src/store';

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'studio-'))));
after(() => rm(folder, { recursive: true, force: true }));

test('problem addresses', () => {
  const cases: [string, string | undefined][] = [
    ['4A', '4A'],
    ['1521 e2', '1521E2'],
    ['4/A', '4A'],
    ['https://codeforces.com/contest/2301/problem/F', '2301F'],
    ['https://codeforces.com/problemset/problem/4/A?locale=en', '4A'],
    ['https://codeforces.com/gym/100092/problem/B', '100092B'],
    ['https://codeforces.com/group/abc123/contest/300/problem/C1#x', '300C1'],
    ['https://codeforces.com/contest/2301', undefined],
    ['https://atcoder.jp/contests/abc300/tasks/abc300_a', undefined],
    ['../../etc', undefined],
  ];
  for (const [text, id] of cases) {
    const ref = parseProblemRef(text);
    assert.equal(ref && `${ref.contestId}${ref.index}`, id, text);
  }
  assert.equal(parseContestId('https://codeforces.com/contest/2301/problems'), 2301);
  assert.equal(parseContestId('2301'), 2301);
  assert.equal(parseContestId('nope'), undefined);
});

test('checker', () => {
  assert.ok(sameOutput('1 2\n3\n', '1  2 3'));
  assert.ok(sameOutput('YES\nNo', 'yes\nNO'));
  assert.ok(sameOutput('0.333333', '0.3333334'));
  assert.ok(sameOutput('2.0', '2'));
  assert.ok(!sameOutput('0.33', '0.34'));
  assert.ok(!sameOutput('10000000', '10000001'), 'integers must match exactly');
  assert.ok(!sameOutput('1 2', '1 2 3'));
  assert.ok(!sameOutput('1 2', '1'));
  assert.ok(!sameOutput('Abc', 'abc'));
  assert.deepEqual(
    markOutput('1 2\n3', '1 5\n3 4').map(line => line.filter(piece => piece.wrong).map(piece => piece.text)),
    [['5'], ['4']],
  );
});

test('verdicts', () => {
  const base = { id: 1, creationTimeSeconds: 0, problem: { index: 'A', name: '', tags: [] }, programmingLanguage: '', passedTestCount: 4, timeConsumedMillis: 0, memoryConsumedBytes: 0 };
  assert.deepEqual(describeVerdict(base), { final: false, accepted: false, text: 'In queue' });
  assert.equal(describeVerdict({ ...base, verdict: 'TESTING' }).text, 'Running on test 5');
  assert.equal(describeVerdict({ ...base, verdict: 'WRONG_ANSWER' }).text, 'Wrong answer on test 5');
  assert.equal(describeVerdict({ ...base, verdict: 'COMPILATION_ERROR' }).text, 'Compilation error');
  assert.ok(describeVerdict({ ...base, verdict: 'OK' }).accepted);
});

test('solution paths stay inside the folder', () => {
  const problem = { id: '4A', contestId: 4, index: 'A', name: '../Wäter: "Melon"!', tests: [] };
  assert.equal(sourceFor('${contest}/${index}', problem, '.cpp'), '4/A.cpp');
  assert.equal(sourceFor('${rating}/${contest}${index}-${slug}', problem, '.py'), 'unrated/4A-water-melon.py');
  assert.equal(sourceFor('../../${index}', problem, '.cpp'), 'A.cpp');
  assert.equal(sourceFor('', problem, '.cpp'), '4A.cpp');
  const named = (contestName?: string) => sourceFor('${contest} ${contestName}/${index}', { ...problem, contestName }, '.py');
  assert.equal(named('Codeforces Round 1120 (Div. 1)'), '4 Codeforces Round 1120 (Div. 1)/A.py');
  assert.equal(named('a/b: "$&" ../..'), '4 a b $&/A.py');
  assert.equal(named(), '4/A.py');
  // Names that Windows keeps for devices.
  assert.equal(sourceFor('${slug}/${index}', { ...problem, name: 'Con' }, '.py'), 'con_/A.py');
  assert.equal(sourceFor('AUX.old/LPT1', problem, '.py'), 'AUX_.old/LPT1_.py');
  assert.equal(sourceFor('${slug}', { ...problem, name: 'Console' }, '.py'), 'console.py');
});

test('store keeps own tests across imports and reloads', async () => {
  const root = join(folder, 'store');
  const store = await Store.open(root);
  const imported = { url: '', name: 'A. Watermelon', timeLimitMs: 1000, statement: '<p>hi</p>', tests: [{ input: '8\n', expected: 'YES\n' }] };
  const problem = await store.merge({ contestId: 4, index: 'A' }, imported);
  problem.source = '4/A.cpp';
  problem.tests.push({ id: 'mine', input: '3', expected: 'NO', sample: false });
  await store.save(problem);
  await store.merge({ contestId: 4, index: 'A' }, imported);

  await mkdir(join(root, '.codeforces', 'tests', '5'));
  await writeFile(join(root, '.codeforces', 'tests', '5', 'B.json'), '{ damaged');
  const again = await Store.open(root);
  assert.equal(again.all().length, 1);
  const loaded = again.findByFile(join(root, '4', 'A.cpp'))!;
  assert.equal(loaded.name, 'Watermelon');
  assert.deepEqual(loaded.tests.map(t => t.expected), ['YES\n', 'NO']);
  assert.equal(await again.statement('4A'), '<p>hi</p>');
  assert.equal(again.findByFile(join(folder, 'elsewhere', 'A.cpp')), undefined);

  for (const index of ['B', 'A10', 'A2']) await again.merge({ contestId: 4, index }, imported);
  assert.deepEqual(again.round(4).map(p => p.index).sort(), ['A', 'A10', 'A2', 'B']);
  await again.remove('4A');
  assert.equal(await again.statement('4A'), undefined);
  assert.equal((await Store.open(root)).all().length, 3);
});

test('notes live in the file of the question', async () => {
  const root = join(folder, 'notes');
  const store = await Store.open(root);
  const problem: Problem = { id: '4A', contestId: 4, index: 'A', name: 'Watermelon', tests: [], source: '4/A.py' };
  const address = '---\nurl: https://codeforces.com/contest/4/problem/A\n---\n';
  await store.save(problem);
  await store.saveNotes(problem, 'even and above two');
  const file = join(root, '4', 'A. Watermelon.problem');
  assert.equal(await readFile(file, 'utf8'), `${address}\neven and above two\n`);

  await writeFile(file, `${address}edited as a file\n\nsee https://codeforces.com/contest/5/problem/B`);
  await store.save(problem);
  await store.reload();
  assert.equal(store.get('4A'), problem, 'the same object, so nothing on screen goes stale');
  assert.equal(problem.notes, 'edited as a file\n\nsee https://codeforces.com/contest/5/problem/B\n');
  for (const name of ['A.rs', 'A.py']) assert.equal(store.findByFile(join(root, '4', name)), problem, name);
  assert.equal(store.findByFile(join(root, '4', 'B.py')), undefined);

  await store.saveNotes(problem, '  \n');
  assert.equal(await readFile(file, 'utf8'), address);
  await writeFile(file, 'someone removed the address');
  await store.saveNotes(problem, (await store.findQuestion(problem))!.notes);
  assert.equal(await readFile(file, 'utf8'), `${address}\nsomeone removed the address\n`);
});

test('starting a problem moves it out of the reading store', async () => {
  const read = await Store.open(join(folder, 'read'));
  const own = await Store.open(join(folder, 'own'));
  const problem = await read.merge({ contestId: 4, index: 'A' }, { url: '', name: 'A. Watermelon', statement: '<p>hi</p>', tests: [{ input: '8', expected: 'YES' }] });
  await own.adopt(problem, read);
  assert.equal(own.get('4A')?.tests.length, 1);
  assert.equal(await own.statement('4A'), '<p>hi</p>');
  assert.equal(read.get('4A'), undefined);
  assert.equal(await read.statement('4A'), undefined);
});

test('folders in use for something else are recognised', async () => {
  const project = join(folder, 'project');
  assert.equal(await inspectFolder(project), 'missing');
  await mkdir(project);
  assert.equal(await inspectFolder(project), 'empty');
  await writeFile(join(project, 'package.json'), '{}');
  assert.equal(await inspectFolder(project), 'other');
  await mkdir(join(project, '.codeforces'));
  assert.equal(await inspectFolder(project), 'codeforces');
  assert.equal(shorten(join(homedir(), 'cp', '1')), `~${sep}${join('cp', '1')}`);
  assert.equal(shorten(`${homedir()}2`), `${homedir()}2`);
});

test('installed programs', async () => {
  assert.ok(await isInstalled(process.execPath));
  assert.ok(!(await isInstalled('no-such-program')));
});

test('language overrides', () => {
  const languages = resolveLanguages({ cpp: { submitAs: ['X'] }, kotlin: { extension: '.kt', run: ['kotlin'] } });
  assert.deepEqual(languages.cpp.run, builtinLanguages.cpp.run);
  assert.deepEqual(languages.cpp.submitAs, ['X']);
  assert.deepEqual(languageForFile(languages, '/a/b.kt')?.run, ['kotlin']);
  assert.equal(languageForFile(languages, '/a/b.txt'), undefined);
});

const node = (code: string) => [process.execPath, '-e', code];
const outcome = (code: string, expected = '', limit = 5000, signal?: AbortSignal) =>
  runTest(node(code), { input: '1\n', expected }, folder, limit, signal);

test('programs run with a big stack and leave no core dumps', { skip: process.platform !== 'linux' }, async () => {
  const limits = await outcome('process.stdout.write(require("fs").readFileSync("/proc/self/limits", "utf8"))');
  assert.match(limits.stdout, /^Max stack size +268435456 /m);
  // 0 where prlimit is missing.
  assert.match(limits.stdout, /^Max core file size +[01] /m);
});

test('outcomes', async () => {
  assert.equal((await outcome('console.log(7)', '7')).outcome, 'passed');
  assert.equal((await outcome('console.log(8)', '7')).outcome, 'wrong');
  assert.equal((await outcome('console.log(8)')).outcome, 'finished');
  if (process.platform !== 'win32') {
    const reader = 'process.stdout.write(require("fs").readFileSync("/dev/stdin", "utf8"))';
    assert.equal((await outcome(reader, '1')).outcome, 'passed', '/dev/stdin opens');
  }
  const crash = await outcome('console.error("boom"); process.exit(3)', '7');
  assert.deepEqual([crash.outcome, crash.exit, crash.stderr.trim()], ['crashed', 'exit code 3', 'boom']);
  // There are no signals on Windows.
  if (process.platform !== 'win32') assert.equal((await outcome('process.kill(process.pid, "SIGSEGV")', '7')).exit, 'SIGSEGV');
  assert.equal(exitOf({ code: 0xc00000fd, signal: null }), 'stack overflow');
  assert.equal((await outcome('const s = "y\\n".repeat(65536), go = () => process.stdout.write(s, go); go()', '7')).outcome, 'too-much-output');
  await assert.rejects(runTest(['no-such-program'], { input: '', expected: '' }, folder, 100), /not installed/);
});

test('slow programs are stopped with their children', async () => {
  const started = Date.now();
  const spawnChild = 'require("child_process").spawn(process.execPath,["-e","setInterval(()=>{},1e3)"],{stdio:"inherit"});setInterval(()=>{},1e3)';
  assert.equal((await outcome(spawnChild, '7', 300)).outcome, 'timeout');
  assert.ok(Date.now() - started < 4000, 'the pipe closes only when the child is gone too');

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  assert.equal((await outcome('setInterval(()=>{},1e3)', '7', 20000, controller.signal)).outcome, 'stopped');
});

test('compilers that are scripts on Windows get their arguments whole', { skip: process.platform !== 'win32' && 'only Windows starts scripts in another way' }, async () => {
  const at = join(folder, 'tools (x86) & more');
  await mkdir(at);
  await writeFile(join(at, 'args.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
  await writeFile(join(at, 'args.cmd'), `@"${process.execPath}" "%~dp0args.js" %*\r\n`);
  const args = ['C:\\1 Round (Div. 1)\\A.kt', 'a&b', '%PATH%', '^', '', 'back\\', '問題'];
  assert.deepEqual(JSON.parse((await exec([join(at, 'args.cmd'), ...args], { cwd: at, timeoutMs: 10_000 })).stdout), args);
});

const sums: Record<string, string> = {
  cpp: '#include <bits/stdc++.h>\nint main(){long long n,s=0,x;std::cin>>n;while(n--){std::cin>>x;s+=x;}std::cout<<s;}',
  c: '#include <stdio.h>\nint main(void){long long n,s=0,x;scanf("%lld",&n);while(n--){scanf("%lld",&x);s+=x;}printf("%lld\\n",s);}',
  python: 'input()\nprint(sum(map(int, input().split())))',
  rust: 'use std::io::*;fn main(){let mut s=String::new();stdin().read_to_string(&mut s).unwrap();println!("{}",s.split_whitespace().skip(1).map(|x|x.parse::<i64>().unwrap()).sum::<i64>());}',
  java: 'import java.util.*;class Main{public static void main(String[] a){Scanner s=new Scanner(System.in);int n=s.nextInt();long t=0;while(n-->0)t+=s.nextLong();System.out.println(t);}}',
  kotlin: 'fun main(){readln();println(readln().split(" ").sumOf{it.toLong()})}',
  javascript: 'const [,a]=require("fs").readFileSync(0,"utf8").split("\\n");console.log(a.split(" ").reduce((s,x)=>s+ +x,0))',
  go: 'package main\nimport "fmt"\nfunc main(){var n,x,s int;fmt.Scan(&n);for;n>0;n--{fmt.Scan(&x);s+=x};fmt.Println(s)}',
};

for (const [key, source] of Object.entries(sums)) {
  test(`${key}: builds, runs and reuses the build; the template compiles`, async t => {
    const language = builtinLanguages[key];
    if (!(await isInstalled(toolOf(language)!))) return t.skip(`${toolOf(language)} is not installed`);
    const root = join(folder, 'build', key);
    // What a contest may be called.
    const contest = join(folder, "2301 It's Round #1 (Div. 1 & 2), Раунд 問題");
    await mkdir(contest, { recursive: true });
    const file = join(contest, `sum${language.extension}`);
    await writeFile(file, source);
    const { command } = await build(language, file, root);
    assert.equal((await runTest(command, { input: '3\n1 2 3\n', expected: '6' }, folder, 10000)).outcome, 'passed');
    if (language.compile) {
      const [name, ...others] = await readdir(root);
      assert.deepEqual(others, []);
      const built = async () => (await stat(join(root, name, 'compiler.log'))).mtimeMs;
      const before = await built();
      await build(language, file, root);
      assert.equal(await built(), before, 'the second build comes from the cache');

      const starter = join(folder, `starter${language.extension}`);
      await writeFile(starter, language.template.replace('${cursor}', ''));
      await build(language, starter, root);

      const broken = join(folder, `broken${language.extension}`);
      await writeFile(broken, 'this is not a program');
      await assert.rejects(build(language, broken, root), (error: Error) => {
        assert.ok(error instanceof CompileError);
        assert.ok(!error.message.includes(broken), 'messages name the file without its folder');
        return true;
      });
    }
  });
}
