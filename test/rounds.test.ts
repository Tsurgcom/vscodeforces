import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Memento } from 'vscode';
import { type ApiContest, isStale, withSolved } from '../src/api';
import { clockRound, describeProblem, openRounds } from '../src/rounds';
import { RoundStarter, type StarterEvents } from '../src/starter';

const HOUR = 3600;
const NOW = 1_800_000_000;
const contest = (id: number, startsIn: number, more: Partial<ApiContest> = {}): ApiContest => ({
  id, name: `Round ${id}`, phase: startsIn > 0 ? 'BEFORE' : 'CODING', durationSeconds: 2 * HOUR, startTimeSeconds: NOW + startsIn, ...more,
});

test('the round to show open', () => {
  const none = () => false;
  const open = (contests: ApiContest[], isMine = none as (id: number) => boolean) => [...openRounds(contests, isMine, NOW)];
  assert.deepEqual(open([contest(1, -HOUR), contest(2, HOUR)]), [1], 'the only one running');
  assert.deepEqual(open([contest(1, -HOUR), contest(2, -HOUR)]), [], 'two divisions, and no telling which');
  assert.deepEqual(open([contest(1, -HOUR), contest(2, -HOUR)], id => id === 2), [2]);
  assert.deepEqual(open([contest(1, HOUR)], () => true), [], 'not before it starts');
  const over = { phase: 'SYSTEM_TEST' } as const;
  assert.deepEqual(open([contest(1, -3 * HOUR, over)]), []);
  assert.deepEqual(open([contest(1, -3 * HOUR, over)], () => true), [1], 'stays open for system tests');
  assert.deepEqual(open([contest(1, -300 * HOUR, over)], () => true), []);
});

test('the round to count down', () => {
  const marathon = contest(3, -HOUR, { durationSeconds: 336 * HOUR });
  const running = [marathon, contest(1, -HOUR), contest(2, -HOUR)];
  assert.equal(clockRound(running, 2, () => false, NOW)?.id, 2);
  assert.equal(clockRound(running, undefined, () => true, NOW)?.id, 1);
  assert.equal(clockRound(running, 3, () => true, NOW)?.id, 3);
  assert.equal(clockRound(running, undefined, () => false, NOW), undefined);
  assert.equal(clockRound([contest(1, -3 * HOUR)], 1, () => true, NOW), undefined, 'over');
});

test('problems of a round in words', () => {
  const row = (...points: number[]) => ({ problemResults: points.map(points => ({ points })) });
  const [a, b] = withSolved([{ index: 'A', name: 'One', tags: [] }, { index: 'B', name: 'Two', tags: [], rating: 1200 }], [row(500, 0), row(480, 900), row(0, 0)]);
  assert.deepEqual([a.solvedCount, b.solvedCount], [2, 1]);
  assert.deepEqual(describeProblem(a, 'tried', 2), { description: '2 solved', tooltip: 'A. One\nSolved by 2 in the round\nYou have 2 wrong tries' });
  assert.deepEqual(describeProblem(a, undefined, 0), { description: '2 solved', tooltip: 'A. One\nSolved by 2 in the round' });
  assert.equal(describeProblem(b, 'solved', 1).description, '1200');
  assert.match(describeProblem(b, 'solved', 1).tooltip, /You solved it after 1 wrong try$/);
  assert.equal(describeProblem({ index: 'C', name: 'Three' }, undefined, 0).description, '');
});

test('a round that is put off is looked up again', () => {
  const late = [contest(1, -60, { phase: 'BEFORE' })];
  assert.ok(isStale(late, (NOW - 30) * 1000, (NOW + 120) * 1000));
  assert.ok(!isStale(late, (NOW - 30) * 1000, (NOW + 60) * 1000));
});

let folder: string;
before(async () => void (folder = await mkdtemp(join(tmpdir(), 'studio-'))));
after(() => rm(folder, { recursive: true, force: true }));
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Files take their time on some machines. Goes on after ten seconds, for the assertion to say what is wrong. */
const until = async (isSo: () => boolean | Promise<boolean>) => {
  for (const end = Date.now() + 10_000; !(await isSo()) && Date.now() < end; ) await pause(5);
};

