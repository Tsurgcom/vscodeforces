import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type ApiSubmission, failedTest } from '../src/api';
import { type Material, pickEditorial } from '../src/editorial';
import { readFailedTest } from '../src/failed';
import type { TestCase } from '../src/model';
import { bringBack, isShortened, type JudgedAnswer, testFrom } from '../src/protocol';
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

test('reads the failed test from the data', () => {
  const protocol = {
    source: 'print(1)', testCount: '7', 'accepted#6': 'true', 'input#6': 'no', 'accepted#7': 'false', 'rejected#7': 'true',
    'input#7': '1 2\r\n', 'answer#7': '3\r\n', 'checkerStdoutAndStderr#7': 'wrong answer\r\n',
  };
  assert.deepEqual(testFrom(protocol, 7), { number: 7, input: '1 2\r\n', answer: '3\r\n', comment: 'wrong answer\r\n' });
  assert.equal(testFrom(protocol, 6), undefined);
  assert.equal(testFrom({ source: 'print(1)', testCount: '0' }, 7), undefined);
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

test('adds a whole test once and never a shortened one', () => {
  const comment = "wrong answer 1st numbers differ - expected: '4', found: '2'\r\n";
  assert.deepEqual(bringBack([sample], { number: 7, input: '2\r\n1 3\r\n', answer: '4\r\n', comment }), {
    test: { input: '2\n1 3\n', expected: '4\n', sample: false, judgeTest: 7 },
    note: `Checker: ${comment.trim()}`,
  });
  assert.equal(bringBack([sample], { number: 1, input: '3\r\n1 2 3 \r\n', answer: '6' }).test, undefined);
  assert.deepEqual(bringBack([sample], { number: 9, input: `100000\n${long}...`, answer: '4', comment }), {
    test: undefined,
    note: `Test 9 is too long to fetch. Checker: ${comment.trim()}`,
  });
  const cut = bringBack([sample], { number: 9, input: '100000', answer: `${long}...` });
  assert.equal(cut.test?.expected, '', 'half an answer would call every output wrong');
  assert.equal(cut.note, 'The expected output of test 9 is too long to fetch.');
});

test('stays quiet about what Codeforces hides', () => {
  assert.deepEqual(bringBack([sample], { number: 7 }), { test: undefined, note: undefined });
  assert.deepEqual(bringBack([sample], { number: 7, input: '', answer: '', comment: '' }), { test: undefined, note: undefined });
  assert.equal(bringBack([], { number: 7, input: '42\n' }, true).test, undefined, 'the input of an interactive problem is for the judge');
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
      ready: true, loaded: true, checking: false, sent: false, unproven: false, problems: [], hasForm: false,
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
    const answer: JudgedAnswer = ++this.asked < 3 ? { waiting: true } : { waiting: false, test: { number: 7, input: '1' } };
    return answer as T;
  }
}

test('waits for the page to answer', async () => {
  const page = new Page('me');
  assert.equal((await readFailedTest(page, URL_, 77, 7, { handle: 'me', password: async () => undefined }, 1))?.input, '1');
  assert.deepEqual(page.log, []);
});

test('signs in with a saved password and goes back, or else gives up', async () => {
  const page = new Page(undefined);
  assert.equal((await readFailedTest(page, URL_, 77, 7, { handle: 'me', password: async () => 'saved' }, 1))?.number, 7);
  assert.equal(page.log.at(-1), '/contest/4/submission/77');
  await assert.rejects(readFailedTest(new Page(undefined), URL_, 77, 7, { handle: 'me', password: async () => undefined }, 1), NeedsPerson);
});

test('a submission one may not look at is asked for twice at most', async () => {
  const page = new Page('me', false);
  assert.equal(await readFailedTest(page, URL_, 77, 7, { handle: 'me', password: async () => undefined }, 1), undefined);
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
