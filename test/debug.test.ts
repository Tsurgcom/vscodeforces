import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { type Target, canDebug, debugCompile, debuggersFor, pickDebugger, withOverride } from '../src/debuggers';
import { javaClasses } from '../src/java';
import { type Language, builtinLanguages, isInstalled } from '../src/languages';
import { type TestCase, moveTests, renameTest, stepTests, testNames } from '../src/model';
import { build } from '../src/runner';

const helpers = resolve('media/debug');
let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'debug-test-'))));
after(() => rm(folder, { recursive: true, force: true }));

const target = (file: string, more: Partial<Target> = {}): Target => ({
  file, command: ['python3', '-O', file], out: '/b/main', outDir: '/b', mainClass: 'Main', input: '/t/input', helpers, pause: false, ...more,
});

/** Builds the way a debug session does. */
async function debugBuild(language: Language, file: string, source: string) {
  await writeFile(file, source);
  const compile = debugCompile(file, language.compile!, helpers, source);
  const { command } = await build({ ...language, compile, run: ['${out}', '${outDir}'] }, file, join(folder, 'build'));
  return { out: command[0], outDir: command[1] };
}

test('debug builds keep the lines and drop the optimizer', () => {
  const { cpp, rust, go, java } = builtinLanguages;
  assert.deepEqual(debugCompile('a.cpp', cpp.compile!, helpers, ''), [...cpp.compile!.filter(arg => arg !== '-O2'), '-g', '-O0']);
  assert.deepEqual(debugCompile('a.rs', rust.compile!, helpers, ''), ['rustc', '--crate-name', 'main', '--edition', '2021', '-o', '${out}', '${file}', '-g']);
  assert.deepEqual(debugCompile('a.rs', ['rustc', '-C', 'opt-level=3', '-C', 'target-cpu=native', '${file}'], helpers, ''), ['rustc', '-Ctarget-cpu=native', '${file}', '-g']);
  assert.deepEqual(debugCompile('a.go', go.compile!, helpers, ''), ['go', 'build', '-gcflags=all=-N -l', '-o', '${out}', '${file}']);
  assert.equal(debugCompile('A.java', java.compile!, helpers, 'class Main {}').includes('${file}'), true);
  assert.equal(debugCompile('A.java', java.compile!, helpers, 'public final class Main {}').includes('${classFile}'), true);
});

test('the user’s own debugger settings', () => {
  const ours = { type: 'debugpy', console: 'internalConsole' };
  const language = (debug: Record<string, unknown>) => ({ ...builtinLanguages.python, debug });
  assert.deepEqual(withOverride(ours, language({ justMyCode: false }), target('/a.py')), { ...ours, justMyCode: false });
  assert.deepEqual(withOverride(undefined, language({ type: 'rdbg', script: '${file}', args: ['<', '${input}'], env: { D: '${outDir}/x', O: '${out}' } }), target('/a.rb')), {
    type: 'rdbg', script: '/a.rb', args: ['<', '/t/input'], env: { D: '/b/x', O: '/b/main' },
  });
});

test('the debugger is one the user has', async () => {
  assert.equal(await pickDebugger('a.py', () => false), undefined);
  assert.equal((await pickDebugger('a.rs', id => id === 'vadimcn.vscode-lldb'))?.name, 'CodeLLDB');
  assert.equal(canDebug('a.kt', builtinLanguages.kotlin), false);
  assert.equal(canDebug('a.kt', { ...builtinLanguages.kotlin, debug: { type: 'x' } }), true);
  const [python] = debuggersFor('a.py');
  assert.deepEqual(python.settings(target('/a.py')).pythonArgs, ['-O']);
  assert.equal('python' in python.settings(target('/a.py', { command: ['uv', 'run', '/a.py'] })), false);
});

test('tests are called what the Solve view calls them', () => {
  const tests = [true, false, true, false].map((sample, i) => ({ id: String(i), input: '', expected: '', sample }));
  assert.deepEqual([...testNames(tests).values()], ['Sample 1', 'My test 1', 'Sample 2', 'My test 2']);
});

test('a test with a name leaves the others theirs', () => {
  const tests: TestCase[] = [true, false, false, false].map((sample, i) => ({ id: String(i), input: '', expected: '', sample, ...(i === 3 && { judgeTest: 7 }) }));
  const names = () => [...testNames(tests).values()];
  assert.equal(renameTest(tests, '1', '  all\nequal '), true);
  assert.equal(renameTest(tests, '3', 'big'), true);
  assert.deepEqual(names(), ['Sample 1', 'all equal', 'My test 2', 'big']);
  assert.equal(renameTest(tests, '1', 'My test 1'), true, 'the usual name is no name of its own');
  assert.equal('name' in tests[1], false);
  assert.equal(renameTest(tests, '1', ''), false);
  assert.equal(renameTest(tests, '3', ' '), true);
  assert.equal(renameTest(tests, '0', 'x'), false, 'samples keep their names');
  Object.assign(tests[0], { name: 'x' });
  Object.assign(tests[1], { name: { not: 'text' } });
  assert.deepEqual(names(), ['Sample 1', 'My test 1', 'My test 2', 'Codeforces test 7']);
});

