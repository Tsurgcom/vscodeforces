import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type ApiSubmission, failedTest } from '../src/api';
import { type Material, pickEditorial } from '../src/editorial';
import { readJudged } from '../src/failed';
import type { TestCase } from '../src/model';
import { bringBack, isShortened, type JudgedAnswer, testsFrom } from '../src/protocol';
import { NeedsPerson, type PageState, type Visit } from '../src/session';
import { Store } from '../src/store';

const sample: TestCase = { id: 's', input: '3\n1 2 3\n', expected: '6\n', sample: true };
const long = Array.from({ length: 120 }, (_, i) => i + 1).join(' ');

test('knows which verdicts come from a test', () => {
  const submission = (verdict?: string) => ({ verdict, passedTestCount: 6 }) as ApiSubmission;
  assert.equal(failedTest(submission('WRONG_ANSWER')), 7);
  assert.equal(failedTest(submission('IDLENESS_LIMIT_EXCEEDED')), 7);
  assert.equal(failedTest(submission('COMPILATION_ERROR')), undefined);
  assert.equal(failedTest(submission('OK')), undefined);
  assert.equal(failedTest(submission(undefined)), undefined);
});

test('reads all tests from the data', () => {
  const protocol = {
    source: 'print(1)', testCount: '10', 'accepted#10': 'false', 'input#10': '1 2\r\n', 'answer#10': '3\r\n', 'output#10': '4\r\n',
    'checkerStdoutAndStderr#10': 'wrong answer\r\n', 'accepted#9': 'true', 'input#9': '5', 'answer#9': '5', 'verdict#8': 'OK', 'input#8': '1',
  };
  const tests = testsFrom(protocol);
  assert.deepEqual(tests.map(({ number, passed }) => [number, passed]), [[8, true], [9, true], [10, false]]);
  assert.deepEqual(tests[2], { number: 10, passed: false, input: '1 2\r\n', answer: '3\r\n', output: '4\r\n', comment: 'wrong answer\r\n' });
  assert.deepEqual(testsFrom({ source: 'print(1)', testCount: '0' }), []);
});

test('tells shortened data from a grid of dots', () => {
  assert.ok(isShortened(`100000\n${long}...`));
  assert.ok(isShortened(`100000\r\n${long} ...\r\n`));
  assert.ok(isShortened('5\n1 2 3...'));
  assert.ok(isShortened('1 3\n...'));
  assert.ok(isShortened(`100 3\n${'#..\n'.repeat(100)}...`), 'in long data it cannot be told');
  assert.ok(!isShortened('3 3\n#.#\n...\n'));
  assert.ok(!isShortened('3\n1 2 3\n'));
});

const failedAt = (number: number, parts: object) => [{ number, passed: false, ...parts }];

test('adds a whole test once and never a shortened one', () => {
  const comment = "wrong answer 1st numbers differ - expected: '4', found: '2'";
  const how = { failed: 7, which: 'failed' } as const;
  assert.deepEqual(bringBack([sample], failedAt(7, { input: '2\r\n1 3\r\n', answer: '4\r\n', output: '2\r\n', comment: `${comment}\r\n` }), how), {
    tests: [{ input: '2\n1 3\n', expected: '4\n', sample: false, judgeTest: 7 }],
    failure: { number: 7, input: '2\r\n1 3\r\n', expected: '4\r\n', output: '2\r\n', comment },
    note: undefined,
  });
  assert.deepEqual(bringBack([sample], failedAt(7, { input: '3\r\n1 2 3 \r\n', answer: '6' }), how).tests, []);
  const large = bringBack([sample], failedAt(7, { input: `100000\n${long}...`, answer: '4' }), how);
  assert.deepEqual([large.tests, large.note, large.failure?.expected], [[], 'Test 7 is too long to add.', '4']);
  const cut = bringBack([sample], failedAt(7, { input: '100000', answer: `${long}...` }), how);
  assert.equal(cut.tests[0].expected, '', 'half an answer would call every output wrong');
  assert.equal(cut.note, 'The expected output of test 7 is too long to add.');
});

test('adds the tests that passed as well, unless the user wants fewer', () => {
  const judged = [
    { number: 1, passed: true, input: '3\n1 2 3', answer: '6' },
    { number: 2, passed: true, input: '1\n5', answer: '5' },
    { number: 3, passed: true, input: ' 1 5 ', answer: '5' },
    { number: 4, passed: true, input: `9\n${long}...`, answer: '5' },
    { number: 5, passed: true, input: '8', answer: `${long}...` },
    { number: 6, passed: false, input: '2\n1 1', answer: '2' },
  ];
  const added = (which: 'all' | 'failed' | 'none', failed?: number) => bringBack([sample], judged, { failed, which }).tests.map(({ judgeTest }) => judgeTest);
  assert.deepEqual([added('all', 6), added('failed', 6), added('none', 6), added('all')], [[2, 6], [6], [], [2, 6]]);
  assert.equal(bringBack([sample], judged, { failed: 6, which: 'all' }).note, 'Added 2 tests from Codeforces.');
  assert.equal(bringBack([sample], judged, { failed: 6, which: 'none' }).failure?.input, '2\n1 1', 'what failed is shown in any case');
});

