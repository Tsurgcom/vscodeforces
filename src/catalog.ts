import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Api, ApiSubmission, ApiUser, CatalogProblem } from './api';
import type { CatalogData, CatalogRow, CatalogState, ProgressStatus } from './messages';
import { type ProblemRef, parseProblemRef } from './model';
import { type ProblemRecord, type Progress, addSubmissions, emptyProgress } from './progress';
import { isRecent } from './values';

const CATALOG_AGE = 12 * 3600_000;
const PROGRESS_AGE = 10 * 60_000;
const RECENT = 200;
/** Enough to cover the last few minutes. */
const LATEST = 30;

export interface CatalogEvents {
  /** The problem list itself was replaced. */
  onProblems(): void;
  /** Progress, user, loading state or error changed. */
  onChange(): void;
  onUser(user: ApiUser): Promise<void>;
}

/** The problem list and the user's progress through it, cached between sessions. */
export class Catalog {
  problems: CatalogProblem[] = [];
  data: CatalogData = { type: 'catalog', rows: [], tags: [] };
  private byId = new Map<string, CatalogProblem>();
  private byName = new Map<string, CatalogProblem[]>();
  private current = emptyProgress('');
  /** Ids under which problems were submitted lately, by name. */
  private readonly sentAs = new Map<string, string[]>();
  private restored?: Promise<number>;
  private syncedAt = 0;
  private busy = 0;
  private error?: string;

  constructor(
    private readonly api: Api,
    private readonly folder: string,
    private readonly account: () => ApiUser | undefined,
    private readonly events: CatalogEvents,
  ) {}

  get(id: string) {
    return this.byId.get(id);
  }

  /** Splits an id into round and problem. Some old problems have a number for a letter, so ask the list first. */
  refOf(id: string): ProblemRef | undefined {
    return this.byId.get(id) ?? parseProblemRef(id);
  }

  /** Progress of the current handle. Empty until it has loaded. */
  get progress(): Progress {
    const handle = this.handle();
    return same(this.current.handle, handle) ? this.current : emptyProgress(handle);
  }

  private handle() {
    return this.account()?.handle ?? '';
  }

  /** Deletes what was saved about an account. */
  async forget(handle: string) {
    if (same(this.current.handle, handle)) this.current = emptyProgress('');
    await rm(this.progressFile(handle), { force: true });
    this.events.onChange();
  }

  private progressFile(handle: string) {
    return join(this.folder, `progress-${handle.toLowerCase().replace(/[^\w.-]/g, '_')}.json`);
  }

  /** When a problem was solved, in seconds. Knows problems shared between divisions by either number. */
  solvedAt(problem: ProblemRef & { name: string }): number | undefined {
    return this.record(problem)?.solved;
  }

  status(problem: ProblemRef & { name: string }): ProgressStatus | undefined {
    return statusOf(this.record(problem));
  }

  /** Rejected submissions before the first accepted one. */
  tries(problem: ProblemRef & { name: string }): number {
    return this.record(problem)?.tries ?? 0;
  }

  /** The id a problem has in the problemset, whichever division it was opened in. */
  idOf({ contestId, index, name }: ProblemRef & { name: string }): string {
    return this.resolve(contestId, index, name);
  }

  private record({ contestId, index, name }: ProblemRef & { name: string }) {
    const { problems } = this.progress;
    const record = problems[this.resolve(contestId, index, name)];
    if (record) return record;
    // The problemset has nothing on a running round, so there only names tell which problems are shared.
    const twin = this.sentAs.get(name)?.find(id => problems[id] && Math.abs(parseInt(id, 10) - contestId) <= 2);
    return twin === undefined ? undefined : problems[twin];
  }

  state(): CatalogState {
    const progress: CatalogState['progress'] = {};
    for (const [id, record] of Object.entries(this.progress.problems)) progress[id] = statusOf(record)!;
    return { progress, loading: this.busy > 0, error: this.error };
  }

  /** Reads the saved problem list and progress, without going online. Resolves to the time the list was fetched. */
  async restore(): Promise<number> {
    this.restored ??= readJson<{ at: number; problems: CatalogProblem[] }>(this.file).then(saved => {
      if (!Array.isArray(saved?.problems)) return 0;
      if (!this.byId.size) this.setProblems(saved.problems);
      return saved.at;
    });
    await this.adopt();
    return this.restored;
  }

  /** Makes the saved progress of the current handle the one that is shown and added to. */
  private async adopt() {
    const handle = this.handle();
    if (!handle || same(this.current.handle, handle)) return;
    const saved = await readJson<Progress>(this.progressFile(handle));
    // Someone else may have been faster, or the user may have switched.
    if (same(this.current.handle, handle) || !same(this.handle(), handle)) return;
    this.current = saved?.version === 3 ? { ...saved, handle } : emptyProgress(handle);
    this.events.onChange();
  }

