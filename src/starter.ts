import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Memento } from 'vscode';
import type { ApiContest } from './api';

const WAITING = 'loadAtStart';
const HOUR = 3600_000;
/** How long to go on asking after the start. Codeforces is at its slowest then. */
const PATIENCE = 25 * 60_000;
const PAUSES = [3, 5, 10, 15, 30, 30, 60].map(seconds => seconds * 1000);
/** A window that has not touched its claim for this long is gone. */
const ABANDONED = 90_000;
const DONE = 'done';

export interface StarterEvents {
  /** The round as listed by Codeforces, asked for again only if `soon`. */
  find(contestId: number, soon: boolean): Promise<ApiContest | undefined>;
  /** Loads the problems, or throws if they are not there yet. */
  load(contestId: number): Promise<void>;
  /** What to call instead once there is no point in going on. */
  onGaveUp(name: string, error: unknown): void;
  onChange(): void;
  /** Whether the user is in this window, which then goes first. */
  isInFront(): boolean;
}

interface Waiting {
  name: string;
  /** In milliseconds. */
  start: number;
  duration: number;
}

/**
 * Loads the problems of chosen rounds when they start. The choice outlives a restart.
 * All windows watch the clock, and the one that claims a round by creating a file loads it.
 */
export class RoundStarter {
  private readonly working = new Set<number>();
  private readonly loading = new Set<number>();
  /** Ends the pause of a round early. */
  private readonly wake = new Map<number, () => void>();
  private disposed = false;

  constructor(
    private readonly memory: Memento,
    private readonly folder: string,
    private readonly events: StarterEvents,
    /** Shorter in tests. */
    private readonly pace = 1,
  ) {}

  private get waiting() {
    return this.memory.get<Record<string, Waiting>>(WAITING, {});
  }

  has(contestId: number) {
    return contestId in this.waiting;
  }

  isLoading(contestId: number) {
    return this.loading.has(contestId);
  }

  async add({ id, name, startTimeSeconds = 0, durationSeconds }: ApiContest) {
    await rm(this.claimFile(id), { force: true });
    await this.memory.update(WAITING, { ...this.waiting, [id]: { name, start: startTimeSeconds * 1000, duration: durationSeconds * 1000 } });
    this.events.onChange();
    await this.check();
  }

  async cancel(contestId: number) {
    const { [contestId]: _, ...rest } = this.waiting;
    await this.memory.update(WAITING, rest);
    this.wake.get(contestId)?.();
    this.events.onChange();
  }

  dispose() {
    this.disposed = true;
    for (const wake of [...this.wake.values()]) wake();
  }

  /** Call every half minute or so. Timers alone would be late after the computer has slept. */
  async check() {
    for (const [key, known] of Object.entries(this.waiting)) {
      const id = Number(key);
      if (this.working.has(id)) continue;
      const contest = await this.events.find(id, known.start - Date.now() < HOUR).catch(() => undefined);
      let { start } = known;
      if (contest?.startTimeSeconds && contest.startTimeSeconds * 1000 !== start && this.has(id)) {
        start = contest.startTimeSeconds * 1000;
        await this.memory.update(WAITING, { ...this.waiting, [id]: { ...known, start } });
      }
      const now = Date.now();
      if (contest?.phase === 'FINISHED' || now > start + known.duration) await this.cancel(id);
      else if (start - now < 60_000 * this.pace && this.has(id) && !this.working.has(id)) void this.work(id, known.name, start);
    }
  }

  private async work(id: number, name: string, start: number) {
    this.working.add(id);
    let beat: NodeJS.Timeout | undefined;
    try {
      // A moment late, and not everyone at once.
      await this.pause(id, start - Date.now() + (1000 + Math.random() * 2000) * this.pace);
      if (!this.events.isInFront()) await this.pause(id, 4000 * this.pace);
      if (!this.wanted(id) || !(await this.claim(id))) return;
      const file = this.claimFile(id);
      beat = setInterval(() => void utimes(file, new Date(), new Date()).catch(() => {}), ABANDONED / 4);
      this.loading.add(id);
      this.events.onChange();
      await this.persist(id, name, start);
    } catch (error) {
      console.error(error);
    } finally {
      clearInterval(beat);
      this.working.delete(id);
      if (this.loading.delete(id) && !this.disposed) this.events.onChange();
    }
  }

  private async persist(id: number, name: string, start: number) {
    const deadline = Date.now() + PATIENCE * this.pace;
    for (let attempt = 0; this.wanted(id); attempt++) {
      try {
        await this.events.load(id);
        await writeFile(this.claimFile(id), DONE);
        return await this.cancel(id);
      } catch (error) {
        if (!this.wanted(id)) break;
        if (Date.now() > deadline) {
          await this.cancel(id);
          this.events.onGaveUp(name, error);
          break;
        }
      }
      await this.pause(id, (PAUSES[attempt] ?? PAUSES.at(-1)!) * (0.8 + 0.4 * Math.random()) * this.pace);
      const contest = await this.events.find(id, true).catch(() => undefined);
      // Put off: wait for the new time like before.
      if ((contest?.startTimeSeconds ?? 0) * 1000 > Math.max(start, Date.now())) break;
    }
    await rm(this.claimFile(id), { force: true });
  }

  /** The user may have changed their mind, here or in another window. */
  private wanted(id: number) {
    return !this.disposed && this.has(id);
  }

  private claimFile(id: number) {
    return join(this.folder, `round-${id}`);
  }

  /** Only one window gets to say yes. */
  private async claim(id: number): Promise<boolean> {
    const file = this.claimFile(id);
    const mine = randomUUID();
    await mkdir(this.folder, { recursive: true });
    await this.tidy();
    const taken = await stat(file).catch(() => undefined);
    if (taken) {
      if ((await readFile(file, 'utf8').catch(() => '')) === DONE) {
        await this.cancel(id);
        return false;
      }
      if (Date.now() - taken.mtimeMs < ABANDONED) return false;
      // Moving works for one window only, unlike deleting.
      const old = `${file}-${mine}`;
      if (!(await rename(file, old).then(() => true, () => false))) return false;
      await rm(old, { force: true });
    }
    try {
      await writeFile(file, mine, { flag: 'wx' });
    } catch {
      return false;
    }
    // Another window may have moved this very file, taking it for the old one.
    await this.pause(id, 300 * this.pace);
    return (await readFile(file, 'utf8').catch(() => '')) === mine;
  }

  /** Claims of rounds that are long over. */
  private async tidy() {
    for (const name of await readdir(this.folder)) {
      const file = join(this.folder, name);
      const found = await stat(file).catch(() => undefined);
      if (found && Date.now() - found.mtimeMs > 48 * HOUR) await rm(file, { force: true });
    }
  }

  private pause(id: number, ms: number): Promise<void> {
    if (ms <= 0 || this.disposed) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        this.wake.delete(id);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake.set(id, done);
    });
  }
}
