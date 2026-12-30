import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillTemplate } from '../src/languages';
import { helperTemplate } from '../src/helper-templates';
import { type Step, findShape, misfit } from '../src/shape';

const page = (input: string[], story = 'Solve it.') =>
  `<div class="problem-statement"><div class="header"><div class="title">A. A</div></div><div><p>${story}</p></div><div class="input-specification"><div class="section-title">Input</div>${input
    .map(line => `<p>${line.replace(/\$/g, '$$$$$$')}</p>`)
    .join('')}</div><div class="output-specification"><p>Print $$$x$$$.</p></div></div>`;
const T = 'Each test consists of several test cases. The first line contains a single integer $t$ $(1 \\le t \\le 10^4)$&nbsp;&mdash; the number of test cases. The following lines describe the test cases.';
const N = 'The first line of each test case contains one integer $n$ ($1 \\le n \\le 2 \\cdot 10^5$) — the length of the array.';
const SUM = 'It is guaranteed that the sum of $n$ over all test cases does not exceed $2 \\cdot 10^5$.';

const show = (steps: Step[]): string =>
  steps
    .map(step =>
      step.kind === 'repeat'
        ? `${step.count}(${show(step.steps)})`
        : step.kind === 'line'
          ? step.variables.map(({ name, low, high }) => `${name}:${low}..${high}`).join(' ')
          : `${step.name}*${step.kind === 'array' ? step.count : step.letters}:${step.low}..${step.high}`,
    )
    .join(' | ');
const shape = (input: string[], samples: string[], story?: string) => {
  const found = findShape(page(input, story), samples);
  return found && [show(found.steps), ...found.rules];
};

test('the shape of common inputs', () => {
  const pile = 'In the only line of each test case, two integers $n$ and $k$ are given — the number of apples and the number that Andrei wants $(1 \\le n, k \\le 10^9)$.';
  assert.deepEqual(shape([T, pile], ['2\n1 5\n7 6\n']), ['t:1..10000 | t(n:1..1000000000 k:1..1000000000)']);
  const array = 'The second line of each test case contains $n$ integers $a_1, a_2, \\ldots, a_n$ ($-5 \\le a_i \\lt 10^9$).';
  assert.deepEqual(shape([T, N, array, SUM], ['1\n3\n1 1 -5\n']), ['t:1..10000 | t(n:1..200000 | a*n:-5..999999999)']);
  const queries = ['The first line contains $n$ and $q$ ($1 \\leq n, q \\leq 10^5$).', 'Each of the next $q$ lines contains two integers $l$ and $r$ ($1 \\leq l \\leq r \\leq n$).'];
  assert.deepEqual(shape(queries, ['5 2\n1 5\n2 2\n']), ['n:1..100000 q:1..100000 | q(l:1..r r:1..n)']);
  const text = ['The first line contains one integer $n$ ($2 \\le n \\le 10$).', 'The second line contains a string $s$ of length $n$, consisting of lowercase Latin letters.'];
  assert.deepEqual(shape(text, ['3\nabc\n']), ['n:2..10 | s*a-z:1..n']);
});

test('formulas of old pages', () => {
  const span = (html: string) => `<span class="tex-span">${html}</span>`;
  const input = [`The first line contains integer ${span('<i>n</i>')} (${span('1 ≤ <i>n</i> ≤ 10<sup class="upper-index">5</sup>')}).`];
  assert.deepEqual(shape(input, ['3\n']), ['n:1..100000']);
});

test('rules that a shape does not cover are named', () => {
  const array = 'The second line of each test case contains $n$ integers $p_i$ — the elements of the permutation ($1 \\le p_i \\le n$).';
  assert.deepEqual(shape([T, N, array, 'It is guaranteed that $p_i$ are distinct.'], ['1\n2\n2 1\n'])!.slice(1), [
    'The second line of each test case contains n integers p_i — the elements of the permutation (1 <= p_i <= n).',
    'It is guaranteed that p_i are distinct.',
  ]);
  const plain = 'The second line of each test case contains $n$ integers $a_1, \\ldots, a_n$ ($1 \\le a_i \\le n$).';
  assert.deepEqual(shape([T, N, plain], ['1\n2\n1 1\n'], 'You are given a permutation $$$a$$$. Sort it.')!.slice(1), ['You are given a permutation a.']);
  assert.deepEqual(shape([T, N, plain], ['1\n5\n3 1 2 5 4\n'])!.slice(1), ['No number comes twice in the samples.']);
  assert.deepEqual(shape([T, N, plain], ['1\n5\n3 1 2 3 4\n'], 'An array is called good if it has distinct numbers.')!.slice(1), []);
});

