import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { checkSize, compileAlone, filesOf, merge } from '../src/bundle';
import { evaluate, judgeCommand, mergeIncludes, scan, sourcesOf } from '../src/includes';
import { type Language, builtinLanguages, isInstalled } from '../src/languages';
import { importsOf, mergeModules } from '../src/modules';
import { loadedFile, mayNeedOthers } from '../src/others';

const roots: string[] = [];
after(() => Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))));

async function folder(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'bundle-test-'));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  }
  return root;
}

async function merged(files: Record<string, string>, compile: string[] = []) {
  const root = await folder(files);
  return (await mergeIncludes(join(root, 'a.cpp'), compile)).code;
}

const count = (text: string, part: string) => text.split(part).length - 1;

test('nested headers go in once, where they were included', async () => {
  const code = await merged({
    'a.cpp': '#include <vector>\n#include "lib/seg.h"\n#include "lib/util.h"\nint main() {}\n',
    'lib/seg.h': '#pragma once\n#include "util.h"\n#include <vector>\nstruct Seg {};',
    'lib/util.h': '// helpers\n#ifndef UTIL_H\n#define UTIL_H\nint util();\n#endif // UTIL_H',
  });
  assert.equal(
    code,
    '#include <vector>\n\n// helpers\n#ifndef UTIL_H\n#define UTIL_H\nint util();\n#endif // UTIL_H\n#include <vector>\nstruct Seg {};\n\nint main() {}\n',
  );
});

test('a file without a guard goes in every time', async () => {
  const code = await merged({ 'a.cpp': '#define X(a) a,\n#include "x.inc"\n#include "x.inc"\n', 'x.inc': 'X(1)\n' });
  assert.equal(count(code, 'X(1)'), 2);
});

test('includes that are not includes stay', async () => {
  const source = [
    '// #include "no.h"',
    '/*',
    '#include "no.h"',
    '*/',
    'const char* a = R"x(',
    '#include "no.h"',
    ')" )x";',
    "int n = 1'000; char c = '\"'; // it's",
    'const char* b = "\\',
    '#include \\"no.h\\"";',
    '#if 0',
    "don't",
    '#include "no.h"',
    '#endif',
    '// goes on \\',
    '#include "no.h"',
    '',
  ].join('\n');
  assert.equal(await merged({ 'a.cpp': source, 'no.h': 'broken' }), source);
  assert.equal(scan(source).map(piece => piece.text).join(''), source);
});

test('what is only for your machine stays out', async () => {
  const local = '#ifdef LOCAL\n#include "debug.h"\n#else\n#define debug(...)\n#endif\n#ifndef ONLINE_JUDGE\n#include "debug.h"\n#endif\n';
  const files = { 'a.cpp': local, 'debug.h': 'debugging' };
  assert.equal(await merged(files, ['g++', '-DLOCAL', '${file}']), local);
  // Without -D there is no telling, so it goes where it was.
  assert.equal(count(await merged(files), 'debugging'), 1);
  assert.equal(count(await merged({ ...files, 'a.cpp': `#define LOCAL\n${local}` }, ['g++', '-DLOCAL']), 'debugging'), 1);
});

test('a header first seen in an uncertain branch is there for the other one too', async () => {
  const files = {
    'a.cpp': '#ifdef __clang__\n#include "x.h"\n#endif\n#include "x.h"\n#include "x.h"\n#ifdef __clang__\n#include "x.h"\n#endif\nint main() { return x; }\n',
    'x.h': '#pragma once\n#include "y.h"\nint x = y;\n',
    'y.h': '#ifndef Y\n#define Y\nint y = 0;\n#endif\n',
  };
  const code = await merged(files);
  assert.equal(count(code, 'int x = y;'), 2);
  for (const compiler of ['g++', 'clang++']) {
    if (!(await isInstalled(compiler))) continue;
    const root = await folder({ 'b.cpp': code });
    execFileSync(compiler, ['-fsyntax-only', join(root, 'b.cpp')], { stdio: 'pipe' });
  }
});

test('headers that include each other come to an end', async () => {
  const code = await merged({
    'a.cpp': '#ifdef Q\n#include "x.h"\n#endif\n',
    'x.h': '#ifndef X\n#define X\n#include "y.h"\n#endif\n',
    'y.h': '#ifndef Y\n#define Y\n#include "x.h"\n#endif\n',
  });
  assert.equal(count(code, '#define X'), 1);
  await assert.rejects(merged({ 'a.cpp': '#include "x.h"', 'x.h': '#include "x.h"' }), /x\.h keeps including itself/);
});

