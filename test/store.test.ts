import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Library } from '../src/library';
import { emptyProgress } from '../src/progress';
import { type Outcome, type Problem, type RunState, type TestCase, fileName, moveTests, renameTest } from '../src/model';
import { Store, contestFileName, questionName, sourceFor, writeNotes } from '../src/store';
import { testVerdict } from '../src/verdict';

let folder: string;
before(async () => void (folder = await realpath(await mkdtemp(join(tmpdir(), 'cf-store-')))));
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
  assert.equal(await readFile(join(root, '2302', 'A. Ooowl.problem'), 'utf8'), '---\nurl: https://codeforces.com/contest/2302/problem/A\n---\n');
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
  assert.match(await readFile(file, 'utf8'), /problem\/A\n---\n\npulled from Git/);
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

test('tests that arrive from elsewhere are not written over', async () => {
  const { root, store, problem } = await started('pulled');
  const file = join(root, '.codeforces/tests/2302/A.json');
  const change = async (edit: (own: any) => void) => {
    const content = JSON.parse(await readFile(file, 'utf8'));
    edit(content);
    await writeFile(file, JSON.stringify(content));
  };
  const inputs = () => problem.tests.map(({ input }) => input);
  await change(({ tests }) => tests.push({ ...own, id: 'pulled', input: 'pulled' }));
  problem.tests.push({ ...own, id: 'here', input: 'here' });
  await store.save(problem);
  assert.deepEqual(inputs(), ['7\n', '1', 'here', 'pulled']);
  assert.deepEqual((await Store.open(root)).get('2302A')!.tests, problem.tests);

  await change(({ tests }) => {
    tests[0].input = 'changed there';
    tests.splice(1, 1);
  });
  problem.openedAt = 5;
  await store.save(problem);
  assert.deepEqual(inputs(), ['7\n', 'changed there', 'pulled'], 'a change and a removal count as well');

  await change(({ tests }) => (tests[0].input = 'theirs'));
  problem.tests[1].input = 'ours';
  await store.save(problem);
  assert.deepEqual(inputs(), ['7\n', 'ours', 'pulled', 'theirs']);

  problem.tests.splice(1, 1);
  await store.save(problem);
  assert.deepEqual(inputs(), ['7\n', 'pulled', 'theirs'], 'what is deleted here stays deleted');
  assert.deepEqual((await Store.open(root)).get('2302A')!.tests, problem.tests);
});

test('names of tests survive what others do', async () => {
  const { root, store, problem } = await started('names');
  const there = await Store.open(root);
  const [ours, theirs] = [problem, there.get('2302A')!].map(({ tests }) => tests[1]);
  const again = async () => (await Store.open(root)).get('2302A')!.tests.slice(1).map(({ name, input }) => [name, input]);

  assert.equal(renameTest(problem.tests, 'mine', ' big\n n '), true);
  await store.save(problem);
  theirs.input = 'theirs';
  await there.save(there.get('2302A')!);
  assert.deepEqual(await again(), [['big n', 'theirs']], 'a name here and a text there are one test');

  await store.save(problem);
  assert.deepEqual([ours.name, ours.input], ['big n', 'theirs']);
  renameTest(there.get('2302A')!.tests, 'mine', '');
  await there.save(there.get('2302A')!);
  await store.save(problem);
  assert.deepEqual(await again(), [[undefined, 'theirs']], 'a name can go again');

  renameTest(there.get('2302A')!.tests, 'mine', 'there');
  await there.save(there.get('2302A')!);
  renameTest(problem.tests, 'mine', 'here');
  await store.save(problem);
  assert.deepEqual(await again(), [['here', 'theirs']], 'of two names, the last one saved');
});

