import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiSubmission } from '../src/api';
import type { Problem, SubmissionState } from '../src/model';
import { SubmissionTracker } from '../src/submissions';

const problem: Problem = { id: '4A', contestId: 4, index: 'A', name: 'Watermelon', tests: [] };
const submission = (id: number, verdict?: string, index = 'A'): ApiSubmission => ({
  id,
  verdict,
  contestId: 4,
  creationTimeSeconds: 0,
  problem: { contestId: 4, index, name: '', tags: [] },
  programmingLanguage: '',
  passedTestCount: 2,
  timeConsumedMillis: 46,
  memoryConsumedBytes: 1048576,
});

async function track(answers: (ApiSubmission[] | Error)[], patience = 1000) {
  const states: SubmissionState[] = [];
  const submissions = async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const tracker = new SubmissionTracker({ submissions }, state => states.push(state), 5, patience);
  await tracker.follow(problem, 'me', 100);
  return states.map(state => `${state.phase}: ${state.text}`);
}

test('follows a submission to its verdict and survives a failed request', async () => {
  const old = submission(100, 'OK');
  const states = await track([
    [old],
    new Error('offline'),
    [submission(101, 'WRONG_ANSWER', 'B'), old],
    [submission(102, 'TESTING'), old],
    [submission(102, 'WRONG_ANSWER'), old],
  ]);
  assert.deepEqual(states, [
    'waiting: Press Submit on the Codeforces page',
    'judging: Running on test 3',
    'rejected: Wrong answer on test 3',
  ]);
});

test('gives up when nothing was submitted', async () => {
  const states = await track([[submission(100, 'OK')]], 40);
  assert.equal(states.at(-1), 'gave-up: No submission seen');
});

test('a submission that was sent does not ask to press Submit', async () => {
  const states: SubmissionState[] = [];
  const submissions = async () => [submission(101, 'OK'), submission(100, 'WRONG_ANSWER')];
  const tracker = new SubmissionTracker({ submissions }, state => states.push(state), 5, 1000);
  assert.equal(await tracker.find(problem, 'me', 100), 101);
  assert.equal(await tracker.find(problem, 'me', 101), undefined);
  await tracker.follow(problem, 'me', 100, true);
  assert.deepEqual(states.map(state => `${state.phase}: ${state.text}`), ['judging: Submitted', 'accepted: Accepted']);
});