test('include folders come from the compile command, and standard headers are left alone', async () => {
  const root = await folder({
    'sub/a.cpp': '#include <bits/stdc++.h>\n#include "bits/stdc++.h"\n#include <atcoder/dsu>\n#include "seg.h"\n#include <unknown>\n',
    'lib/atcoder/dsu': 'dsu',
    'lib/bits/stdc++.h': 'everything',
    'more/seg.h': 'seg\n',
  });
  const compile = ['g++', '-I../lib', '-iquote', '../more', '${file}'];
  const file = join(root, 'sub/a.cpp');
  assert.equal((await mergeIncludes(file, compile)).code, '#include <bits/stdc++.h>\n#include "bits/stdc++.h"\ndsu\nseg\n#include <unknown>\n');
  assert.deepEqual((await sourcesOf(file, compile)).slice(1), ['everything', 'dsu', 'seg\n']);
  assert.deepEqual(judgeCommand([...compile, '-DLOCAL', '-D', 'X=1', '-O2'], join(root, 'sub')), [
    'g++', '-I', join(root, 'lib'), '-iquote', join(root, 'more'), '${file}', '-DONLINE_JUDGE',
  ]);
});

test('a missing header has a name', async () => {
  await assert.rejects(merged({ 'a.cpp': '#include "b.h"', 'b.h': '#include "gone.h"' }), /b\.h includes "gone\.h", but that file was not found/);
  const maybe = '#if __has_include("gone.h")\n#include "gone.h"\n#endif\n';
  assert.equal(await merged({ 'a.cpp': maybe }), maybe);
});

test('line endings follow the solution, and a comment behind an include stays behind it', async () => {
  const code = await merged({ 'a.cpp': '#include "b.h" // tree\r\nint main() {}\r\n', 'b.h': '\uFEFFint a;\nint b; // last' });
  assert.equal(code, 'int a;\r\nint b; // last\r\n // tree\r\nint main() {}\r\n');
  const unchanged = 'int main() {}\r\n';
  assert.equal(await merged({ 'a.cpp': unchanged }), unchanged);
});

test('conditions', () => {
  const known: Record<string, boolean> = { YES: true, NO: false };
  const check = (text: string) => evaluate(text, name => known[name], name => known[name]);
  assert.equal(check('defined(YES) && !defined NO'), true);
  assert.equal(check('defined(NO) || (MAYBE && NO)'), false);
  assert.equal(check('defined(MAYBE)'), undefined);
  assert.equal(check('__cplusplus >= 202002L'), undefined);
  assert.equal(check('0'), false);
});

test('the size limit is 64 KB', () => {
  checkSize('x'.repeat(65536));
  assert.throws(() => checkSize('é'.repeat(32769)), /65 KB/);
});

test('Python imports are found where Python sees them', () => {
  const source = [
    '"""',
    'import no1',
    '"""',
    'import a, b.c as d  # import no2',
    'from e import (f as g,',
    '    h)',
    "s = 'import no3'; import i",
    'if x: from . import j',
    'try:',
    '    import no4',
    'except ImportError:',
    '    pass',
    'try:',
    '    import k',
    'except ValueError:',
    '    pass',
    'raise x from y',
  ].join('\n');
  assert.deepEqual(importsOf(source), [
    { module: 'a', names: [] },
    { module: 'b.c', names: [] },
    { module: 'e', names: ['f', 'h'] },
    { module: 'i', names: [] },
    { module: '.', names: ['j'] },
    { module: 'k', names: [] },
  ]);
});

test('Python modules work the same from one file', async () => {
  const root = await folder({
    '1/a.py': `"""Solution."""\nfrom __future__ import annotations\nimport sys\nsys.path.append('../shared')\nimport tree as t\nfrom pack import deep\nfrom pack.other import *\nfrom spaces.inner import seven\nimport far, os\nprint(t.Tree().name, deep.value, other(), seven, far.F, t.__name__, t.helper is sys.modules['helper'])\n`,
    '1/tree.py': `import helper\nclass Tree:\n    """It's \\\\ "quoted"."""\n    name = '''tree\\n'''.strip()\n`,
    '1/helper.py': 'import tree\ndef late(): return tree.Tree',
    '1/pack/__init__.py': 'from .deep import value\n',
    '1/pack/deep.py': 'from . import other\nvalue = other.other() + 1\n',
    '1/pack/other.py': '\uFEFFdef other(): return 41\r\n',
    '1/spaces/inner.py': 'seven = 7',
    'shared/far.py': "F = 'f'",
    'alone/keep': '',
  });
  const { code, source } = await mergeModules(join(root, '1/a.py'));
  assert.ok(code.startsWith('"""Solution."""\nfrom __future__ import annotations\nimport sys as _sys\n'));
  assert.ok(code.endsWith(source.slice(source.indexOf('import sys\n'))));
  const [python] = builtinLanguages.python.run;
  if (!(await isInstalled(python))) return;
  await writeFile(join(root, 'alone/a.py'), code);
  const run = (path: string) => execFileSync(python, [join(root, path)], { encoding: 'utf8', cwd: join(root, dirname(path)) }).replaceAll('\r', '');
  assert.equal(run('alone/a.py'), 'tree 42 41 7 f tree True\n');
  assert.equal(run('1/a.py'), run('alone/a.py'));
  assert.equal(await compileAlone(join(root, '1/a.py'), builtinLanguages.python, code), undefined);
  assert.match((await compileAlone(join(root, '1/a.py'), builtinLanguages.python, 'x = (\n'))!, /line 1/);
});

