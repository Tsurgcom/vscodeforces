import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { type Outcome, type Problem, type RunState, type TestCase, fileName } from '../src/model';
import { Store, contestFileName, questionName } from '../src/store';
import { testVerdict } from '../src/verdict';

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'cf-store-'))));
after(() => rm(folder, { recursive: true }));

const ref = { contestId: 2302, index: 'A' };
const page = { url: '', name: 'A. Ooowl', timeLimitMs: 2000, statement: '<p>owl</p>', tests: [{ input: '7\n', expected: '3\n' }] };
const own: TestCase = { id: 'mine', input: '1', expected: '2', sample: false };
const files = async (root: string) => (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(root.length + 1).replaceAll('\\', '/')).sort();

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
    '2302/A. Ooowl.problem',
    '2302/A.py',
  ]);
  assert.equal(await readFile(join(root, '2302', 'A. Ooowl.problem'), 'utf8'), 'https://codeforces.com/contest/2302/problem/A\n');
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
  for (const name of ['A.py', 'A. Ooowl.problem']) await writeFile(join(root, 'copy', name), await readFile(join(root, 'done', name)));
  assert.equal(await store.recover(join(root, 'copy', 'A.py')), undefined);
  await writeFile(join(root, 'other.py'), '');
  assert.equal(await store.recover(join(root, 'other.py')), undefined);
});

