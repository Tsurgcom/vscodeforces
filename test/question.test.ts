import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { filesOf, toMarkdown } from '../src/markdown';
import type { Problem } from '../src/model';
import { describe, parseQuestion, questionText } from '../src/question';
import { Store } from '../src/store';

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'cf-question-'))));
after(() => rm(folder, { recursive: true }));

const url = 'https://codeforces.com/contest/2302/problem/A';
const problem: Problem = { id: '2302A', contestId: 2302, index: 'A', name: 'Ooowl: "Hoot" #1', contestName: 'Round 5', timeLimitMs: 1500, memoryLimitMb: 256, tests: [] };
const html = `<div class="problem-statement"><div class="header"><div class="title">A. Ooowl</div><div class="input-file"><div class="property-title">input</div>owl.txt</div><div class="output-file output-standard"><div class="property-title">output</div>standard output</div></div>
<div><p>Count $$$n$$$ owls.</p></div><div class="input-specification"><div class="section-title">Input</div><p>One number.</p></div>
<div class="sample-tests"><div class="section-title">Example</div><div class="sample-test"><div class="input"><div class="title">Input</div><pre>## Notes<br>7<br></pre></div><div class="output"><div class="title">Output</div><pre>3</pre></div></div></div>
<div class="note"><div class="section-title">Notes</div><p>Owls sleep.</p></div></div>`;
const question = describe(problem, html)!;
const written = questionText(undefined, url, 'mine\n', question);

test('a question file has front matter, the text and the notes', () => {
  assert.match(
    written,
    /^---\nurl: https:\/\/codeforces\.com\/contest\/2302\/problem\/A\nname: "Ooowl: \\"Hoot\\" #1"\ncontest: Round 5\ntime limit: 1\.5 seconds\nmemory limit: 256 MB\ninput file: owl\.txt\nchecksum: \S+\n---\n\n# A\. Ooowl: "Hoot" #1\n\nCount \$n\$ owls\.\n\n## Input\n\nOne number\.\n\n## Example\n\nInput\n\n```\n## Notes\n7\n```\n\nOutput\n\n```\n3\n```\n\n## Note\n\nOwls sleep\.\n\n## Notes\n\nmine\n$/,
  );
  assert.equal(questionText(undefined, url, undefined), `---\nurl: ${url}\n---\n`);
  assert.equal(questionText(undefined, url, 'mine'), `---\nurl: ${url}\n---\n\nmine\n`);
});

test('files that begin with the address are still read', () => {
  assert.deepEqual(parseQuestion(`${url}\n\nmine\n---\nyours`), { address: url, ref: { contestId: 2302, index: 'A' }, notes: 'mine\n---\nyours\n' });
  assert.deepEqual(parseQuestion('4A\r\nmine\r\n'), { address: '4A', ref: { contestId: 4, index: 'A' }, notes: 'mine\n' });
  assert.equal(questionText(parseQuestion('4A\nmine'), '4A', 'mine'), '---\nurl: "4A"\n---\n\nmine\n');
  for (const text of ['only notes\n', `---\nno address\n---\n${url}\n`, `---\nurl: ${url}\nno end\n`]) {
    assert.deepEqual(parseQuestion(text), { notes: text });
  }
});

const TRICKY = [
  'mine',
  '## Notes\n\nmine\n\n## Notes\n\nmore',
  '# A. Ooowl\n\nCount\n\n## Input',
  '---\nurl: https://codeforces.com/contest/1/problem/B\nchecksum: 123\n---\n\nmine',
  'https://codeforces.com/contest/1/problem/B',
  '```\n## Notes',
  '<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> other',
  '$& $1 \\n',
];

test('notes come back as they were, whatever is in them', () => {
  for (const notes of TRICKY) {
    for (const text of [questionText(undefined, url, notes), questionText(undefined, url, notes, question)]) {
      for (const read of [text, text.replaceAll('\n', '\r\n'), `\ufeff${text}`, text.replace(/\n+$/, '')]) {
        const file = parseQuestion(read);
        assert.equal(file.notes, `${notes}\n`);
        assert.equal(file.address, url);
        assert.ok(!file.isEdited);
        assert.equal(questionText(file, url, file.notes), text, 'and so does the file');
      }
    }
  }
});

test('the text can be added, and replaced by a newer one, without touching the notes', () => {
  const newer = describe({ ...problem, rating: 1800 }, html.replace('Count', 'Number'))!;
  for (const notes of TRICKY) {
    const plain = questionText(undefined, url, notes);
    const added = questionText(parseQuestion(plain), url, parseQuestion(plain).notes, question);
    assert.equal(added, questionText(undefined, url, notes, question));
    const changed = questionText(parseQuestion(added), url, parseQuestion(added).notes, newer);
    assert.equal(parseQuestion(changed).notes, `${notes}\n`);
    assert.match(changed, /^rating: 1800$/m);
    assert.ok(changed.includes('Number $n$ owls') && !changed.includes('Count $n$'));
  }
});

