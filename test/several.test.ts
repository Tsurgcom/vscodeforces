import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byContest, lines, named } from '../src/several';

test('problems by contest', () => {
  const ref = (contestId: number, index: string) => ({ contestId, index });
  const groups = byContest([ref(4, 'C'), ref(1, 'A'), ref(4, 'A')]);
  assert.deepEqual(groups.map(group => group.map(({ contestId, index }) => `${contestId}${index}`)), [['4C', '4A'], ['1A']]);
});

test('names of several things', () => {
  assert.equal(named(['4A', '4B', '1A'], 'problems'), '4A, 4B, and 1A');
  assert.equal(named(['a', 'b', 'c'], 'files', 2), '3 files');
  assert.equal(lines(['a', 'b', 'c'], 2), 'a\nb\nc', 'no line is saved by leaving out one');
  assert.equal(lines(['a', 'b', 'c', 'd'], 2), 'a\nb\nand 2 more');
});
