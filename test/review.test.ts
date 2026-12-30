import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Memento } from 'vscode';
import type { ApiSubmission, CatalogProblem } from '../src/api';
import { addSubmissions, emptyProgress } from '../src/progress';
import { ReviewList, reviewOf } from '../src/review';
import { suggest } from '../src/suggest';

const DAY = 86400;
const NOW = 1_800_000_000;
const resolve = (contestId: number, index: string) => `${contestId}${index}`;
const ago = (days: number) => NOW - days * DAY;

let nextId = 1;
const send = (id: string, verdict: string, daysAgo: number): ApiSubmission => ({
  id: nextId++, verdict, creationTimeSeconds: ago(daysAgo), author: { participantType: 'PRACTICE' },
  problem: { contestId: parseInt(id, 10), index: id.replace(/^\d+/, ''), name: id, tags: [] },
  programmingLanguage: '', passedTestCount: 0, timeConsumedMillis: 0, memoryConsumedBytes: 0,
});
const wrong = (id: string, count: number, daysAgo: number) => Array.from({ length: count }, () => send(id, 'WRONG_ANSWER', daysAgo));
const review = (submissions: ApiSubmission[], editorials: number[] = [], firstDays = 7) => {
  const progress = emptyProgress('me');
  addSubmissions(progress, submissions, resolve);
  const found = reviewOf(progress.problems['1A'], editorials.map(ago), NOW, firstDays);
  return found && { inDays: Math.round((found.due - NOW) / DAY), reason: found.reason };
};

test('what comes back, when and why', () => {
  assert.equal(review([]), undefined);
  assert.equal(review([...wrong('1A', 2, 9), send('1A', 'OK', 9)]), undefined, 'two wrong tries are nothing special');
  assert.equal(review(wrong('1A', 5, 9)), undefined, 'unsolved ones are in progress');
  assert.deepEqual(review([...wrong('1A', 4, 9), send('1A', 'OK', 9)]), { inDays: -2, reason: 'Solved after 4 wrong tries, 9 days ago' });
  assert.deepEqual(review([send('1A', 'OK', 9)], [10]), { inDays: -2, reason: 'Solved after opening the editorial, 9 days ago' });
  assert.equal(review([send('1A', 'OK', 9)], [8]), undefined, 'reading up afterwards');
  assert.deepEqual(review([], [8]), { inDays: -1, reason: 'You opened the editorial 8 days ago and have not solved it since' });
});

test('each solve buys more time', () => {
  const bad = [...wrong('1A', 3, 100), send('1A', 'OK', 100)];
  assert.equal(review([...bad, send('1A', 'OK', 99)])?.inDays, -92, 'too soon to count');
  assert.deepEqual(review([...bad, send('1A', 'OK', 90)]), { inDays: -69, reason: 'Solved after 3 wrong tries, and again 3 months ago' });
  assert.equal(review([...bad, send('1A', 'OK', 90), send('1A', 'OK', 65)])?.inDays, -2);
  assert.equal(review([...bad, send('1A', 'OK', 90), send('1A', 'OK', 65), send('1A', 'OK', 1)]), undefined, 'learned');
  assert.deepEqual(
    review([...bad, send('1A', 'OK', 90), send('1A', 'OK', 30)], [31]),
    { inDays: -23, reason: 'Solved after opening the editorial, 4 weeks ago' },
    'needed help once more',
  );
});

test('the waits follow the setting', () => {
  const bad = [...wrong('1A', 3, 100), send('1A', 'OK', 100)];
  assert.equal(review(bad, [], 30)?.inDays, -70);
  assert.equal(review([...bad, send('1A', 'OK', 60)], [], 30)?.inDays, 30, 'three times as long');
  assert.equal(review([...bad, send('1A', 'OK', 60)], [], 50)?.inDays, -10, 'too soon to count');

  let days = 7;
  const { reviews } = list({ '1A': [ago(8)] }, () => days);
  const due = () => reviews.due(emptyProgress('me'), () => false, '', NOW).length;
  assert.equal(due(), 1);
  days = 9;
  assert.equal(due(), 0);
  days = 0;
  assert.equal(due(), 0);
  days = -3;
  assert.equal(due(), 0);
});

const list = (editorials: Record<string, number[]> = {}, firstDays = () => 7) => {
  let stored: unknown = editorials;
  const memory = { get: () => stored, update: async (_: string, value: unknown) => void (stored = value) } as unknown as Memento;
  let changes = 0;
  return { stored: () => stored, changes: () => changes, reviews: new ReviewList(memory, id => (id === '2A' ? '1C' : id), () => changes++, firstDays) };
};
const problem = (id: string, rating: number): CatalogProblem => ({
  id, contestId: parseInt(id, 10), index: id.replace(/^\d+/, ''), name: id, rating, tags: ['dp'], solvedCount: 1000,
});

test('years of submissions give a few reviews, not hundreds', () => {
  const progress = emptyProgress('me');
  const ids = Array.from({ length: 700 }, (_, i) => `${i + 1}A`);
  addSubmissions(progress, ids.flatMap((id, i) => [...wrong(id, 3, 3 * i), send(id, 'OK', 3 * i)]), resolve);
  const { reviews } = list();
  const due = (seed: string, skip = (_: string) => false, now = NOW) => reviews.due(progress, skip, seed, now).map(({ id }) => id);
  const first = due('monday');
  assert.equal(first.length, 3);
  assert.ok(first.every(id => parseInt(id, 10) < 25), 'only from the last two months');
  assert.notDeepEqual(due('tuesday'), first);
  assert.ok(!due('monday', id => id === first[0]).includes(first[0]));
  assert.deepEqual(due('monday', undefined, NOW + 200 * DAY), [], 'nothing waits for ever');
  assert.deepEqual(reviews.due(emptyProgress('me'), () => false, '', NOW), []);
});

test('opened editorials are remembered once a day, under the number in the problemset', async () => {
  const { reviews, stored, changes } = list();
  await reviews.editorialOpened('2A', ago(8));
  await reviews.editorialOpened('2A', ago(8) + 60);
  assert.deepEqual(stored(), { '1C': [ago(8)] });
  assert.equal(changes(), 1);
  assert.deepEqual(reviews.due(emptyProgress('me'), () => false, '', NOW).map(({ id }) => id), ['1C']);
  assert.deepEqual(reviews.due(emptyProgress(''), () => false, '', NOW), [], 'without a handle nobody knows what was solved');
});

test('reviews are mixed with the other suggestions', () => {
  const progress = emptyProgress('me');
  addSubmissions(progress, wrong('5A', 2, 20), resolve);
  const problems = Array.from({ length: 20 }, (_, i) => problem(`${i + 1}A`, 1000 + 50 * i));
  const reviews = [{ id: '5A', reason: 'again' }, { id: '99Z', reason: 'not in the problemset' }];
  const { unfinished, fresh } = suggest({ problems, progress, level: 1400, skip: () => false, reviews, seed: '', now: NOW, contestName: () => undefined });
  assert.deepEqual(unfinished, [], 'nothing twice');
  assert.equal(fresh[0].id, '5A');
  assert.equal(fresh[0].reason, 'again');
  assert.ok(fresh.length > 3);
});
