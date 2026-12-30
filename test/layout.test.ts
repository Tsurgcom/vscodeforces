import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beyond, type Group, codeColumn, columnAfter, contestColumn, dragged, nextMove, places, questionColumn, rearranged, sideOf } from '../src/layout';
import type { Problem } from '../src/model';
import { contestTitle, questionTitle } from '../src/titles';

/** Groups side by side: `?A` is a question, `!` a contest, `A.py` a solution and anything else some file. */
function groups(...columns: string[]): Group[] {
  return columns.map((column, i) => {
    const tabs = column.replace('*', '').split(' ').filter(Boolean);
    const files = tabs.filter(tab => !/^[?!]/.test(tab));
    return {
      active: column.includes('*'),
      questions: tabs.filter(tab => tab.startsWith('?')),
      contests: tabs.filter(tab => tab === '!').length,
      files,
      solutions: files.filter(file => file.endsWith('.py')),
      tabs: tabs.length,
      place: { left: i, right: i + 1 },
    };
  });
}

test('places follow the layout, however deep it goes', () => {
  assert.deepEqual(places({ orientation: 0, groups: [{ size: 300 }, { size: 100 }] }), [{ left: 0, right: 0.75 }, { left: 0.75, right: 1 }]);
  // One on the left, and two above each other on the right.
  const [left, above, below] = places({ orientation: 0, groups: [{}, { groups: [{}, {}] }] });
  assert.equal(sideOf(left, above), 'left');
  assert.equal(sideOf(below, left), 'right');
  assert.equal(sideOf(above, below), undefined);
  // Two rows, the lower one with two columns.
  const [top, first, second] = places({ orientation: 1, groups: [{}, { groups: [{}, {}] }] });
  assert.equal(sideOf(first, second), 'left');
  assert.equal(sideOf(top, first), undefined);
});

test('code never opens over a question', () => {
  assert.equal(codeColumn(groups('?A*')), undefined);
  assert.equal(codeColumn(groups('! ?A*', 'A.py')), 2);
  assert.equal(codeColumn(groups('notes.md*', '?A')), 1);
  // Where other solutions are, and before that where the file is open already.
  assert.equal(codeColumn(groups('notes.md*', '?A', 'A.py')), 3);
  assert.equal(codeColumn(groups('A.py', '?A', 'B.py*')), 3);
  assert.equal(codeColumn(groups('A.py', '?A', 'B.py*'), 'A.py'), 1);
  assert.equal(codeColumn(groups('*')), 1);
  // A contest keeps the place of the questions, unless something else is there with it.
  assert.equal(codeColumn(groups('!*')), undefined);
  assert.equal(codeColumn(groups('! notes.md*')), 1);
});

test('questions stay together', () => {
  assert.equal(questionColumn(groups('A.py*', '?A')), 2);
  assert.equal(questionColumn(groups('?A B.py*', '?B')), 2);
  assert.equal(questionColumn(groups('A.py*', '!')), 2);
  assert.equal(questionColumn(groups('A.py*', '! notes.md')), undefined);
});

test('groups move one at a time until they are in place', () => {
  const row = (count: number) => places({ orientation: 0, groups: Array.from({ length: count }, () => ({})) });
  assert.equal(nextMove(row(2), 2, 1, 'left'), 'left');
  assert.equal(nextMove(row(2), 1, 2, 'left'), undefined);
  assert.equal(nextMove(row(2), 1, 2, 'right'), 'right');
  // A new one goes right beside the code. One that the user put further away stays there.
  assert.equal(nextMove(row(3), 3, 1, 'right', true), 'left');
  assert.equal(nextMove(row(3), 3, 1, 'right'), undefined);
  // Above each other is on neither side.
  assert.equal(nextMove(places({ orientation: 1, groups: [{}, {}] }), 2, 1, 'right'), 'right');
  // Groups in different windows have no sides, and would move forever.
  assert.equal(nextMove(row(2), 3, 1, 'right'), undefined);
  assert.equal(nextMove([], 1, 2, 'left'), undefined);
});

test('columns shift when a group moves past them', () => {
  assert.deepEqual([1, 2, 3, 4].map(column => columnAfter(column, 3, 1)), [2, 3, 1, 4]);
  assert.deepEqual([1, 2, 3, 4].map(column => columnAfter(column, 1, 3)), [3, 1, 2, 4]);
});

test('dragging the contest and the question apart or together counts', () => {
  assert.equal(rearranged(groups('?A !', 'A.py*'), groups('!', '?A*', 'A.py')), true);
  assert.equal(rearranged(groups('?A !', 'A.py*'), groups('?A', 'A.py', '!*')), true);
  assert.equal(rearranged(groups('!', '?A', 'A.py*'), groups('?A !*', 'A.py')), false);
  assert.equal(rearranged(groups('?A !', 'A.py*'), groups('!', 'A.py ?A*')), undefined, 'dropped among the code');
  // Closed, opened, or still together with some question.
  assert.equal(rearranged(groups('?A !', 'A.py*'), groups('!', 'A.py*')), undefined);
  assert.equal(rearranged(groups('!', 'A.py*'), groups('! ?A*', 'A.py')), undefined);
  assert.equal(rearranged(groups('?A ?B !*', 'A.py'), groups('?A !', 'A.py', '?B*')), undefined);
  assert.equal(rearranged(groups('?A', '!*', 'A.py'), groups('?A*', '!', 'A.py')), undefined);
});

