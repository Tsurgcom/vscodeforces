import assert from 'node:assert/strict';
import { test } from 'node:test';
import { casesOfOutput } from '../webview/cases';

test('sample outputs that Codeforces marks', () => {
  assert.deepEqual(casesOfOutput([0, 1, 1, 2, 2], [1, 2, 2], 'YES\nNO\n3'), [1, 2, 2]);
  // The first case prints nothing.
  assert.deepEqual(casesOfOutput([0, 1, 2], [2], 'NO'), [2]);
});

test('sample outputs without marks', () => {
  assert.deepEqual(casesOfOutput([0, 1, 1, 2, 2, 3], [], 'YES\nNO\nNO'), [1, 2, 3]);
  assert.equal(casesOfOutput([0, 1, 1, 2, 2, 3], [], 'YES\n1 2\nNO\nNO'), undefined);
  assert.equal(casesOfOutput([0, 1, 2, 3], [], 'YES\n\nNO'), undefined);
});

test('samples without several cases', () => {
  assert.equal(casesOfOutput([0, 1, 1, 1], [1, 1], '1\n0'), undefined);
  assert.equal(casesOfOutput([], [], '1\n0'), undefined);
});
