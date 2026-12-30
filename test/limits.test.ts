import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Token, findLimits, variableOf } from '../webview/limits';

/** Writes tokens the way Codeforces does: text with $formulas$. */
const line = (source: string): Token[] => source.split(/(\$[^$]+\$)/).filter(Boolean).map(part => (part.startsWith('$') ? { tex: part.slice(1, -1) } : { text: part }));
const limits = (...lines: string[]) => findLimits(lines.map(line)).map(({ tex, about, total }) => `${total ? 'total ' : ''}${tex} [${about}]`);

test('limits in formulas', () => {
  assert.deepEqual(
    limits(
      'The first line contains $t$ ($1 \\le t \\le 10^4$).',
      'Then $n$ and $k$ ($2 \\le k \\le n \\le 2 \\cdot 10^5$), and $a_1, \\ldots, a_n$ ($0 \\le a_i \\lt 2^{20}$).',
      'Then $u_i$ and $v_i$ ($1 \\le u_i, v_i \\le n$). Again ($1\\le t\\le 10^4$).',
      'It holds that $n \\cdot m \\le 10^6$ and $\\left(x\\right)$ is $\\lceil y \\rceil$.',
      '$1 \\le a_{i, 1} \\lt \\ldots \\lt a_{i, m} \\le n$',
    ),
    [
      '1 \\le t \\le 10^4 [t]',
      '2 \\le k \\le n \\le 2 \\cdot 10^5 [k,n]',
      '0 \\le a_i \\lt 2^{20} [a]',
      '1 \\le u_i, v_i \\le n [u,v]',
      'n \\cdot m \\le 10^6 [n,m]',
      '1 \\le a_{i, 1} \\lt \\ldots \\lt a_{i, m} \\le n [a]',
    ],
  );
});

test('limits on sums', () => {
  const sum = (what: string, bound: string, about: string) => `total \\textstyle\\sum ${what} \\le ${bound} [${about}]`;
  assert.deepEqual(limits('It is guaranteed that the sum of $n \\cdot m$ over all test cases does not exceed $2 \\cdot 10^5$.'), [
    sum('n \\cdot m', '2 \\cdot 10^5', 'n,m'),
  ]);
  assert.deepEqual(limits('The sum of $n$ and the sum of $m$ over all test cases do not exceed $10^5$.'), [
    sum('n', '10^5', 'n'),
    sum('m', '10^5', 'm'),
  ]);
  assert.deepEqual(limits('Print the sum of $a$. The answer does not exceed $10^9$.'), [], 'an unrelated sentence');
});

test('variables', () => {
  assert.equal(variableOf('a_{i, j}'), 'a');
  assert.equal(variableOf(' n '), 'n');
  assert.equal(variableOf('\\alpha'), '\\alpha');
  assert.equal(variableOf('n + 1'), undefined);
  assert.equal(variableOf('\\ldots'), undefined);
  assert.equal(variableOf('10^5'), undefined);
});
