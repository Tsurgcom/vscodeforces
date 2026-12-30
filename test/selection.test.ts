import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Selection, follow, move, rowsOf, select, selectAll, selectOne, startWith, targets } from '../webview/selection';

const rows = (keys: string, fixed = '') => rowsOf([...keys], fixed);
const list = startWith(rows('abcde'));
/** The selected rows and the current one. */
const show = (list: Selection) => `${[...list.selected].sort().join('')}|${list.current ?? ''}`;

test('clicks with Ctrl and Shift', () => {
  const b = select(list, 'b');
  assert.equal(show(b), 'b|b');
  const range = select(b, 'd', 'range');
  assert.equal(show(range), 'bcd|d');
  assert.equal(show(select(range, 'a', 'range')), 'ab|a', 'from where the range began');
  const more = select(select(b, 'e', 'toggle'), 'd', 'toggle');
  assert.equal(show(more), 'bde|d');
  assert.equal(show(select(more, 'b', 'toggle')), 'de|b');
  assert.equal(show(select(more, 'c')), 'c|c');
  assert.equal(show(select(list, 'c', 'range')), 'c|c', 'a range without a beginning');
  assert.equal(select(b, 'gone'), b);
  assert.equal(show(b), 'b|b', 'nothing changes in place');
});

test('arrow keys', () => {
  assert.equal(show(move(list, 1)), '|a');
  assert.equal(show(move(list, -1)), '|e');
  const c = select(list, 'c');
  assert.equal(show(move(c, 1)), 'c|d', 'the selection stays');
  const up = move(move(c, -1, true), -1, true);
  assert.equal(show(up), 'abc|a');
  assert.equal(show(move(up, 1, true)), 'bc|b');
  assert.equal(show(move(move(c, 1), 1, true)), 'de|e', 'a range begins where the keyboard is');
  assert.equal(show(move(c, Infinity)), 'c|e');
  assert.equal(show(move(c, -Infinity, true)), 'abc|a');
  const empty = startWith(rows(''));
  assert.equal(move(empty, 1), empty);
});

test('all, and back to one', () => {
  const all = selectAll(select(list, 'c'));
  assert.equal(show(all), 'abcde|c');
  assert.equal(show(selectOne(all)), 'c|c');
  assert.equal(show(selectOne(selectAll(list))), '|');
});

test('rows that come and go', () => {
  const all = selectAll(select(list, 'c'));
  assert.equal(follow(all, all.rows), all);
  assert.equal(show(follow(all, rows('xedcba'))), 'abcde|c');
  assert.equal(show(follow(all, rows('abdef'))), 'abde|d', 'the next one takes its place');
  assert.equal(show(follow(select(list, 'e'), rows('ab'))), '|b');
  assert.equal(show(follow(all, rows(''))), '|');
  assert.equal(show(select(follow(all, rows('abd')), 'a', 'range')), 'abd|a', 'the beginning of the range is gone, so it is the current row');
});

test('headings are reached but not selected', () => {
  const list = startWith(rows('AbcDef', 'AD'));
  assert.equal(show(move(list, 1)), '|A');
  assert.equal(show(select(select(list, 'b'), 'e', 'range')), 'bce|e');
  assert.equal(show(selectAll(list)), 'bcef|');
  assert.equal(show(select(select(list, 'b'), 'D')), '|D');
  assert.equal(show(select(select(list, 'b'), 'D', 'toggle')), 'b|D');
  assert.equal(show(move(move(select(list, 'c'), 1, true), 1, true)), 'ce|e');
  assert.equal(show(follow(select(startWith(rows('ab')), 'b'), rows('ab', 'b'))), '|b', 'a row that became a heading');
  assert.deepEqual(targets(list, 'D'), []);
});

test('what an action is about', () => {
  const some = select(select(list, 'd'), 'b', 'toggle');
  assert.deepEqual(targets(some, 'd'), ['b', 'd']);
  assert.deepEqual(targets(some, 'c'), ['c']);
});

test('long lists', () => {
  const keys = Array.from({ length: 12_000 }, (_, i) => `row ${i}`);
  let long = startWith(rowsOf(keys));
  const started = performance.now();
  for (let i = 0; i < 1000; i++) long = move(long, 1);
  long = selectAll(long);
  for (let i = 0; i < 20; i++) long = select(long, keys[i * 9], 'toggle');
  long = select(long, keys[11_000], 'range');
  assert.equal(targets(long, keys[11_000]).length, 11_000 - 19 * 9 + 1);
  assert.ok(performance.now() - started < 1000);
});