  async load(force = false) {
    await this.track(async () => {
      const fetchedAt = await this.restore();
      if (!force && isRecent(fetchedAt, CATALOG_AGE)) return;
      const problems = await this.api.problemset();
      this.setProblems(problems);
      const at = Date.now();
      this.restored = Promise.resolve(at);
      await this.write(this.file, { at, problems });
    });
    await this.loadProgress(force);
  }

  /** Brings in new submissions. Does nothing when that happened a moment ago, unless forced. */
  async loadProgress(force = false) {
    const handle = this.handle();
    // Which problem a submission belongs to is only known once there is a problemset.
    if (!handle || !this.byId.size) return this.events.onChange();
    if (!force && same(this.current.handle, handle) && isRecent(this.syncedAt, PROGRESS_AGE)) return;
    await this.track(async () => {
      const file = this.progressFile(handle);
      await this.adopt();
      if (!same(this.current.handle, handle)) return;
      const progress = this.current;
      this.syncedAt = Date.now();
      try {
        await this.events.onUser(await this.api.user(handle));
        this.events.onChange();
        let submissions = await this.api.submissions(handle, progress.newest ? RECENT : undefined);
        // After a long break there may be more new submissions than one page holds.
        const oldest = submissions.at(-1)?.id ?? 0;
        if (progress.newest && submissions.length === RECENT && oldest > progress.newest) {
          submissions = await this.api.submissions(handle);
        }
        this.count(progress, submissions);
        progress.newest = Math.max(progress.newest, submissions[0]?.id ?? 0);
      } catch (error) {
        this.syncedAt = 0;
        throw error;
      }
      await this.write(file, progress);
    });
  }

  /** Counts one submission right away, ahead of the next sync. */
  add(submission: ApiSubmission) {
    const count = () => {
      this.count(this.progress, [submission]);
      this.events.onChange();
    };
    if (same(this.current.handle, this.handle())) count();
    else void this.adopt().then(count);
  }

  /** Brings in what was sent in the last minutes, on the site or from another window. For use during a round. */
  async loadLatest() {
    const handle = this.handle();
    if (!handle) return;
    if (!this.byId.size || !same(this.current.handle, handle)) return this.load();
    const submissions = await this.api.submissions(handle, LATEST).catch(() => undefined);
    if (!submissions || !same(this.current.handle, handle)) return;
    this.count(this.current, submissions);
    this.events.onChange();
  }

  private count(progress: Progress, submissions: ApiSubmission[]) {
    addSubmissions(progress, submissions, this.resolve);
    for (const { problem } of submissions) {
      if (problem.contestId === undefined) continue;
      const id = this.resolve(problem.contestId, problem.index, problem.name);
      const ids = this.sentAs.get(problem.name) ?? [];
      if (!ids.includes(id)) this.sentAs.set(problem.name, [...ids, id]);
    }
  }

  private readonly resolve = (contestId: number, index: string, name: string) => {
    const id = `${contestId}${index}`;
    if (this.byId.has(id)) return id;
    // Rounds held in two divisions share problems, but the problemset lists each one once.
    return this.byName.get(name)?.find(p => Math.abs(p.contestId - contestId) <= 1)?.id ?? id;
  };

  private get file() {
    return join(this.folder, 'problemset.json');
  }

  private setProblems(problems: CatalogProblem[]) {
    this.problems = problems;
    this.byId = new Map(problems.map(p => [p.id, p]));
    this.byName = new Map();
    for (const p of problems) this.byName.set(p.name, [...(this.byName.get(p.name) ?? []), p]);
    const tags = [...new Set(problems.flatMap(p => p.tags))].sort();
    const position = new Map(tags.map((tag, i) => [tag, i]));
    const rows = problems.map(
      (p): CatalogRow => [p.id, p.name, p.rating ?? 0, p.tags.map(tag => position.get(tag)!), p.solvedCount],
    );
    this.data = { type: 'catalog', rows, tags };
    this.events.onProblems();
  }

  private async track(work: () => Promise<void>) {
    this.busy++;
    this.error = undefined;
    this.events.onChange();
    try {
      await work();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.busy--;
      this.events.onChange();
    }
  }

  private async write(file: string, value: unknown) {
    await mkdir(this.folder, { recursive: true });
    await writeFile(file, JSON.stringify(value));
  }
}

/** Codeforces does not tell handles apart by case. */
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const statusOf = (record?: ProblemRecord) => record && (record.solved ? 'solved' : 'tried');

const readJson = async <T>(file: string): Promise<T | undefined> => {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
};