test('Python files with nothing to merge stay as they are', async () => {
  const source = 'import sys, heapq\ntry:\n    from debug import *\nexcept: pass\n';
  const root = await folder({ 'a.py': source, 'debug.py': 'x = 1' });
  assert.equal((await mergeModules(join(root, 'a.py'))).code, source);
});

test('the merged code is compiled away from your files, without your macros', async t => {
  if (!(await isInstalled('g++'))) return t.skip('no g++');
  const { cpp } = builtinLanguages;
  const root = await folder({ 'a.cpp': '#include "x.h"\nint main() { return x; }\n', 'x.h': 'int x;\n' });
  const file = join(root, 'a.cpp');
  const { code, source } = await merge(file, cpp);
  assert.equal(await compileAlone(file, cpp, code), undefined);
  assert.match((await compileAlone(file, cpp, source))!, /a\.cpp:1:\d+: .*x\.h/);
  assert.match((await compileAlone(file, cpp, '#ifndef LOCAL\n#error judge\n#endif\n'))!, /judge/);
  assert.equal(await readFile(file, 'utf8'), source);
});

test('files that other languages leave behind are noticed', async () => {
  const root = await folder({ 'A.java': '', 'Tree.java': '', 'go.mod': 'module x', 'sub/a.go': '', 'a.rs': '' });
  assert.equal(await mayNeedOthers(join(root, 'A.java'), 'class Main { Tree t; }'), true);
  assert.equal(await mayNeedOthers(join(root, 'A.java'), 'import java.util.*; class Main { /* Tree */ }'), false);
  assert.equal(await mayNeedOthers(join(root, 'sub/a.go'), 'package main'), true);
  assert.equal(await mayNeedOthers(join(root, 'a.rs'), 'mod tree;'), true);
  assert.equal(await mayNeedOthers(join(root, 'a.rs'), 'mod tests { }'), false);
  assert.equal(loadedFile('a.js', "const s = 'http://x'; const t = require('./tree');"), './tree');
  assert.equal(loadedFile('a.js', "// require('./tree')\nconst fs = require('fs');"), undefined);
  assert.equal(loadedFile('a.js', 'import t from "../tree.js";'), '../tree.js');
});

test('a library found by a path that is worked out goes along', async t => {
  const [python] = builtinLanguages.python.run;
  if (!(await isInstalled(python))) return t.skip(`${python} is not installed`);
  const root = await folder({
    'lib.py': 'x = 7\n',
    '4 Round/A.py': 'import os, sys\nsys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))\nfrom lib import x\nprint(x)\n',
  });
  const { source, code } = await mergeModules(join(root, '4 Round/A.py'), {});
  assert.notEqual(code, source);
  const alone = await folder({ 'deep/er/A.py': code });
  assert.equal(execFileSync(python, [join(alone, 'deep/er/A.py')], { encoding: 'utf8' }).trim(), '7');
});

test('Python files that begin with a byte order mark, and modules that ask where they are', async t => {
  const [python] = builtinLanguages.python.run;
  if (!(await isInstalled(python))) return t.skip(`${python} is not installed`);
  const root = await folder({
    'a.py': '\uFEFFfrom lib import x\nprint(x)\n',
    'lib.py': 'import os\nx = os.path.basename(os.path.abspath(__file__))[-3:]\n',
  });
  const path = join(root, 'a.py');
  const { code } = await mergeModules(path, {});
  assert.equal(await compileAlone(path, builtinLanguages.python, code), undefined);
  assert.equal(await compileAlone(path, builtinLanguages.python, '\uFEFFx = 1\n'), undefined);
  const alone = await folder({ 'a.py': code });
  assert.equal(execFileSync(python, [join(alone, 'a.py')], { encoding: 'utf8' }).trim(), '.py');
});

test('the files that go into a solution are known, to save them first', async () => {
  const root = await folder({
    'a.cpp': '#ifdef LOCAL\n#include "dbg.h"\n#endif\n#include "lib/x.h"\n#include <vector>\n',
    'dbg.h': '',
    'lib/x.h': '#include "y.h"\n',
    'lib/y.h': '',
    'other.h': '',
    'a.py': 'import m.n\n',
    'm/n.py': '',
    'm/__init__.py': '',
    'other.py': '',
    'a.js': '',
  });
  const names = async (name: string, language: Language) => (await filesOf(join(root, name), language)).map(path => relative(root, path).replaceAll('\\', '/')).sort();
  assert.deepEqual(await names('a.cpp', builtinLanguages.cpp), ['a.cpp', 'dbg.h', 'lib/x.h', 'lib/y.h']);
  assert.deepEqual(await names('a.py', builtinLanguages.python), ['a.py', 'm/__init__.py', 'm/n.py']);
  assert.deepEqual(await names('a.js', builtinLanguages.javascript), ['a.js']);
});
