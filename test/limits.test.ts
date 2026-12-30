import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Token, findLimits, limitsFor, variableOf } from '../webview/limits';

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

test('limits of the variables in a formula', () => {
  const found = findLimits([line('Then $n$ ($2 \\le n \\le 10^5$) and vectors ($-10 \\le x_i, y_i \\le 10$), and $0 \\le a[i][j] \\le 7$. The sum of $n$ over all test cases does not exceed $10^6$.')]);
  const hint = (tex: string) => limitsFor(tex, found).map(limit => limit.tex);
  const [n, xy, a, sum] = found.map(limit => limit.tex);
  assert.deepEqual(hint('n'), [n, sum]);
  assert.deepEqual(hint('v_{i} = (x_{i}, y_{i})'), [xy]);
  assert.deepEqual(hint('s = v + u = (x_{v} + x_{u}, y_{v} + y_{u})'), [xy]);
  assert.deepEqual(hint('a[i][n]'), [a]);
  // Not what the formula says itself, and nothing for words, subscripts and strangers.
  assert.deepEqual(hint('2 \\le n\\le 10^5'), [sum]);
  for (const tex of ['\\text{no}', '\\max(b)', 'b_n', 'i', '10^5']) assert.deepEqual(hint(tex), []);
});
