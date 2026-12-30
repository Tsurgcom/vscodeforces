import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtinLanguages, resolveLanguages } from '../src/languages';
import { resized, sane, within } from '../src/values';

test('a setting of the wrong type counts as not set', () => {
  assert.equal(sane(false, true), false);
  assert.equal(sane('false', true), true);
  assert.equal(sane('150', 112), 112);
  assert.equal(sane(null, 112), 112);
  assert.equal(sane(undefined, 'x'), 'x');
  assert.deepEqual(sane([], { a: 1 }), { a: 1 });
  assert.deepEqual(sane(null, {}), {});
  assert.equal(sane('anything', undefined), 'anything');
});

test('numbers stay in range', () => {
  assert.equal(within(1.5, 0.1, 10), 1.5);
  assert.equal(within(-4, 0.1, 10), 0.1);
  assert.equal(within(Infinity, 0.1, 10), 10);
});

test('larger and smaller text', () => {
  assert.equal(resized(112, true), 125);
  assert.equal(resized(112, false), 100);
  assert.equal(resized(117, true), 125);
  assert.equal(resized(117, false), 112);
  assert.equal(resized(200, true), 200);
  assert.equal(resized(80, false), 80);
});

test('broken languages do not take the others down', () => {
  const languages = resolveLanguages({
    cpp: { compile: 'g++ main.cpp', run: null, extension: 5, submitAs: ['GNU'] },
    c: null,
    ruby: { extension: '.rb', run: ['ruby', '${file}'] },
  } as any);
  assert.deepEqual(languages.cpp, { ...builtinLanguages.cpp, submitAs: ['GNU'] });
  assert.deepEqual(languages.c, builtinLanguages.c);
  assert.deepEqual(languages.ruby.run, ['ruby', '${file}']);
});
