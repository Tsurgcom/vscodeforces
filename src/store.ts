import { mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { type Role, parseHelper, stem } from './helpers';
import { type ImportedProblem, type Problem, type ProblemRef, type TestCase, problemId, slugify } from './model';

export const FOLDER = '.codeforces';

let counter = 0;
export const newTestId = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/**
 * Problems, tests and statements, kept in `.codeforces/` so they travel with
 * the solutions. Notes are Markdown files beside each solution.
 */
export class Store {
  private readonly problems = new Map<string, Problem>();
  private readonly folder: string;
  /** Where the folder really is, when `root` goes through a link. */
  private realRoot: string;
  /** Counts the changes to each problem made here, so a reload never undoes one. */
  private readonly changes = new Map<string, number>();

  private constructor(readonly root: string) {
    this.folder = join(root, FOLDER);
    this.realRoot = root;
  }

  static async open(root: string): Promise<Store> {
    const store = new Store(root);
    store.realRoot = await realpath(root).catch(() => root);
    await store.reload();
    return store;
  }

  /** Reads everything again. Known problems stay the same objects. Another window may have changed them. */
  async reload() {
    const before = new Map(this.changes);
    const untouched = (id: string) => this.changes.get(id) === before.get(id);
    const names = await readdir(this.folder).catch(() => [] as string[]);
    const ids = names.flatMap(name => /^(\d+[A-Z0-9]*)\.json$/.exec(name)?.[1] ?? []);
    for (const id of this.problems.keys()) if (!ids.includes(id) && untouched(id)) this.problems.delete(id);
    await Promise.all(ids.map(id => this.readProblem(id, () => untouched(id))));
  }

  /** Reads one problem from disk, where another window may have put it. */
  async readProblem(id: string, wanted = () => true): Promise<Problem | undefined> {
    try {
      const problem = JSON.parse(await readFile(join(this.folder, `${id}.json`), 'utf8')) as Problem;
      if (!problem.id || !Array.isArray(problem.tests)) return undefined;
      // Notes from before 0.5 were in the JSON file and move out here.
      const legacy = Boolean(problem.source && problem.notes);
      if (problem.source && !legacy) problem.notes = await this.readNotes(problem);
      if (!wanted()) return undefined;
      const kept = this.keep(problem);
      if (legacy) await this.start(kept, kept.source!);
      return kept;
    } catch {
      // A damaged file only costs that one problem; loading it again repairs it.
      return undefined;
    }
  }

  /**
   * Gives a problem its solution file. Notes that are already beside that file
   * stay, and notes taken before there was a file join them.
   */
  async start(problem: Problem, source: string) {
    const old = problem.notes?.trim();
    problem.source = source;
    problem.notes = await this.readNotes(problem);
    if (old && !problem.notes?.includes(old)) {
      await this.saveNotes(problem, [problem.notes?.trimEnd(), old].filter(Boolean).join('\n\n'));
    }
    await this.save(problem);
  }

  /** A file name no other problem uses. Patterns such as `${index}` give many problems the same one. */
  freeSource(source: string, id: string): string {
    // `C.gen.cpp` is spoken for as well when another problem has `C.cpp`, and the other way round.
    const names = (path: string) => [stem(path).toLowerCase(), parseHelper(path)?.stem.toLowerCase()];
    const taken = (path: string) => {
      const [own, helped] = names(path);
      return this.all().some(other => {
        if (other.id === id || !other.source) return false;
        const [theirs, theirHelped] = names(other.source);
        return theirs === own || theirs === helped || theirHelped === own;
      });
    };
    return taken(source) ? source.replace(/(\.[^./]*)$/, `-${id}$1`) : source;
  }

  private keep(problem: Problem): Problem {
    const known = this.problems.get(problem.id);
    if (!known) {
      this.problems.set(problem.id, problem);
      return problem;
    }
    if (known !== problem) {
      for (const key of Object.keys(known) as (keyof Problem)[]) delete known[key];
      Object.assign(known, problem);
    }
    return known;
  }

  get(id: string) {
    return this.problems.get(id);
  }

  all() {
    return [...this.problems.values()];
  }

  round(contestId: number): Problem[] {
    return this.all().filter(problem => problem.contestId === contestId);
  }

  /** The problem a file belongs to: its solution in any language, its notes, or a helper such as a generator. */
  findByFile(file: string): Problem | undefined {
    const path = this.relative(file);
    if (path === undefined) return undefined;
    const named = (name: string | undefined) => this.all().find(problem => problem.source && stem(problem.source) === name);
    return named(stem(path)) ?? named(parseHelper(path)?.stem);
  }

  /** What a file does for its problem, unless it is the solution itself or its notes. */
  roleOf(file: string): Role | undefined {
    const path = this.relative(file);
    const source = path && this.findByFile(file)?.source;
    return source && stem(source) !== stem(path) ? parseHelper(path)?.role : undefined;
  }

  /** The path inside the folder with forward slashes, or nothing for files elsewhere. */
  relative(file: string): string | undefined {
    for (const root of [this.root, this.realRoot]) {
      const path = relative(root, file);
      if (path && !/^\.\.([\\/]|$)/.test(path) && !isAbsolute(path)) return path.split(sep).join('/');
    }
    return undefined;
  }

  sourcePath(problem: Problem) {
    return problem.source && join(this.root, ...problem.source.split('/'));
  }

  notesPath(problem: Problem) {
    return problem.source && join(this.root, ...`${stem(problem.source)}.md`.split('/'));
  }

  async readNotes(problem: Problem): Promise<string | undefined> {
    const path = this.notesPath(problem);
    return path && ((await readFile(path, 'utf8').catch(() => '')) || undefined);
  }

  /** Clearing the notes also removes their file. */
  async saveNotes(problem: Problem, text: string) {
    const path = this.notesPath(problem);
    if (!path) return;
    problem.notes = text.trim() ? `${text.trimEnd()}\n` : undefined;
    if (!problem.notes) return rm(path, { force: true });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, problem.notes);
  }

  async save(problem: Problem) {
    this.touch(problem.id);
    this.keep(problem);
    await mkdir(this.folder, { recursive: true });
    const { notes, ...data } = problem;
    await writeFile(join(this.folder, `${problem.id}.json`), `${JSON.stringify(problem.source ? data : problem, null, 2)}\n`);
  }

  private touch(id: string) {
    this.changes.set(id, (this.changes.get(id) ?? 0) + 1);
  }

  /** Forgets a problem, its tests and its statement. The solution and notes are left alone. */
  async remove(id: string) {
    this.touch(id);
    this.problems.delete(id);
    await Promise.all(['json', 'html'].map(type => rm(join(this.folder, `${id}.${type}`), { force: true })));
  }

  statement(id: string): Promise<string | undefined> {
    return readFile(join(this.folder, `${id}.html`), 'utf8').catch(() => undefined);
  }

  /** Takes over a problem from another store, statement and all. */
  async adopt(problem: Problem, from: Store): Promise<Problem> {
    const statement = await from.statement(problem.id);
    const own = this.keep(structuredClone(problem));
    await this.save(own);
    if (statement) await writeFile(join(this.folder, `${problem.id}.html`), statement);
    await from.remove(problem.id);
    return own;
  }

  /** Adds what a Codeforces page shows. Samples are replaced; the user's own tests stay. */
  async merge(ref: ProblemRef, imported: ImportedProblem): Promise<Problem> {
    const id = problemId(ref);
    const known = this.problems.get(id);
    const samples: TestCase[] = imported.tests.map(test => ({ id: newTestId(), sample: true, ...test }));
    this.touch(id);
    const problem = this.keep({
      ...known,
      ...ref,
      id,
      name: imported.name.replace(/^[A-Z]\d{0,2}\.\s+/, '') || known?.name || id,
      contestName: imported.contestName ?? known?.contestName,
      timeLimitMs: imported.timeLimitMs ?? known?.timeLimitMs,
      memoryLimitMb: imported.memoryLimitMb ?? known?.memoryLimitMb,
      interactive: imported.interactive ?? known?.interactive,
      editorial: imported.editorial ?? known?.editorial,
      tests: [...samples, ...(known?.tests.filter(test => !test.sample) ?? [])],
    });
    await this.save(problem);
    if (imported.statement) await writeFile(join(this.folder, `${id}.html`), imported.statement);
    return problem;
  }
}

/** Fills in the file pattern. The result always stays inside the solutions folder. */
export function sourceFor(pattern: string, problem: Problem, extension: string): string {
  const filled = pattern
    .replaceAll('${contest}', String(problem.contestId))
    .replaceAll('${index}', problem.index)
    .replaceAll('${slug}', slugify(problem.name) || problem.index.toLowerCase())
    .replaceAll('${rating}', String(problem.rating ?? 'unrated'));
  const parts = filled.split(/[\\/]+/).filter(part => part && part !== '.' && part !== '..');
  return (parts.length ? parts.join('/') : problem.id) + extension;
}
