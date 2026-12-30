import { type RunState, type TestCase, isRejected } from './model';

/**
 * Whether the tests speak against submitting. `sure` is false as long as another run
 * could tell more. `doubt` is what to warn about, if there is anything.
 */
export function testVerdict(id: string, tests: TestCase[], run: RunState): { sure: boolean; doubt?: string } {
  if (!tests.length) return { sure: true };
  if (run.phase === 'compile-error') return { sure: true, doubt: `${id} doesn't compile.` };
  const results = run.phase === 'done' ? run.results : {};
  const ran = tests.filter(({ id }) => results[id] && results[id].outcome !== 'stopped');
  // A test without an expected output only runs. It can neither pass nor fail.
  const failed = ran.filter(({ id }) => isRejected(results[id])).length;
  if (failed) {
    const doubt = tests.length === 1 ? `${id} fails its test.` : `${id} fails ${failed} of ${tests.length} tests.`;
    return { sure: ran.length === tests.length, doubt };
  }
  if (ran.length < tests.length) return { sure: false, doubt: `Not all tests of ${id} have been run.` };
  const broken = ran.some(({ id }) => /-failed$/.test(results[id].outcome));
  return { sure: true, doubt: broken ? `Your checker or judge failed, so it's unclear whether ${id} is right.` : undefined };
}
