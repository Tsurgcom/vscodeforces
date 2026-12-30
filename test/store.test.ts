import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Outcome, RunState, TestCase } from '../src/model';
import { Store } from '../src/store';
import { testVerdict } from '../src/verdict';

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'cf-store-'))));
after(() => rm(folder, { recursive: true }));

const ref = { contestId: 2302, index: 'A' };
const page = { url: '', name: 'A. Ooowl', timeLimitMs: 2000, statement: '<p>owl</p>', tests: [{ input: '7\n', expected: '3\n' }] };
const own: TestCase = { id: 'mine', input: '1', expected: '2', sample: false };
const files = async (root: string) => (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(root.length + 1)).sort();

async function started(name: string) {
  const root = join(folder, name);
  const store = await Store.open(root);
  const problem = await store.merge(ref, page);
  await store.start(problem, '2302/A.py');
  await writeFile(join(root, '2302', 'A.py'), 'print(3)\n');
  problem.tests.push(own);
  await store.save(problem);
  return { root, store, problem };
}

test('what can be downloaded again is kept apart from what cannot', async () => {
  const { root } = await started('layout');
  assert.deepEqual(await files(root), [
    '.codeforces/cache/.gitignore',
    '.codeforces/cache/2302/A.html',
    '.codeforces/cache/2302/A.json',
    '.codeforces/tests/2302/A.json',
    '2302/A.problem',
    '2302/A.py',
  ]);
  assert.equal(await readFile(join(root, '2302', 'A.problem'), 'utf8'), 'https://codeforces.com/contest/2302/problem/A\n');
  assert.ok(!(await readFile(join(root, '.codeforces/cache/2302/A.json'), 'utf8')).includes('mine'));
});

test('a problem that is only read has nothing but a cache', async () => {
  const root = join(folder, 'reading');
  await (await Store.open(root)).merge(ref, page);
  assert.deepEqual((await files(root)).filter(name => !name.startsWith('.codeforces/cache/')), []);
});

test('deleting the cache costs nothing', async () => {
  const { root, store } = await started('no-cache');
  await rm(join(root, '.codeforces', 'cache'), { recursive: true });
  await store.reload();
  const left = store.get('2302A')!;
  assert.deepEqual([left.source, left.name, left.timeLimitMs, left.tests], ['2302/A.py', 'Ooowl', undefined, [own]]);
  assert.equal(await store.statement('2302A'), undefined);
  await store.merge(ref, page);
  const again = (await Store.open(root)).get('2302A')!;
  assert.deepEqual([again.source, again.timeLimitMs, again.tests.map(test => test.input)], ['2302/A.py', 2000, ['7\n', '1']]);
  assert.ok((await files(root)).includes('.codeforces/cache/2302/A.html'));
});

test('a deleted file comes back even if nothing in it has changed', async () => {
  const root = join(folder, 'same');
  const store = await Store.open(root);
  await store.merge(ref, { ...page, tests: [] });
  await rm(join(root, '.codeforces', 'cache', '2302'), { recursive: true });
  await store.merge(ref, { ...page, tests: [] });
  assert.ok((await files(root)).includes('.codeforces/cache/2302/A.json'));

  const { root: other, store: open } = await started('all');
  await rm(join(other, '.codeforces'), { recursive: true });
  await open.merge(ref, page);
  assert.deepEqual((await Store.open(other)).get('2302A')!.tests.at(-1), own, 'tests that are still in memory are saved again');
});

