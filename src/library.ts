import type { Memento } from 'vscode';
import type { Catalog } from './catalog';
import type { LibraryItem, LibraryState } from './messages';
import { EDITORIALS, type ReviewList } from './review';
import type { Store } from './store';
import { type Suggestions, estimateLevel, suggest } from './suggest';

const SAVED = 'savedProblems';
const DISMISSED = 'dismissedProblems';
const LEVEL = 'practiceLevel';

/** The user's own view of the problemset: what they saved, started and solved, and what to try next. */
export class Library {
  private round = 0;
  private cached?: { key: string; result: Suggestions };
  private revision = 0;

  constructor(
    private readonly memory: Memento & { setKeysForSync?(keys: readonly string[]): void },
    private readonly catalog: Catalog,
    private readonly store: () => Store | undefined,
    private readonly rating: () => number | undefined,
    private readonly contestName: (contestId: number) => string | undefined,
    private readonly reviews: ReviewList,
  ) {
    memory.setKeysForSync?.([SAVED, DISMISSED, LEVEL, EDITORIALS]);
  }

  /** Saved problems, with the time each one was saved. */
  private get saved() {
    return this.memory.get<Record<string, number>>(SAVED, {});
  }

  isSaved(id: string) {
    return id in this.saved;
  }

  /** Call when problems, progress or contest names change, so suggestions are worked out again. */
  invalidate() {
    this.revision++;
  }

  /** Saves problems, or takes them off the list if all of them are saved. */
  async toggleSaved(ids: string[]) {
    const saved = { ...this.saved };
    const added = ids.filter(id => !(id in saved));
    // The last one saved comes first in the list, and several keep their order.
    const now = Date.now();
    if (added.length) added.forEach((id, i) => (saved[id] = now - i));
    else for (const id of ids) delete saved[id];
    await this.memory.update(SAVED, saved);
  }

  async dismiss(ids: string[]) {
    await this.memory.update(DISMISSED, [...this.memory.get<string[]>(DISMISSED, []), ...ids]);
    this.invalidate();
  }

  async setLevel(level: number) {
    await this.memory.update(LEVEL, level || undefined);
    this.invalidate();
  }

  shuffle() {
    this.round++;
    this.invalidate();
  }

  /** The rating set by the user, if any, and the one worked out for them. */
  get levels() {
    return {
      chosen: this.memory.get<number>(LEVEL, 0),
      estimated: estimateLevel(this.rating(), this.catalog.problems, this.catalog.progress),
    };
  }

  state(): LibraryState {
    const { chosen, estimated } = this.levels;
    const level = chosen || estimated;
    const { unfinished, fresh } = this.suggestions(level);
    return { saved: Object.keys(this.saved), mine: this.mine(unfinished), level, suggested: fresh };
  }

  private suggestions(level: number): Suggestions {
    if (!this.catalog.problems.length) return { unfinished: [], fresh: [] };
    const today = new Date().toDateString();
    const abandoned = new Set(this.store()?.all().flatMap(problem => (problem.abandoned ? [problem.id] : [])));
    const key = [today, this.round, level, this.revision, ...abandoned].join('/');
    if (this.cached?.key === key) return this.cached.result;
    const dismissed = new Set(this.memory.get<string[]>(DISMISSED, []));
    const { problems, progress } = this.catalog;
    const skip = (id: string) => dismissed.has(id) || abandoned.has(id);
    const seed = `${today}/${this.round}/`;
    const now = Date.now() / 1000;
    const reviews = this.reviews.due(progress, id => skip(id) || !this.catalog.get(id), seed, now);
    const result = suggest({ problems, progress, level, skip, seed, now, contestName: this.contestName, reviews });
    this.cached = { key, result };
    return result;
  }

  private mine(unfinished: Suggestions['unfinished']): LibraryItem[] {
    const { saved } = this;
    const items = new Map<string, LibraryItem>();
    for (const problem of this.store()?.all() ?? []) {
      // Importing a whole round is not the same as starting all of its problems.
      const started = Boolean(problem.source);
      if (!started && !(problem.id in saved) && !problem.notes) continue;
      items.set(problem.id, {
        id: problem.id,
        name: problem.name,
        rating: problem.rating,
        group: problem.abandoned ? 'abandoned' : started ? 'started' : 'saved',
        at: problem.openedAt ?? 0,
        notes: problem.notes,
        local: started,
      });
    }
    for (const [id, at] of Object.entries(saved)) {
      const known = this.catalog.get(id);
      if (!items.has(id)) items.set(id, { id, name: known?.name ?? id, rating: known?.rating, group: 'saved', at, local: false });
    }
    for (const { id, last, reason } of unfinished) {
      const known = this.catalog.get(id)!;
      if (!items.has(id)) items.set(id, { id, name: known.name, rating: known.rating, group: 'started', at: last * 1000, reason, local: false });
    }
    for (const item of items.values()) {
      const ref = this.catalog.refOf(item.id);
      const solved = ref && this.catalog.solvedAt({ ...ref, name: item.name });
      if (solved) Object.assign(item, { group: 'solved', at: solved * 1000 });
    }
    return [...items.values()].sort((a, b) => b.at - a.at);
  }
}
