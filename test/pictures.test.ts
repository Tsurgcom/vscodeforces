import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { Store } from '../src/store';

let folder: string;
const real = globalThis.fetch;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'cf-pictures-'))));
after(() => rm(folder, { recursive: true }));
afterEach(() => void (globalThis.fetch = real));

const PNG = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
const ref = { contestId: 2302, index: 'A' };
const withPictures = (...images: string[]) => ({ url: '', name: 'A. Ooowl', timeLimitMs: 1, statement: images.map(image => `<p><img ${image}></p>`).join(''), tests: [] });

/** Stands in for the web. */
function serve(pages: Record<string, Buffer | number>, headers = {}) {
  const asked: string[] = [];
  globalThis.fetch = async address => {
    asked.push(String(address));
    const page = pages[String(address)];
    if (page === undefined) throw new TypeError('fetch failed');
    const response = typeof page === 'number' ? new Response('<title>Just a moment...</title>', { status: page }) : new Response(new Uint8Array(page), { headers });
    return Object.defineProperty(response, 'url', { value: String(address) });
  };
  return asked;
}

test('pictures are saved once and found by their address', async () => {
  const store = await Store.open(join(folder, 'saved'));
  const svg = Buffer.from('<?xml version="1.0"?>\n<!-- Owl -->\n<svg xmlns="http://www.w3.org/2000/svg"/>');
  const asked = serve({ 'https://espresso.codeforces.com/a.png?x=1&y=<2>': PNG, 'https://espresso.codeforces.com/a.png?x=1&y=%3C2%3E': PNG, 'https://codeforces.com/con.svg': svg });
  const problem = await store.merge(ref, withPictures('src="//espresso.codeforces.com/a.png?x=1&amp;y=<2>"', 'src="http://espresso.codeforces.com/a.png?x=1&amp;y=<2>"', 'src="/con.svg" srcset="/con2.svg 2x"', 'src="data:image/gif;base64,R0"', 'src="http://example.com/plain.png"'));
  await Promise.all([store.savePictures('2302A'), store.savePictures('2302A')]);
  const html = (await store.statement('2302A'))!;
  const found = await store.findPictures(problem, html);
  assert.deepEqual([...found.keys()], ['https://espresso.codeforces.com/a.png?x=1&y=%3C2%3E', 'https://codeforces.com/con.svg']);
  assert.deepEqual(asked, [...found.keys()]);
  for (const file of found.values()) assert.match(file.slice(store.pictures.length + 1).replaceAll('\\', '/'), /^2302\/A\/[0-9a-f]{24}\.(png|svg)$/);
  assert.deepEqual(await readFile([...found.values()][1]), svg);
  await store.savePictures('2302A');
  assert.equal(asked.length, 2);
  assert.equal((await Store.open(store.root)).all().length, 1, 'their folder is no contest');

  const own = await Store.open(join(folder, 'own'));
  await own.adopt(problem, store);
  assert.equal((await own.findPictures(ref, html)).size, 2);
  assert.deepEqual(await readdir(store.pictures), []);
  await own.remove('2302A');
  assert.deepEqual(await readdir(own.pictures), []);
});

test('pictures that cannot be had stay on the web', async () => {
  const store = await Store.open(join(folder, 'refused'));
  const [check, gone, page, big, silent, good] = ['check', 'gone', 'page', 'big', 'silent', 'good'].map(name => `https://${name}.example.com/${name}.png`);
  const asked = serve({ [check]: 403, [gone]: 404, [page]: Buffer.from('<!DOCTYPE html><title>Who are you?</title><svg>'), [big]: Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]), [good]: PNG });
  const problem = await store.merge(ref, withPictures(...[check, gone, page, big, silent, `${silent}?2`, good].map(address => `src="${address}"`)));
  await store.savePictures('2302A');
  const html = (await store.statement('2302A'))!;
  assert.deepEqual([...(await store.findPictures(problem, html)).keys()], [good]);
  assert.deepEqual(asked, [check, gone, page, big, silent, good]);
  await store.savePictures('2302A');
  assert.deepEqual(asked.slice(6), [silent], 'only a site that did not answer is asked again');
});

test('a picture that arrives after its problem was removed is not kept', async () => {
  const store = await Store.open(join(folder, 'removed'));
  serve({ 'https://codeforces.com/a.png': PNG });
  await store.merge(ref, withPictures('src="/a.png"'));
  const saving = store.savePictures('2302A');
  await store.remove('2302A');
  await saving;
  assert.deepEqual(await readdir(store.pictures).catch(() => []), []);
});
