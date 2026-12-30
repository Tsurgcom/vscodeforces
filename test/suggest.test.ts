import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiSubmission, CatalogProblem } from '../src/api';
import { type Progress, addSubmissions, emptyProgress } from '../src/progress';
import { type SuggestInput, estimateLevel, suggest } from '../src/suggest';

const DAY = 86400;
const NOW = 1_800_000_000;
const resolve = (contestId: number, index: string) => `${contestId}${index}`;

const problem = (contestId: number, index: string, rating: number, ...tags: string[]): CatalogProblem => ({
  id: `${contestId}${index}`, contestId, index, name: `P${contestId}${index}`, rating, tags, solvedCount: 1000,
});
let nextId = 1;
const sent = (p: CatalogProblem, verdict: string | undefined, daysAgo = 1, participantType = 'PRACTICE'): ApiSubmission => ({
  id: nextId++, verdict, creationTimeSeconds: NOW - daysAgo * DAY, author: { participantType },
  problem: { contestId: p.contestId, index: p.index, name: p.name, tags: [] },
  programmingLanguage: '', passedTestCount: 0, timeConsumedMillis: 0, memoryConsumedBytes: 0,
});

test('progress counts each submission once', () => {
  const progress = emptyProgress('me');
  const a = problem(1, 'A', 800);
  const history = [
    sent(a, 'WRONG_ANSWER', 9, 'CONTESTANT'),
    sent(a, 'COMPILATION_ERROR', 8),
    sent(a, 'TIME_LIMIT_EXCEEDED', 7),
    sent(a, 'OK', 6),
    sent(a, 'WRONG_ANSWER', 5),
    sent(a, undefined, 4),
  ];
  addSubmissions(progress, [...history].reverse(), resolve);
  addSubmissions(progress, history, resolve);
  assert.equal(progress.problems['1A'].tries, 2, 'compile errors and tries after solving do not count');
  assert.equal(progress.problems['1A'].solved, NOW - 6 * DAY);
  assert.deepEqual(progress.contests, { 1: NOW - 9 * DAY });
});

/** 30 rounds of 8 problems. dp and graphs are equally common everywhere. */
const problems = Array.from({ length: 30 }, (_, c) =>
  Array.from({ length: 8 }, (_, i) => problem(100 + c, 'ABCDEFGH'[i], 1000 + i * 200, (c + i) % 2 ? 'dp' : 'graphs')),
).flat();

const input = (progress: Progress, more: Partial<SuggestInput> = {}): SuggestInput => ({
  problems, progress, level: 1400, skip: () => false, seed: 'monday', now: NOW, contestName: () => undefined, ...more,
});

test('level', () => {
  const progress = emptyProgress('me');
  assert.equal(estimateLevel(undefined, problems, progress), 800);
  assert.equal(estimateLevel(1949, problems, progress), 1900);
  assert.equal(estimateLevel(4009, problems, progress), 3500);
  addSubmissions(progress, problems.filter(p => p.rating === 1600).map(p => sent(p, 'OK')), resolve);
  assert.equal(estimateLevel(undefined, problems, progress), 1600);
});

test('suggestions come from the history', () => {
  const progress = emptyProgress('me');
  const graphs = problems.filter(p => p.tags.includes('graphs') && p.rating! >= 1200 && p.rating! <= 1400);
  const round = problems.filter(p => p.contestId === 101);
  addSubmissions(progress, [
    ...graphs.slice(0, 25).filter(p => p.contestId !== 101 && p.contestId !== 129).map(p => sent(p, 'OK', 30)),
    ...round.slice(0, 2).map(p => sent(p, 'OK', 20, 'CONTESTANT')),
    sent(problems.find(p => p.id === '129C')!, 'WRONG_ANSWER', 3),
    sent(problems.find(p => p.id === '129C')!, 'WRONG_ANSWER', 3),
    sent(problems.find(p => p.id === '128H')!, 'WRONG_ANSWER', 4),
  ], resolve);
  const { unfinished, fresh } = suggest(input(progress, { contestName: () => 'Round 101' }));

  assert.deepEqual(unfinished, [
    { id: '129C', last: NOW - 3 * DAY, reason: '2 tries, 3 days ago' },
    { id: '128H', last: NOW - 4 * DAY, reason: '1 try, 4 days ago' },
  ], 'what was started stays listed, whatever its rating');
  assert.equal(fresh.find(item => item.id === '101C')?.reason, 'Next unsolved problem in Round 101');
  assert.ok(fresh.some(item => item.reason === 'You have solved few dp problems at this rating'));
  const ratings = fresh.map(({ id }) => problems.find(p => p.id === id)!.rating!);
  assert.deepEqual(ratings, [...ratings].sort((a, b) => a - b), 'easiest first');

  const ids = [...unfinished, ...fresh].map(item => item.id);
  assert.equal(new Set(ids).size, ids.length, 'nothing twice');
  for (const id of ids) assert.ok(!progress.problems[id]?.solved, `${id} is not solved yet`);
});

test('suggestions are steady for a seed, change with it, and respect dismissals', () => {
  const progress = emptyProgress('me');
  const ids = (more?: Partial<SuggestInput>) => suggest(input(progress, more)).fresh.map(item => item.id);
  const first = ids();
  assert.ok(first.length >= 5);
  assert.deepEqual(ids(), first);
  assert.notDeepEqual(ids({ seed: 'tuesday' }), first);
  assert.ok(!ids({ skip: id => id === first[0] }).includes(first[0]));
  assert.deepEqual(suggest(input(progress, { level: 3500 })), { unfinished: [], fresh: [] });
});