test('stays quiet about what Codeforces hides', () => {
  const nothing = { tests: [], failure: undefined, note: undefined };
  assert.deepEqual(bringBack([sample], failedAt(7, {}), { failed: 7, which: 'all' }), nothing);
  assert.deepEqual(bringBack([sample], failedAt(7, { input: '', answer: '', comment: '' }), { failed: 7, which: 'all' }), nothing);
  assert.deepEqual(bringBack([], failedAt(7, { input: '42\n', answer: '1' }), { failed: 7, which: 'all', interactive: true }).tests, [], 'the input of an interactive problem is for the judge');
});

test('problems from before keep loading, and the number of a test is saved', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cf-'));
  const store = await Store.open(root);
  await store.save({ id: '4A', contestId: 4, index: 'A', name: 'Watermelon', tests: [sample, { ...sample, id: 'x', sample: false, judgeTest: 7 }] });
  const { tests } = (await Store.open(root)).get('4A')!;
  assert.equal(tests[0].judgeTest, undefined);
  assert.equal(tests[1].judgeTest, 7);
  const url = 'https://codeforces.com/contest/4/problem/A';
  const again = await store.merge({ contestId: 4, index: 'A' }, { url, name: 'A. Watermelon', editorial: 'https://codeforces.com/blog/entry/1', tests: [sample] });
  assert.equal(again.tests[1].judgeTest, 7);
  assert.equal((await store.merge({ contestId: 4, index: 'A' }, { url, name: 'A. Watermelon', tests: [] })).editorial, 'https://codeforces.com/blog/entry/1');
  await rm(root, { recursive: true });
});

const URL_ = 'https://codeforces.com/contest/4/submission/77';

/** A submission page that answers after a while, for those who may see it. */
class Page implements Visit {
  log: string[] = [];
  path = '/contest/4/submission/77';
  asked = 0;
  constructor(
    public handle: string | undefined,
    private readonly allowed = true,
  ) {}
  async state(): Promise<PageState> {
    if (/submission/.test(this.path) && (!this.handle || !this.allowed)) this.path = '/';
    return {
      ready: true, loaded: true, checking: false, sent: false, proof: 'none', proofRefused: false, problems: [], hasForm: false,
      path: this.path, handle: this.handle, signedOut: !this.handle, signInForm: this.path === '/enter',
    };
  }
  async go(url: string) {
    this.path = new URL(url).pathname;
    this.log.push(this.path);
  }
  async run<T>(expression: string): Promise<T> {
    if (expression.includes('signIn')) return (this.handle = 'me'), (this.path = '/'), true as T;
    assert.equal(expression, 'CodeforcesPage.judged({"submissionId":77,"number":7})');
    const answer: JudgedAnswer = ++this.asked < 3 ? { waiting: true } : { waiting: false, tests: [{ number: 7, passed: false, input: '1' }] };
    return answer as T;
  }
}

test('waits for the page to answer', async () => {
  const page = new Page('me');
  assert.equal((await readJudged(page, URL_, { submissionId: 77, number: 7 }, { handle: 'me', password: async () => undefined }, 1))?.tests?.[0].input, '1');
  assert.deepEqual(page.log, []);
});

test('signs in with a saved password and goes back, or else gives up', async () => {
  const page = new Page(undefined);
  assert.equal((await readJudged(page, URL_, { submissionId: 77, number: 7 }, { handle: 'me', password: async () => 'saved' }, 1))?.tests?.[0].number, 7);
  assert.equal(page.log.at(-1), '/contest/4/submission/77');
  await assert.rejects(readJudged(new Page(undefined), URL_, { submissionId: 77, number: 7 }, { handle: 'me', password: async () => undefined }, 1), NeedsPerson);
});

test('a submission one may not look at is asked for twice at most', async () => {
  const page = new Page('me', false);
  assert.equal(await readJudged(page, URL_, { submissionId: 77, number: 7 }, { handle: 'me', password: async () => undefined }, 1), undefined);
  assert.deepEqual(page.log, ['/contest/4/submission/77']);
});

test('picks the editorial among the materials of real rounds', () => {
  const material = (text: string, title = '', url = `https://codeforces.com/blog/entry/${text.length}`): Material => ({ url, text, title });
  const announcement = material('Announcement (en)', 'Codeforces Round 937 (Div. 4)');
  assert.equal(pickEditorial([announcement, material('Tutorial (en)', 'Codeforces Round 937 (Div. 4) Editorial', 'https://a/')]), 'https://a/');
  assert.equal(pickEditorial([material('Good Bye 2026 (en)'), material('Good Bye 2026 Editorial (en)', '', 'https://b/')]), 'https://b/');
  assert.equal(pickEditorial([material('Tutorial (ru)'), material('Video Tutorial (en)'), material('Tutorial (en)', '', 'https://c/')]), 'https://c/');
  assert.equal(pickEditorial([material('Announcement #1 (en)', 'Announcement and tutorial'), material('Codeforces Round #143')]), undefined);
  assert.equal(pickEditorial([]), undefined);
});