test('a contest that is apart keeps its column to itself', () => {
  assert.equal(questionColumn(groups('!', 'A.py*'), true), undefined);
  assert.equal(questionColumn(groups('!', '?A', 'A.py*'), true), 2);
  assert.equal(contestColumn(groups('?A', '!', 'A.py*')), 2);
  assert.equal(contestColumn(groups('?A !', 'A.py*')), undefined);
});

test('dragging a question to the other side counts', () => {
  assert.equal(dragged(groups('?A', 'A.py*'), groups('A.py', '?A*')).side, 'right');
  assert.equal(dragged(groups('A.py B.py', '! ?A'), groups('?A*', 'A.py B.py', '!')).side, 'left');
  // One of several.
  assert.equal(dragged(groups('?A ?B', 'A.py'), groups('?A', 'A.py', '?B')).side, 'right');
  // Past two solutions, with a stop between them.
  const start = groups('?A', 'A.py', 'B.py');
  assert.deepEqual(dragged(start, groups('A.py', '?A', 'B.py')), { side: undefined, halfway: true });
  assert.equal(dragged(start, groups('A.py', 'B.py', '?A')).side, 'right');
});

test('nothing else counts as dragging a question', () => {
  const unmoved = { side: undefined, halfway: false };
  // Another file goes to the other side, or the question into the group of the code.
  assert.deepEqual(dragged(groups('?A', 'A.py notes.md'), groups('notes.md', '?A', 'A.py')), unmoved);
  assert.equal(dragged(groups('?A', 'A.py'), groups('A.py ?A')).side, undefined);
  // Splitting the code, and closing the half on the one side.
  assert.equal(dragged(groups('?A', 'A.py'), groups('A.py', '?A', 'A.py')).side, undefined);
  assert.equal(dragged(groups('A.py', '?A', 'A.py'), groups('A.py', '?A')).side, undefined);
  // The question opens, closes, or shows another problem.
  assert.deepEqual(dragged(groups('A.py'), groups('A.py', '?A')), unmoved);
  assert.deepEqual(dragged(groups('?A', 'A.py'), groups('A.py')), unmoved);
  // Below the code, or in a window of its own.
  const [question, code] = groups('?A', 'A.py');
  const [top, bottom] = places({ orientation: 1, groups: [{}, {}] });
  assert.equal(dragged([question, code], [{ ...code, place: top }, { ...question, place: bottom }]).side, undefined);
  assert.equal(dragged([question, code], [{ ...code, place: undefined }, { ...question, place: undefined }]).side, undefined);
});

test('titles', () => {
  const problem: Problem = { id: '4A', contestId: 4, index: 'A', name: 'Watermelon', rating: 800, contestName: 'Codeforces Beta Round 4', tests: [] };
  assert.equal(questionTitle('${index}. ${name}', problem), 'A. Watermelon');
  assert.equal(questionTitle('  ', problem), 'A. Watermelon');
  assert.equal(questionTitle('${contest}${index} ${name} (${rating})', problem), '4A Watermelon (800)');
  assert.equal(questionTitle('${name} (${rating})', { ...problem, rating: undefined }), 'Watermelon');
  // Not `A. 4A` while the name is unknown.
  assert.equal(questionTitle('${index}. ${name}', { ...problem, name: '4A' }), '4A');
  assert.equal(questionTitle('Problem ${index}', { ...problem, name: '4A' }), 'Problem A');
  assert.equal(contestTitle('Contest', 4, 'Codeforces Beta Round 4'), 'Contest');
  assert.equal(contestTitle('', 4, 'Codeforces Beta Round 4'), 'Contest');
  assert.equal(contestTitle('${contest}: ${contestName}', 4, 'Codeforces Beta Round 4'), '4: Codeforces Beta Round 4');
});

test('a limit on questions counts for each contest and spares those used last', () => {
  const open = [
    { id: '4A', contestId: 4 },
    { id: '1A', contestId: 1 },
    { id: '4B', contestId: 4 },
    { id: '4C', contestId: 4 },
  ];
  const closed = (limit: number) => beyond(open, limit).map(({ id }) => id).sort();
  assert.deepEqual(closed(2), ['4A']);
  assert.deepEqual(closed(1), ['4A', '4B']);
  assert.deepEqual(closed(3), []);
  assert.deepEqual(closed(Infinity), []);
});

test('browser tabs on their own keep the place of the questions', () => {
  const [page, code] = groups('', 'A.py*');
  const pages = { ...page, pages: 1, tabs: 1 };
  assert.equal(questionColumn([pages, code]), 1);
  assert.equal(codeColumn([pages, code]), 2);
  assert.equal(questionColumn([{ ...pages, contests: 1, tabs: 2 }, code]), 1);
  // One among the code says nothing.
  assert.equal(questionColumn([{ ...code, pages: 1, tabs: 2 }]), undefined);
});