test('a problem stays abandoned until someone takes it up again', async () => {
  const { root, store, problem } = await started('abandoned');
  const again = async () => (await Store.open(root)).get('2302A')!.abandoned;
  problem.abandoned = true;
  await store.save(problem);
  const there = await Store.open(root);
  const theirs = there.get('2302A')!;
  assert.equal(theirs.abandoned, true);
  assert.equal(theirs.source, problem.source);
  await store.merge(ref, page);
  assert.equal(await again(), true, 'loading it again changes nothing');

  delete theirs.abandoned;
  await there.save(theirs);
  const ours = store.get('2302A')!;
  ours.openedAt = 5;
  await store.save(ours);
  assert.equal(await again(), undefined, 'taken up in another window');
});

test('abandoned problems are not in progress and do not get suggested', async () => {
  const { store, problem } = await started('library');
  const values = new Map<string, unknown>();
  const memory = { get: (key: string, fallback: unknown) => values.get(key) ?? fallback, update: async (key: string, value: unknown) => void values.set(key, value) };
  const listed = { id: '2302A', contestId: 2302, index: 'A', name: 'Ooowl', rating: 800, tags: ['dp'], solvedCount: 1 };
  const catalog = { problems: [listed], progress: { ...emptyProgress('me'), problems: { '2302A': { tries: 2, last: Date.now() / 1000 } } }, get: () => listed, refOf: () => listed, solvedAt: () => undefined };
  const library = new Library(memory as never, catalog as never, () => store, () => 800, () => undefined, { due: () => [] } as never);
  assert.deepEqual(library.state().mine.map(({ group }) => group), ['started']);
  problem.abandoned = true;
  const state = library.state();
  assert.deepEqual([state.mine.map(({ group, local }) => [group, local]), state.suggested], [[['abandoned', true]], []]);
});

test('the order of tests survives what others do', async () => {
  const { root, store, problem } = await started('order');
  problem.tests.push(...['b', 'c'].map(id => ({ id, input: id, expected: '', sample: false })));
  await store.save(problem);
  const there = await Store.open(root);
  const theirs = there.get('2302A')!;
  const order = async () => (await Store.open(root)).get('2302A')!.tests.map(({ id }) => id).slice(1).join();

  theirs.tests = moveTests(theirs.tests, ['c'], 'mine')!;
  await there.save(theirs);
  problem.tests.find(({ id }) => id === 'b')!.input = 'new';
  await store.save(problem);
  assert.equal(await order(), 'c,mine,b', 'moved there and edited here');
  problem.tests = moveTests(problem.tests, ['c'])!;
  await store.save(problem);
  assert.equal(await order(), 'mine,b,c', 'moved here');
});

test('a problem that another window has started is not forgotten by this one', async () => {
  const root = join(folder, 'windows');
  const [here, there] = [await Store.open(root), await Store.open(root)];
  const known = await here.merge(ref, page);
  const problem = await there.merge(ref, page);
  problem.tests.push(own);
  await there.start(problem, '2302/A.py');
  known.tests.push({ ...own, id: 'failed' });
  await here.save(known);
  // This window had never heard of the other problem.
  const other = await there.merge({ ...ref, index: 'B' }, page);
  other.tests.push(own);
  await there.start(other, '2302/B.py');
  await here.merge({ ...ref, index: 'B' }, page);
  const again = await Store.open(root);
  assert.equal(again.get('2302A')!.source, '2302/A.py');
  assert.deepEqual(again.get('2302A')!.tests.slice(1).map(({ id }) => id).sort(), ['failed', 'mine']);
  assert.deepEqual([again.get('2302B')!.source, again.get('2302B')!.tests.at(-1)], ['2302/B.py', own]);
});

test('every damaged file with tests is kept', async () => {
  const { root, store, problem } = await started('damaged-twice');
  const file = join(root, '.codeforces/tests/2302/A.json');
  for (const text of ['<<<<<<< one', '<<<<<<< two']) {
    await writeFile(file, text);
    await store.reload();
    await store.save(problem);
  }
  assert.deepEqual([await readFile(`${file}.damaged`, 'utf8'), await readFile(`${file}.damaged-2`, 'utf8')], ['<<<<<<< one', '<<<<<<< two']);
});