/** Windows share what VS Code remembers. Everything runs 200 times faster, or more. */
const memory = () => {
  const values = new Map<string, unknown>();
  return { get: (key: string, otherwise: unknown) => values.get(key) ?? otherwise, update: async (key: string, value: unknown) => void values.set(key, value) } as unknown as Memento;
};
const soon = (id: number, ms: number) => contest(id, 0, { phase: 'BEFORE', startTimeSeconds: (Date.now() + ms) / 1000 });
const starter = (shared: Memento, place: string, round: () => ApiContest | undefined, more: Partial<StarterEvents> = {}, pace = 1 / 200) => {
  const seen = { loads: 0, gaveUp: 0 };
  const events: StarterEvents = {
    find: async () => round(),
    load: async () => void seen.loads++,
    onGaveUp: () => void seen.gaveUp++,
    onChange: () => {},
    isInFront: () => true,
    ...more,
  };
  return { seen, it: new RoundStarter(shared, join(folder, place), events, pace) };
};

test('one window loads the round, once it is there', async () => {
  const shared = memory();
  const round = soon(1, 100);
  let attempts = 0;
  const load = async () => { if (++attempts < 4) throw new Error('not yet'); await pause(30); };
  const windows = [0, 1, 2].map(() => starter(shared, 'one', () => round, { load }));
  await windows[0].it.add(round);
  await Promise.all(windows.map(({ it }) => it.check()));
  await pause(60);
  assert.equal(attempts, 0, 'not before the start');
  assert.ok(windows[2].it.has(1));
  await until(() => !windows[1].it.has(1));
  assert.equal(attempts, 4);
  assert.ok(!windows[1].it.has(1), 'done');
  await Promise.all(windows.map(({ it }) => it.check()));
  await pause(100);
  assert.equal(attempts, 4);
});

test('a restart carries on, and a cancelled round is left alone', async () => {
  const shared = memory();
  const round = soon(2, -1000);
  const first = starter(shared, 'two', () => round, { load: async () => { throw new Error('not yet'); } });
  await first.it.add(round);
  await until(() => first.it.isLoading(2));
  assert.ok(first.it.isLoading(2));
  first.it.dispose();
  await until(async () => !(await readdir(join(folder, 'two'))).length);
  assert.deepEqual(await readdir(join(folder, 'two')), [], 'the claim is given back');

  const second = starter(shared, 'two', () => undefined);
  await second.it.check();
  await until(() => !second.it.has(2));
  assert.equal(second.seen.loads, 1, 'also when the list of rounds is out of reach');

  const other = soon(3, 100);
  await second.it.add(other);
  await second.it.cancel(3);
  await pause(250);
  assert.equal(second.seen.loads, 1);
  assert.ok(!second.it.has(3));
});

test('a round that is put off waits for its new time, and one that is over is dropped', async () => {
  const shared = memory();
  let round = soon(4, 0);
  let open = false;
  let loads = 0;
  const { it } = starter(shared, 'three', () => round, { load: async () => { loads++; if (!open) throw new Error('not yet'); } });
  await it.add(round);
  await until(() => loads > 0);
  round = soon(4, 600_000);
  await until(() => !it.isLoading(4));
  const before = loads;
  await it.check();
  await pause(200);
  assert.equal(loads, before);
  assert.ok(it.has(4) && !it.isLoading(4));
  open = true;
  round = soon(4, 50);
  await it.check();
  await until(() => !it.has(4));
  assert.equal(loads, before + 1);

  const old = starter(shared, 'three', () => undefined);
  await old.it.add(contest(5, 0, { startTimeSeconds: Date.now() / 1000 - 3 * HOUR }));
  assert.ok(!old.it.has(5));
  assert.equal(old.seen.loads, 0);
});

test('gives up in the end', async () => {
  const shared = memory();
  const round = soon(6, 0);
  const { it, seen } = starter(shared, 'four', () => round, { load: async () => { throw new Error('down'); } }, 1 / 2000);
  await it.add(round);
  await until(() => seen.gaveUp > 0);
  assert.equal(seen.gaveUp, 1);
  assert.ok(!it.has(6));
});

test('a window that is gone does not keep the round to itself', async () => {
  const place = join(folder, 'five');
  await mkdir(place);
  const round = soon(7, 0);
  await writeFile(join(place, 'round-7'), 'some window');
  const shared = { get: () => ({ 7: { name: '', start: Date.now(), duration: 3600_000 } }), update: async () => {} } as unknown as Memento;
  const others = [0, 1].map(() => starter(shared, 'five', () => round));
  await Promise.all(others.map(({ it }) => it.check()));
  await pause(100);
  assert.deepEqual(others.map(({ seen }) => seen.loads), [0, 0], 'that window is still at it');
  const past = new Date(Date.now() - 120_000);
  await utimes(join(place, 'round-7'), past, past);
  await until(async () => {
    await Promise.all(others.map(({ it }) => it.check()));
    return others.some(({ seen }) => seen.loads > 0);
  });
  await pause(200);
  assert.equal(others[0].seen.loads + others[1].seen.loads, 1);
  for (const { it } of others) it.dispose();
});