test('nothing is lost when someone has edited the text', () => {
  const again = (text: string) => questionText(parseQuestion(text), url, parseQuestion(text).notes, question);
  const edited = written.replace('One number.', 'One number, and *I* wonder why.');
  assert.equal(parseQuestion(edited).notes, 'mine\n');
  assert.equal(again(edited), edited);

  // The heading can go as long as the text is there.
  const headless = written.replace('## Notes\n\nmine', 'mine');
  assert.equal(parseQuestion(headless).notes, 'mine\n');
  assert.equal(again(headless), written);

  const both = edited.replace('## Notes\n\nmine', 'mine');
  for (const word of ['wonder', 'Owls sleep', 'mine']) assert.ok(again(both).includes(word), word);
  assert.equal(again(again(both)), again(both));

  const withoutText = `${written.slice(0, written.indexOf('# A. Ooowl:'))}mine\n`;
  assert.equal(parseQuestion(withoutText).notes, 'mine\n');
  assert.ok(!again(withoutText).includes('Count'), 'text that someone removed stays away');

  const conflict = written.replace('Round 5', 'Round 5\n<<<<<<< HEAD\nrating: 1\n=======\nrating: 2\n>>>>>>> other');
  assert.equal(again(conflict), conflict);
  const divided = written.replace('Count $n$ owls.', '<<<<<<< HEAD\nCount\n=======\nNumber\n>>>>>>> other');
  assert.equal(again(divided), divided);
});