test('removing a problem leaves no empty folders', async () => {
  const { root, store } = await started('remove');
  await store.merge({ ...ref, index: 'B' }, page);
  await store.remove('2302A');
  assert.deepEqual((await readdir(join(root, '.codeforces'), { recursive: true })).map(name => name.replaceAll('\\', '/')).sort(), ['cache', 'cache/.gitignore', 'cache/2302', 'cache/2302/B.html', 'cache/2302/B.json', 'tests']);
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

test('the file of a question may have any name', async () => {
  const { root, store, problem } = await started('renamed');
  const put = (name: string) => join(root, '2302', name);
  await rename(put('A. Ooowl.problem'), put('birds.problem'));
  await store.saveNotes(problem, 'mine');
  assert.deepEqual(await readdir(join(root, '2302')), ['A.py', 'birds.problem']);
  assert.equal((await Store.open(root)).get('2302A')!.notes, 'mine\n');

  await rename(put('birds.problem'), put('A.problem'));
  await store.ensureQuestion(problem);
  assert.deepEqual(await readdir(join(root, '2302')), ['A.problem', 'A.py']);
});

test('a question gets its name when that is known', async () => {
  const root = join(folder, 'nameless');
  const store = await Store.open(root);
  const nameless: Problem = { ...ref, id: '2302A', name: '2302A', tests: [] };
  await store.start(nameless, '2302/A.py');
  await store.saveNotes(nameless, 'mine');
  assert.deepEqual(await readdir(join(root, '2302')), ['A.problem']);

  const again = await Store.open(root);
  await again.ensureQuestion(await again.merge(ref, page));
  assert.deepEqual(await readdir(join(root, '2302')), ['A. Ooowl.problem']);
  assert.match(await readFile(join(root, '2302', 'A. Ooowl.problem'), 'utf8'), /mine/);
});

test('the names of new files can be chosen', async () => {
  const problem: Problem = { ...ref, id: '2302A', name: 'Con: a/b?', contestName: 'Round 5 (Div. 1)', source: '2302/main.py', tests: [] };
  const nameless = { ...problem, name: '2302A', contestName: undefined };
  const names = (pattern: string) => [problem, nameless].map(each => questionName(pattern, each));
  assert.deepEqual(names('${index}. ${name}'), ['A. Con a b', 'A']);
  assert.deepEqual(names('${solution}'), ['main', 'main']);
  assert.deepEqual(names('${name}'), ['Con a b', 'A']);
  assert.deepEqual(names('../${contest}/${slug} ${rating}'), ['.. 2302 con-ab unrated', '.. 2302 2302a unrated']);
  assert.deepEqual(names(' '), ['A. Con a b', 'A']);
  assert.deepEqual(names('nul'), ['nul_', 'nul_']);
  assert.deepEqual([problem, nameless].map(each => contestFileName('${contestName}', each)), ['Round 5 (Div. 1)', '']);
  assert.deepEqual(['', 'aux', '${contest}/x'].map(pattern => contestFileName(pattern, problem)), ['', 'aux_', '2302 x']);
});

test('files keep their names when the setting changes', async () => {
  const root = join(folder, 'patterns');
  let names = { question: '${solution}', contest: '${contest} ${contestName}' };
  const store = await Store.open(root, () => names);
  const problem = await store.merge(ref, page);
  await store.start(problem, '2302/A.py');
  await store.saveContest(problem, 'Round 5');
  await store.saveNotes(problem, 'mine');
  names = { question: '${index}. ${name}', contest: '' };
  await store.ensureQuestion(problem);
  await store.saveNotes(problem, 'still mine');
  await store.saveContest(problem);
  const next = await store.merge({ ...ref, index: 'B' }, { ...page, name: 'B. Other' });
  await store.start(next, '2302/B.py');
  assert.deepEqual((await readdir(join(root, '2302'))).sort(), ['2302 Round 5.contest', 'A.problem', 'B. Other.problem']);
  assert.equal((await Store.open(root)).get('2302A')!.notes, 'still mine\n');
});

test('notes changed in a file are brought in, but not over newer ones', async () => {
  const { root, store, problem } = await started('notes');
  const file = join(root, '2302', 'A. Ooowl.problem');
  await writeFile(file, `${await readFile(file, 'utf8')}\nby hand\n`);
  assert.equal(await store.refreshNotes(join(root, '2302')), true);
  assert.equal(problem.notes, 'by hand\n');
  assert.equal(await store.refreshNotes(join(root, '2302')), false);
  const reading = store.refreshNotes(join(root, '2302'));
  const saving = store.saveNotes(problem, 'typed');
  await Promise.all([reading, saving]);
  assert.equal(problem.notes, 'typed\n');
  await rm(file);
  assert.equal(await store.refreshNotes(join(root, '2302')), true);
  assert.equal(problem.notes, undefined);
});

test('two problems of one name in one folder keep their own questions', async () => {
  const root = join(folder, 'flat');
  const store = await Store.open(root);
  for (const contestId of [1, 2]) {
    const problem = await store.merge({ contestId, index: 'A' }, page);
    await store.start(problem, `${contestId}A.py`);
    await store.saveNotes(problem, `note ${contestId}`);
  }
  assert.deepEqual((await readdir(root)).filter(name => name.endsWith('.problem')), ['A. Ooowl (2A).problem', 'A. Ooowl.problem']);
  const again = await Store.open(root);
  assert.deepEqual(['1A', '2A'].map(id => again.get(id)!.notes), ['note 1\n', 'note 2\n']);
});

test('a solution finds its question among several', async () => {
  const root = join(folder, 'several');
  await mkdir(join(root, 'all'), { recursive: true });
  for (const id of ['1A', '2A', '3B', '4C']) {
    await writeFile(join(root, 'all', `${id}.problem`), `https://codeforces.com/contest/${id[0]}/problem/${id[1]}\n`);
  }
  const store = await Store.open(root);
  const found = async (name: string) => (await store.recover(join(root, 'all', name), id => (id === '4C' ? 'Big XOR' : undefined)))?.id;
  assert.equal(await found('A.py'), undefined, 'two of them are called A');
  assert.equal(await found('helper.py'), undefined);
  assert.equal(await found('B.gen.py'), undefined);
  assert.equal(await found('A-2A.py'), '2A');
  assert.equal(await found('B.py'), '3B');
  assert.equal(await found('big-xor.py'), '4C');
});

test('a contest has one folder and one file', async () => {
  const pattern = '${contest} ${contestName}/${index}';
  const { root, store, problem } = await started('contest');
  const next = await store.merge({ ...ref, index: 'B' }, { ...page, contestName: 'Codeforces Round 1142' });
  assert.equal(await store.newSource(pattern, next, '.py'), '2302/B.py', 'where the first one is');
  assert.equal(await store.newSource('${slug}/main', next, '.py'), 'ooowl/main.py');
  assert.equal(await store.newSource(pattern, { ...next, id: '9B', contestId: 9 }, '.py'), '9 Codeforces Round 1142/B.py');

  await store.saveContest(problem);
  const file = join(root, '2302', '.contest');
  assert.equal(await readFile(file, 'utf8'), 'https://codeforces.com/contest/2302\n');
  await rename(file, join(root, '2302', 'round.contest'));
  await store.saveContest(problem);
  assert.equal(await store.findContest(2302), join(root, '2302', 'round.contest'));
  assert.deepEqual((await readdir(join(root, '2302'))).filter(name => name.endsWith('.contest')), ['round.contest']);

  await store.writeContest(2302, { over: true, problems: [{ index: 'A', name: 'Ooowl', tags: [] }] });
  assert.equal((await store.readContest(2302))!.problems[0].name, 'Ooowl');
  assert.equal((await Store.open(root)).all().length, 2, 'the list of problems is not taken for one');
});

test('renaming a folder does not lose what is in it', async () => {
  const pattern = '${contest} ${contestName}/${index}';
  const { root, store, problem } = await started('moved');
  await store.saveNotes(problem, 'mine');
  await rename(join(root, '2302'), join(root, 'done'));
  assert.equal(await store.hasSolution(problem), false);
  assert.equal(await store.searchQuestion('2302A'), join(root, 'done', 'A. Ooowl.problem'));
  const next = await store.merge({ ...ref, index: 'B' }, page);
  assert.equal(await store.newSource(pattern, next, '.py'), '2302/B.py', 'not into a folder that is gone by accident, but by its pattern');
  await store.recover(join(root, 'done', 'A.py'));
  assert.deepEqual([problem.source, problem.notes, problem.tests.at(-1)], ['done/A.py', 'mine\n', own]);
  assert.equal(await store.newSource(pattern, next, '.py'), 'done/B.py');
});

test('a solution goes where its question is', async () => {
  const { root, store, problem } = await started('orphan');
  await rm(join(root, '2302', 'A.py'));
  await rename(join(root, '2302'), join(root, 'later'));
  assert.equal(await store.newSource('${contest}/${index}', problem, '.py'), 'later/A.py');
});

test('a solution of a problem that is not known is not taken for another', async () => {
  const root = join(folder, 'claimed');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'A.py'), 'mine');
  await writeFile(join(root, 'A. Ooowl.problem'), 'https://codeforces.com/contest/1/problem/A\n');
  const store = await Store.open(root);
  const other = await store.merge({ contestId: 2, index: 'A' }, page);
  assert.equal(await store.newSource('${index}', other, '.py'), 'A-2A.py');
});

