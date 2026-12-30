import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Batch, agreement } from '../src/batch';

test('what the user agrees to', () => {
  assert.equal(agreement(['4A. Watermelon'], []), '4A. Watermelon');
  assert.equal(agreement(['4A. Watermelon', '4B. Exam'], ['4C fails its test.'], 'me'), 'As me:\n4A. Watermelon\n4B. Exam\n\nNot submitted:\n4C fails its test.');
});

test('verdicts of several submissions', () => {
  const batch = new Batch(['4A', '4B', '4C', '4D']);
  batch.settle('4A', true, 'Accepted');
  batch.settle('4B', false, 'Wrong answer on test 2');
  assert.ok(!batch.awaits('4A') && batch.awaits('4C') && !batch.awaits('9Z'));
  // The first verdict counts: a later one belongs to another submission.
  batch.settle('4B', true, 'Accepted');
  batch.drop('4C');
  assert.equal(batch.isDone, false);
  batch.settle('4D', false, 'You have submitted exactly the same code before.');
  assert.ok(batch.isDone);
  assert.deepEqual(batch.summary(), {
    good: false,
    text: '1 of 3 solutions was accepted. 4B: Wrong answer on test 2. 4D: You have submitted exactly the same code before.',
  });
});

test('everything was accepted, or nothing is left', () => {
  const batch = new Batch(['4A', '4B']);
  for (const id of ['4A', '4B']) batch.settle(id, true, 'Accepted');
  assert.deepEqual(batch.summary(), { good: true, text: 'All 2 solutions were accepted.' });
  const empty = new Batch(['4A']);
  empty.drop('4A');
  assert.ok(empty.isDone);
  assert.equal(empty.summary(), undefined);
});