test('what the user adds to the front matter stays', () => {
  const own = 'topics:\n  - birds\n# mine\nrating: 3 # guess\nname: >\n  A long\n  name';
  const changed = questionText(parseQuestion(`---\nmood: "good: very"\nurl: '${url}' # the address\n${own}\n---\nmine`), url, 'mine', describe({ ...problem, rating: 900 }, html));
  assert.match(changed, /^---\nmood: "good: very"\nurl: '\S+' # the address\ntopics:\n  - birds\n# mine\nrating: 900\nname: "Ooowl.*"\ncontest: Round 5\n/);
  assert.equal(parseQuestion(changed).address, url);
});

test('what YAML would misread is quoted', () => {
  const lineOf = (name: string) => /^name: (.*)$/m.exec(questionText(undefined, url, undefined, describe({ ...problem, name }, html)))![1];
  for (const name of ['Big XOR', "Cat's $1 & co", 'C#', 'Ünder', '1234']) assert.equal(lineOf(name), name);
  for (const name of ['No', 'null', 'a: b', 'a #1', '- a', '[a]', '*', '1e3', '"a" b', 'end:', 'back\\slash: x']) assert.equal(lineOf(name), JSON.stringify(name));
});

test('a statement becomes Markdown', () => {
  const cases: [string, string][] = [
    ['<p>Take $$$a_i$$$ and $$$$$$\\sum_{i=1}^n\na_i$$$$$$ of <i>it</i>.</p>', 'Take $a_i$ and\n\n$$\n\\sum_{i=1}^n\na_i\n$$\n\nof *it*.'],
    ['<p>word$$$^{*}$$$ then $$$a$$$$$$b$$$ and $$$i$$$-th, $$$k$$$s</p>', 'word\u200b$^{*}$ then $a$\u200b$b$ and $i$-th, $k$\u200bs'],
    ['<p>all $$$\\href{https://example.com/a\\_(b)}{\\text{ranks}}$$$, $$$\\href{https://example.com}{x_{1}}$$$, $$$1 + \\href{https://example.com}{y}$$$</p>', 'all [ranks](<https://example.com/a_(b)>), [$x_{1}$](https://example.com/), $1 + {y}$'],
    ['<p>$$$\\text{if $x$}$$$ and $$$a\\ $$$</p>', '$\\text{if \\(x\\)}$ and $a\\ {}$'],
    ['<p><span class="tex-span">1 ≤ <i>a</i><sub class="lower-index"><i>i</i></sub> ≤ 10<sup class="upper-index">5</sup></span></p>', '$1 \\le a_{i} \\le 10^{5}$'],
    ['<p>x<sup>2</sup> and H<sub>2</sub>O</p>', 'x<sup>2</sup> and H<sub>2</sub>O'],
    ['<ul> <li> one </li><li> two <ol><li>a</li><li>b</li></ol> </li></ul>', '- one\n- two\n  1. a\n  2. b'],
    ['<ol start="3"><li><p>one</p><p>more</p></li><li>two</li></ol>', '3. one\n\n   more\n\n4. two'],
    ['<table><tbody><tr><td>a|b</td><td>$$$|x|$$$</td></tr><tr><td><b>c</b></td></tr></tbody></table>', '| a\\|b | $\\vert x\\vert$ |\n| --- | --- |\n| **c** |  |'],
    ['<pre>a  &lt;b&gt;\n```\n</pre>', '````\na  <b>\n```\n````'],
    ['<p>5 * 3, a*b, _x_, snake_case, `$5`, [1](2), &lt;b&gt; 1 &lt; 2, &amp;lt; \\n \\*</p>', '5 * 3, a\\*b, \\_x\\_, snake_case, \\`\\$5\\`, [1\\](2), \\<b> 1 < 2, &amp;lt; \\n \\\\\\*'],
    ['<p># no heading</p><p>- no list<br>1. nor this</p><p>&gt; quote</p><p>---</p>', '\\# no heading\n\n\\- no list\\\n1\\. nor this\n\n\\> quote\n\n\\---'],
    ['<p>a<b>b: </b>c, <b>"d"</b>e, <span class="tex-font-style-tt">-1`</span>, <span class="tex-font-style-it"> </span><b><i>f</i></b></p>', 'a**b:** c, <b>"d"</b>e, `` -1` ``, ***f***'],
    ['<p><a href="/problemset?a=(1)">link</a> <a href="javascript:x()">none</a></p>', '[link](<https://codeforces.com/problemset?a=(1)>) none'],
    ['<center><img src="//espresso.codeforces.com/a.png" alt="An [owl]"></center><p><img srcset="/b.png 1x, /c.png 2x"></p>', '![An \\[owl\\]](https://espresso.codeforces.com/a.png)\n\n![](https://codeforces.com/b.png)'],
    ['<p>a<br><br>b<br></p><p> </p><script>x < 1</script><div>loose <b>text</b><p>par</p></div>', 'a\\\n\\\nb\n\nloose **text**\n\npar'],
    ['<div class="statement-footnote"><p>$$$^*$$$ Small.</p></div><!-- a > b -->', '---\n\n$^*$ Small.'],
    ['<pre><div class="test-example-line">1 2</div><div class="test-example-line"></div><div class="test-example-line">3</div></pre>', '```\n1 2\n\n3\n```'],
  ];
  for (const [from, to] of cases) assert.equal(toMarkdown(from), `${to}\n`);
  assert.deepEqual(filesOf(html), { input: 'owl.txt', output: undefined });
});

const ref = { contestId: 2302, index: 'A' };
const page = { url: '', name: 'A. Ooowl', timeLimitMs: 2000, statement: html, tests: [] };

test('the store only adds the text for people who want it', async () => {
  let withText = false;
  const root = join(folder, 'setting');
  const store = await Store.open(root, () => ({ question: '${index}', contest: '', withText }));
  const problem = await store.merge(ref, page);
  await store.start(problem, 'A.py');
  await writeFile(join(root, 'A.py'), '');
  const file = join(root, 'A.problem');
  const text = () => readFile(file, 'utf8');
  await writeFile(file, `${url}\nmine\n`);
  await store.ensureQuestion(problem);
  assert.equal(await text(), `${url}\nmine\n`, 'reading a file does not change it');

  withText = true;
  await store.ensureQuestion(problem);
  assert.match(await text(), /^---\n[\s\S]+Count \$n\$ owls[\s\S]+\n## Notes\n\nmine\n$/);
  assert.equal(problem.notes, 'mine\n');
  await writeFile(file, (await text()).replace('mine', 'by hand'));
  await store.merge(ref, { ...page, statement: html.replace('Count', 'Number') });
  assert.match(await text(), /Number \$n\$ owls[\s\S]+\n## Notes\n\nby hand\n$/);
  await store.saveNotes(problem, 'typed', 'mine');
  assert.match(await text(), /\n## Notes\n\ntyped\n\nby hand\n$/);

  withText = false;
  await store.saveNotes(problem, 'less');
  assert.match(await text(), /Number[\s\S]+\n## Notes\n\nless\n$/, 'what is there stays');
  assert.equal((await Store.open(root)).get('2302A')!.notes, 'less\n');

  withText = true;
  await mkdir(join(root, 'loose'));
  const loose = join(root, 'loose', 'A.problem');
  await writeFile(loose, `${url}\r\nloose\r\n`);
  await store.saveText(problem, html, false, loose);
  assert.match(await readFile(loose, 'utf8'), /Count \$n\$ owls[\s\S]+\n## Notes\n\nloose\n$/);
  const elsewhere = join(folder, 'A.problem');
  await writeFile(elsewhere, url);
  await store.saveText(problem, html, false, elsewhere);
  assert.equal(await readFile(elsewhere, 'utf8'), url);
});