test('no shape without understanding everything', () => {
  const one = 'The only line of each test case contains an integer $n$ ($1 \\le n \\le 9$).';
  assert.ok(shape([T, one], ['1\n5\n']));
  for (const [input, sample] of [
    [[T, one], '1\n5 6\n'],
    [[T, one], '2\n5\n'],
    [[T, one], '1\n10\n'],
    [[T, 'The only line of each test case contains an integer $n$.'], '1\n5\n'],
    [[T, 'The only line of each test case contains an integer $n$ ($1 \\le n \\le 9$) and its owner.'], '1\n5\n'],
    [[T, one, 'Then comes a surprise.'], '1\n5\n'],
    [[T, 'The only line of each test case contains integers $n$ and $2n$ ($1 \\le n \\le 9$).'], '1\n5\n'],
    [[T, 'The only line of each test case contains three integers $n$ and $m$ ($1 \\le n, m \\le 9$).'], '1\n5 5\n'],
    [[T, 'The next $t$ lines contain $t$ integers $a_1, \\ldots, a_t$ ($1 \\le a_i \\le 9$).'], '1\n5\n'],
  ] as const) {
    assert.equal(shape([...input], [sample]), undefined, `${input.at(-1)} ${JSON.stringify(sample)}`);
  }
  assert.equal(findShape('<p>Nothing</p>', ['1\n']), undefined);
  assert.equal(findShape(page([T, one]), []), undefined);
});

test('an input that does not fit is explained', () => {
  const { steps } = findShape(page([T, 'The first line of each test case contains two integers $n$ and $k$ ($1 \\le k \\le n \\le 50$).', 'The second line of each test case contains $n$ integers $a_i$ ($0 \\le a_i \\le 9$).']), ['1\n2 1\n0 3\n'])!;
  assert.equal(misfit(steps, '1\n2 1\n0 3\n'), undefined);
  assert.equal(misfit(steps, '1 2 1 0 3'), undefined, 'line breaks make no difference to most solutions');
  assert.equal(misfit(steps, '5\n4 1 7 8 2\n'), 'In test case 1, a_4 is missing.');
  assert.equal(misfit(steps, '1\n0 1\n'), 'In test case 1, n is 0, but the statement says 1 ≤ n ≤ 50.');
  assert.equal(misfit(steps, '1\n2 3\n1 1\n'), 'In test case 1, k is 3 and n is 2, but the statement says 1 ≤ k ≤ n.');
  assert.equal(misfit(steps, '1\nx'), 'In test case 1, there is "x" where n should be.');
  assert.equal(misfit(steps, '1\n1 1\n1\n8 8'), 'There is more after the end, beginning with "8".');
});

test('a generator follows the shape', () => {
  const found = findShape(page([T, 'The only line of each test case contains two integers $n$ and $k$ ($1 \\le n, k \\le 10^9$).']), ['1\n5 6\n']);
  const { text, cursor } = fillTemplate(helperTemplate('gen', '.py', { shape: found }));
  assert.equal(
    text.slice(cursor),
    `t = random.randint(1, min(seed, 3))
print(t)
for _ in range(t):
    n = random.randint(1, 10)
    k = random.randint(1, 10)
    print(n, k)
`,
  );
  assert.match(helperTemplate('gen', '.py'), /only an example/);
  assert.match(helperTemplate('gen', '.py', { interactive: true }), /input of your judge/);
  assert.equal(helperTemplate('gen', '.zig'), '');
  assert.equal(helperTemplate('brute', '.zig', { solution: 'x' }), 'x');
  assert.match(helperTemplate('brute', '.cpp', { solution: '\ufeffint main' }), /^\/\/ .+\n\/\/ .+\nint main$/);
});
