import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Api, isStale } from '../src/api';
import { Catalog } from '../src/catalog';

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'cf-catalog-'))));
after(() => rm(folder, { recursive: true }));

const problems = [{ id: '4A', contestId: 4, index: 'A', name: 'Watermelon', rating: 800, tags: ['math'], solvedCount: 1 }];

async function load(saved: string) {
  await writeFile(join(folder, 'problemset.json'), saved);
  let asked = 0;
  const api = { problemset: async () => (asked++, problems) } as unknown as Api;
  const catalog = new Catalog(api, folder, () => undefined, { onProblems() {}, onChange() {}, onUser: async () => {} });
  await catalog.restore();
  await catalog.load();
  return { asked, name: catalog.get('4A')?.name, error: catalog.state().error };
}

test('a damaged problem list is downloaded again', async () => {
  for (const saved of ['', '{"at": 1', 'null', '[]', '5', `{"at":${Date.now()}}`, `{"at":${Date.now()},"problems":{}}`]) {
    assert.deepEqual(await load(saved), { asked: 1, name: 'Watermelon', error: undefined }, saved);
  }
  assert.equal((await load(JSON.stringify({ at: Date.now(), problems }))).asked, 0);
});

test('a problem list from the future is out of date', async () => {
  assert.equal((await load(JSON.stringify({ at: Date.now() + 1e9, problems }))).asked, 1);
  assert.equal(isStale([], 2e9, 1e9), true);
});

test('setting the clock back does not hold up the API', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{"status":"OK","result":[]}'));
  const api = new Api();
  await api.contests();
  const now = Date.now();
  t.mock.method(Date, 'now', () => now - 3 * 3600_000);
  const late = new Promise(resolve => setTimeout(resolve, 5000, 'late').unref());
  assert.deepEqual(await Promise.race([api.contests(), late]), []);
});

test('a verdict counts even if progress was never loaded, and adds to what is saved', async () => {
  const sent = (id: number, index: string, verdict: string) => ({ id, verdict, creationTimeSeconds: 1, problem: { contestId: 4, index, name: index, tags: [] }, author: {} });
  const saved = { version: 3, handle: 'me', newest: 1, contests: {}, shared: {}, problems: { '4B': { sent: { 1: [1, true] }, solved: true } } };
  const api = { problemset: async () => problems } as unknown as Api;
  const open = async () => {
    const catalog = new Catalog(api, folder, () => ({ handle: 'Me' }) as never, { onProblems() {}, onChange() {}, onUser: async () => {} });
    await writeFile((catalog as unknown as { progressFile(handle: string): string }).progressFile('Me'), JSON.stringify(saved));
    return catalog;
  };
  const statuses = (catalog: Catalog) => ['A', 'B'].map(index => catalog.status({ contestId: 4, index, name: index }));
  const early = await open();
  early.add(sent(9, 'A', 'OK') as never);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(statuses(early), ['solved', 'solved']);
  const late = await open();
  await late.restore();
  assert.deepEqual(statuses(late), [undefined, 'solved'], 'shown without opening the sidebar');
});