test('tests come back once a damaged file is repaired', async () => {
  const { root, store } = await started('repaired');
  const file = join(root, '.codeforces/tests/2302/A.json');
  const text = await readFile(file, 'utf8');
  await writeFile(file, `<<<<<<< HEAD\n${text}`);
  await store.reload();
  await writeFile(file, text);
  const problem = store.get('2302A')!;
  await store.save(problem);
  assert.deepEqual(problem.tests.at(-1), own);
  assert.deepEqual((await Store.open(root)).get('2302A')!.source, '2302/A.py');
  assert.deepEqual(await readdir(join(root, '.codeforces/tests/2302')), ['A.json']);
});

test('notes typed while their file changes keep both', async () => {
  const { root, store, problem } = await started('typed');
  const file = join(root, '2302', 'A. Ooowl.problem');
  const put = (notes: string) => writeFile(file, `https://codeforces.com/contest/2302/problem/A\n\n${notes}`);
  await store.saveNotes(problem, 'one\ntwo');
  await put('one\nfrom Git\ntwo\n');
  await store.refreshNotes(join(root, '2302'));
  await store.saveNotes(problem, 'one\ntwo\nth', 'one\ntwo\n');
  // The rest was typed before the page heard of the change.
  await store.saveNotes(problem, 'one\ntwo\nthree', 'one\ntwo\nth');
  assert.equal(problem.notes, 'one\ntwo\nthree\n\nfrom Git\n');
  await store.saveNotes(problem, 'three', problem.notes);
  assert.equal((await Store.open(root)).get('2302A')!.notes, 'three\n', 'what is deleted stays deleted');

  await rm(file);
  await store.saveNotes(problem, 'three!', 'three\n');
  assert.match(await readFile(file, 'utf8'), /three!/);

  await put('three!\r\nfour\r\n');
  await store.refreshNotes(join(root, '2302'));
  await store.saveNotes(problem, 'three!\nfour\nfive', problem.notes);
  assert.equal(problem.notes, 'three!\nfour\nfive\n', 'line endings are no change');

  await put('changed');
  await writeNotes(file, ref, 'typed', 'old');
  assert.match(await readFile(file, 'utf8'), /problem\/A\n---\n\ntyped\n\nchanged\n$/);
});

test('notes that cannot be read are left alone', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const { root, store, problem } = await started('locked');
  const file = join(root, '2302', 'A. Ooowl.problem');
  await store.saveNotes(problem, 'mine');
  await chmod(file, 0);
  await store.refreshNotes(join(root, '2302'));
  await store.reload();
  await (await Store.open(root)).ensureQuestion(problem);
  await store.ensureQuestion(problem);
  assert.equal(problem.notes, 'mine\n');
  await assert.rejects(store.saveNotes(problem, 'new'), /EACCES/);
  await chmod(file, 0o600);
  assert.match(await readFile(file, 'utf8'), /mine/);
  assert.deepEqual(await readdir(join(root, '2302')), ['A. Ooowl.problem', 'A.py']);
});

test('notes in another encoding are put aside before they are written over', async () => {
  const { root, store, problem } = await started('encoding');
  const file = join(root, '2302', 'A. Ooowl.problem');
  const bytes = Buffer.concat([await readFile(file), Buffer.from([0xcf, 0xf0, 0xe8])]);
  await writeFile(file, bytes);
  await store.refreshNotes(join(root, '2302'));
  await store.saveNotes(problem, `${problem.notes}more`, problem.notes);
  assert.deepEqual(await readFile(`${file}.damaged`), bytes);
  assert.match(await readFile(file, 'utf8'), /more/);
});