test('opening a problem never writes old notes over newer ones', async () => {
  const { root, store, problem } = await started('stale');
  const file = join(root, '2302', 'A. Ooowl.problem');
  await store.saveNotes(problem, 'old');
  await writeFile(file, (await readFile(file, 'utf8')).replace('old', 'pulled from Git'));
  await store.ensureQuestion(problem);
  assert.equal(problem.notes, 'pulled from Git\n');
  assert.match(await readFile(file, 'utf8'), /pulled from Git/);
  await rm(file);
  await store.ensureQuestion(problem);
  assert.match(await readFile(file, 'utf8'), /problem\/A\n\npulled from Git/);
});

test('tests in a damaged file are put aside, not deleted', async () => {
  const { root } = await started('damaged');
  const file = join(root, '.codeforces/tests/2302/A.json');
  const text = `<<<<<<< HEAD\n${await readFile(file, 'utf8')}`;
  await writeFile(file, text);
  const store = await Store.open(root);
  await store.save(store.get('2302A')!);
  assert.equal(await readFile(`${file}.damaged`, 'utf8'), text);
  await store.save(store.get('2302A')!);
  assert.equal(await readFile(`${file}.damaged`, 'utf8'), text);
});

test('a folder made by someone else cannot point outside itself', async () => {
  const { root } = await started('planted');
  const plant = async (kind: string, changes: object) => {
    const path = join(root, '.codeforces', kind, '2302', 'A.json');
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), ...changes }));
  };
  for (const source of ['../secret.py', '2302/../../secret.py', '..', 5]) {
    await plant('tests', { source });
    // The other file has no say in this at all.
    await plant('cache', { source: '../secret.py', editorial: 'file:///secret.html' });
    const problem = (await Store.open(root)).get('2302A')!;
    assert.deepEqual([problem.source, problem.editorial, problem.tests.length], [undefined, undefined, 2], String(source));
  }
  await plant('tests', { source: '2302/A.py' });
  await plant('cache', { editorial: 'https://codeforces.com/blog/entry/1' });
  const problem = (await Store.open(root)).get('2302A')!;
  assert.deepEqual([problem.source, problem.editorial], ['2302/A.py', 'https://codeforces.com/blog/entry/1']);
});

test('one file of the wrong shape does not take the others along', async () => {
  const { root, store } = await started('odd');
  await store.merge({ contestId: 2302, index: 'B' }, { ...page, name: 'B. Other' });
  await writeFile(join(root, '.codeforces', 'tests', '2302', 'A.json'), '{ "tests": 5 }');
  await writeFile(join(root, '.codeforces', 'cache', '2302', 'A.json'), '{ "samples": {} }');
  const again = await Store.open(root);
  assert.deepEqual([again.get('2302A'), again.get('2302B')?.name], [undefined, 'Other']);
});

test('a reload and a removal wait for what is being written', async () => {
  const { store, problem } = await started('waiting');
  problem.tests.push({ ...own, id: 'late' });
  void store.save(problem);
  await store.reload();
  assert.equal(store.get('2302A')!.tests.at(-1)!.id, 'late');
  void store.save(problem);
  await store.remove('2302A');
  await store.reload();
  assert.equal(store.get('2302A'), undefined);
});

test('long names stay within what file systems take', () => {
  assert.ok(Buffer.byteLength(fileName('😀'.repeat(100))) <= 180);
  assert.ok(Buffer.byteLength(fileName('問'.repeat(100))) <= 180);
});
