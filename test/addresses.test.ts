import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterFor, isSamePage } from '../src/addresses';

test('a tab is looked for by its address, without the place on the page', () => {
  assert.equal(filterFor('https://codeforces.com/contest/4/problem/A'), 'https://codeforces.com/contest/4/problem/A');
  assert.equal(filterFor('https://codeforces.com/blog/entry/77?locale=ru#comment-5'), 'https://codeforces.com/blog/entry/77?locale=ru');
  assert.equal(filterFor('https://codeforces.com/'), 'https://codeforces.com/{,}');
});

test('addresses that VS Code would misread are not looked for', () => {
  for (const url of ['/problemset?order=', '/problemset?tags=a,b*', '/blog/%5Bx%5D', '/a*b', '/100%']) assert.equal(filterFor(`https://codeforces.com${url}`), undefined, url);
});

test('the same page, wherever on it', () => {
  assert.ok(isSamePage('https://codeforces.com/blog/entry/77#a', 'https://codeforces.com/blog/entry/77'));
  assert.ok(!isSamePage('https://codeforces.com/contest/4', 'https://codeforces.com/contest/41'));
});