test('of several files with the same question, a copy made by a sync service is not the one', async () => {
  const { root, store, problem } = await started('conflict');
  const put = (name: string) => join(root, '2302', name);
  await store.saveNotes(problem, 'mine');
  for (const name of ['A. Ooowl (conflicted copy).problem', 'A. Ooowl-PC.problem', '0. A. Ooowl.problem']) await writeFile(put(name), 'https://codeforces.com/contest/2302/problem/A\n\ncopy\n');
  await store.ensureQuestion(problem);
  assert.equal(problem.notes, 'mine\n');
  await rename(put('A. Ooowl.problem'), put('A.problem'));
  assert.equal((await store.findQuestion(problem))!.path, put('A.problem'));
});

test('a question that lost its address keeps its notes, whatever its name', async () => {
  const root = join(folder, 'no-address');
  const store = await Store.open(root);
  for (const contestId of [1, 2]) await store.start(await store.merge({ contestId, index: 'A' }, page), `${contestId}A.py`);
  await writeFile(join(root, 'A. Ooowl (2A).problem'), 'only notes');
  await store.ensureQuestion(store.get('2A')!);
  assert.equal(await readFile(join(root, 'A. Ooowl (2A).problem'), 'utf8'), '---\nurl: https://codeforces.com/contest/2/problem/A\n---\n\nonly notes\n');
});

test('an empty contest file is filled in again', async () => {
  const { root, store, problem } = await started('empty-contest');
  await writeFile(join(root, '2302', '.contest'), '');
  await store.saveContest(problem);
  assert.equal(await store.findContest(2302), join(root, '2302', '.contest'));
});

test('a change to many questions reads their folder once', async () => {
  const { root, store } = await started('checkout');
  await writeFile(join(root, '2302', 'A. Ooowl.problem'), 'https://codeforces.com/contest/2302/problem/A\n\npulled\n');
  const [first, second] = [1, 2].map(() => store.refreshNotes(join(root, '2302')));
  assert.equal(await Promise.race([first, second]), false, 'the second has nothing to do');
  assert.equal(await first, true);
  assert.equal(store.get('2302A')!.notes, 'pulled\n');
});

test('long names from several variables still fit', () => {
  const problem: Problem = { contestId: 104000, index: 'A', id: '104000A', name: 'Я'.repeat(80), contestName: '🤡'.repeat(80), tests: [] };
  for (const part of sourceFor('${contestName} ${name} ${name}/${contest} ${contestName} ${index}. ${name}', problem, '.cpp').split('/')) {
    assert.ok(Buffer.byteLength(part) <= 210, String(Buffer.byteLength(part)));
    assert.ok(!part.includes('\ufffd'));
  }
});

test('a contest number and a letter with something between them name a solution', async () => {
  const root = join(folder, 'apart');
  await mkdir(root, { recursive: true });
  for (const id of ['1A', '2A', '92101']) await writeFile(join(root, `${id}.problem`), id === '92101' ? 'https://codeforces.com/contest/921/problem/01\n' : `https://codeforces.com/contest/${id[0]}/problem/A\n`);
  const store = await Store.open(root);
  const found = async (name: string) => (await store.recover(join(root, name)))?.id;
  assert.equal(await found('2-A.py'), '2A');
  assert.equal(await found('1_a_owls.py'), '1A');
  assert.equal(await found('921 01.py'), '92101');
});

test('the number of a problem is no part of its name', async () => {
  const store = await Store.open(join(folder, 'numbers'));
  const name = async (index: string, title: string) => (await store.merge({ contestId: 921, index }, { ...page, name: title })).name;
  assert.equal(await name('01', '01. Labyrinth-1'), 'Labyrinth-1');
  assert.equal(await name('A1', 'A1. Owls (easy)'), 'Owls (easy)');
  assert.equal(await name('B', 'B. 3. 2. 1.'), '3. 2. 1.');
});

test('a folder behind a link is recognised even if it was not there at the start', { skip: process.platform === 'win32' }, async () => {
  const { root } = await started('drive');
  const link = join(folder, 'link');
  const store = await Store.open(link);
  await symlink(root, link);
  await store.reload();
  for (const path of [root, link]) assert.equal(store.findByFile(join(path, '2302', 'A.py'))?.id, '2302A');
});