test('without .codeforces, the question beside a solution tells what it is', async () => {
  const { root } = await started('recover');
  await rm(join(root, '.codeforces'), { recursive: true });
  const store = await Store.open(root);
  const file = join(root, '2302', 'A.py');
  assert.equal(store.findByFile(file), undefined);
  assert.equal((await store.recover(file))?.id, '2302A');
  assert.equal(store.findByFile(file)?.source, '2302/A.py');

  // Moved together, they still belong together. A copy does not take over.
  await rename(join(root, '2302'), join(root, 'done'));
  assert.equal((await store.recover(join(root, 'done', 'A.py')))?.source, 'done/A.py');
  await mkdir(join(root, 'copy'));
  for (const name of ['A.py', 'A.problem']) await writeFile(join(root, 'copy', name), await readFile(join(root, 'done', name)));
  assert.equal(await store.recover(join(root, 'copy', 'A.py')), undefined);
  await writeFile(join(root, 'other.py'), '');
  assert.equal(await store.recover(join(root, 'other.py')), undefined);
});

test('the files of 0.8 and before move to their new places', async () => {
  const root = join(folder, 'old');
  await mkdir(join(root, '.codeforces'), { recursive: true });
  const old = { ...ref, id: '2302A', name: 'Ooowl', tests: [{ ...own, id: 's', sample: true }, own], rating: 1100, timeLimitMs: 2000, source: '2302/A.py', openedAt: 5 };
  const put = (name: string, text: string) => writeFile(join(root, '.codeforces', name), text);
  await put('2302A.json', JSON.stringify(old));
  await put('2302A.html', '<p>owl</p>');
  await put('5B.json', '{ damaged');
  const store = await Store.open(root);
  const { tests, notes, ...rest } = store.get('2302A')!;
  assert.deepEqual({ ...rest, tests }, old);
  assert.equal(await store.statement('2302A'), '<p>owl</p>');
  assert.deepEqual(await readdir(join(root, '.codeforces')), ['5B.json', 'cache', 'tests'], 'a file nobody can read stays where it is');
  assert.ok((await files(root)).includes('2302/A.problem'));

  // A window that still runs the old version writes the old file again.
  store.get('2302A')!.tests.push({ ...own, id: 'new' });
  await store.save(store.get('2302A')!);
  await put('2302A.json', JSON.stringify({ ...old, tests: [...old.tests, { ...own, id: 'late' }] }));
  await store.reload();
  assert.deepEqual((await Store.open(root)).get('2302A')!.tests.map(({ id }) => id).sort(), ['late', 'mine', 'new', 's']);
});

test('removing a problem leaves no empty folders', async () => {
  const { root, store } = await started('remove');
  await store.merge({ ...ref, index: 'B' }, page);
  await store.remove('2302A');
  assert.deepEqual((await readdir(join(root, '.codeforces'), { recursive: true })).sort(), ['cache', 'cache/.gitignore', 'cache/2302', 'cache/2302/B.html', 'cache/2302/B.json', 'tests']);
});

test('submitting is questioned unless every test has passed', () => {
  const tests = ['a', 'b', 'c'].map(id => ({ ...own, id }));
  const done = (...outcomes: Outcome[]): RunState => ({
    phase: 'done',
    pending: [],
    results: Object.fromEntries(outcomes.map((outcome, i) => [tests[i].id, { outcome, ms: 1, stdout: '', stderr: '' }])),
  });
  const say = (run: RunState, some = tests) => testVerdict('4A', some, run);
  assert.deepEqual(say(done('passed', 'passed', 'finished')), { sure: true, doubt: undefined });
  assert.deepEqual(say({ phase: 'idle' }, []), { sure: true });
  assert.deepEqual(say(done('passed', 'wrong', 'timeout')), { sure: true, doubt: '4A fails 2 of 3 tests.' });
  assert.deepEqual(say(done('crashed'), tests.slice(0, 1)), { sure: true, doubt: '4A fails its test.' });
  assert.deepEqual(say({ phase: 'compile-error', output: '' }), { sure: true, doubt: "4A doesn't compile." });
  for (const run of [{ phase: 'idle' } as const, done('passed'), done('passed', 'passed', 'stopped')]) {
    assert.deepEqual(say(run), { sure: false, doubt: 'Not all tests of 4A have been run.' });
  }
  assert.match(say(done('passed', 'passed', 'checker-failed')).doubt!, /checker or judge failed/);
});