test('tests that move keep what they are called', () => {
  let tests: TestCase[] = ['s', '1', '2', '3', 'f'].map(id => ({ id, input: '', expected: '', sample: id === 's', ...(id === 'f' && { judgeTest: 7 }) }));
  const names = () => [...testNames(tests).values()];
  const go = (next?: TestCase[]) => {
    assert.ok(next);
    tests = next;
    return names();
  };
  assert.deepEqual(go(moveTests(tests, ['3'], '1')), ['Sample 1', 'My test 3', 'My test 1', 'My test 2', 'Codeforces test 7']);
  tests.push({ id: 'n', input: '', expected: '', sample: false });
  assert.equal(names().at(-1), 'My test 4');
  tests = tests.filter(({ id }) => id !== '1');
  assert.equal(new Set(names()).size, tests.length, 'no two have the same name');
  assert.deepEqual(go(moveTests(tests, ['3', 's'])), ['Sample 1', 'My test 2', 'Codeforces test 7', 'My test 4', 'My test 3'], 'samples stay on top');
  assert.equal(moveTests(tests, ['3']), undefined);
  assert.equal(moveTests(tests, ['s'], '2'), undefined);
});

test('a test that comes back to its place needs no name', () => {
  const tests: TestCase[] = ['1', '2', '3'].map(id => ({ id, input: '', expected: '', sample: false }));
  const down = stepTests(tests, ['1'], 1)!;
  assert.deepEqual(down.map(({ id }) => id), ['2', '1', '3']);
  assert.equal(stepTests(down, ['2'], -1), undefined);
  assert.equal(stepTests(down, ['1', '3'], 1), undefined);
  const back = stepTests(down, ['1'], -1)!;
  assert.deepEqual(back.map(({ id, name }) => [id, name]), [['1', undefined], ['2', undefined], ['3', undefined]]);
  assert.deepEqual(stepTests(back, ['1', '2'], 1)!.map(({ id }) => id), ['3', '1', '2'], 'several go together');
});

test('the helpers give a solution its input', async () => {
  const input = join(folder, 'input');
  await writeFile(input, '21\n');
  const run = (command: string, args: string[]) =>
    execFileSync(command, args, { encoding: 'utf8', input: 'not this', env: { ...process.env, CODEFORCES_INPUT: input } }).trim();

  const js = join(folder, 'a.js');
  for (const read of ["readFileSync('/dev/stdin', 'utf8')", "readFileSync(0, 'utf8')"]) {
    await writeFile(js, `console.log(require('fs').${read} * 2);`);
    assert.equal(run(process.execPath, ['-r', join(helpers, 'stdin.cjs'), js]), '42', read);
  }
  await writeFile(js, "process.stdin.on('data', d => console.log(d * 2));");
  assert.equal(run(process.execPath, ['-r', join(helpers, 'stdin.cjs'), js]), '42');

  const [python] = builtinLanguages.python.run;
  if (await isInstalled(python)) {
    const py = join(folder, 'a.py');
    await writeFile(join(folder, 'near.py'), 'two = 2');
    await writeFile(py, 'import sys, near\nif __name__ == "__main__": print(int(input()) * near.two, *sys.argv)');
    assert.equal(run(python, [join(helpers, 'stdin.py'), py]), `42 ${py}`);
  }
  if (await isInstalled('javac')) {
    const source = 'class Main { public static void main(String[] a) throws Exception { System.out.println(2 * new java.util.Scanner(System.in).nextInt()); } }';
    const { outDir } = await debugBuild(builtinLanguages.java, join(folder, 'A.java'), source);
    assert.equal(run('java', ['-cp', outDir, 'CodeforcesInput', javaClasses(source).main]), '42');
  }
});

test('debug builds of compiled languages run', async () => {
  const sources: Record<string, [string, string]> = {
    cpp: ['b.cpp', 'int main() {}'],
    c: ['b.c', 'int main(void) { return 0; }'],
    rust: ['b.rs', 'fn main() {}'],
    go: ['b.go', 'package main\nfunc main() {}'],
  };
  for (const [key, [name, source]] of Object.entries(sources)) {
    const language = builtinLanguages[key];
    if (!(await isInstalled(language.compile![0]))) continue;
    execFileSync((await debugBuild(language, join(folder, name), source)).out);
  }
});
