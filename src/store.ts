import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { type Role, parseHelper, stem } from './helpers';
import { type ImportedProblem, type Problem, type ProblemRef, type TestCase, parseProblemRef, problemId, problemUrl, slugify } from './model';

export const FOLDER = '.codeforces';
/** Stands for the question beside its solution. Opening it shows the statement. Holds the address, and the notes below it. */
export const QUESTION = '.problem';
const NAME = /^([A-Z0-9]+)\.json$/;

let counter = 0;
export const newTestId = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/** What comes from Codeforces. All of it can be downloaded again. */
interface Downloaded extends Omit<Problem, 'tests' | 'source' | 'notes' | 'openedAt'> {
  samples: Omit<TestCase, 'sample'>[];
}

/** What only the user has. */
interface Own extends Pick<Problem, 'name' | 'source' | 'openedAt' | 'notes'> {
  tests: Omit<TestCase, 'sample'>[];
}

/** Takes a `.problem` file apart. */
export function parseQuestion(text: string): { address?: string; ref?: ProblemRef; notes?: string } {
  const [first, ...rest] = text.trimStart().split('\n');
  const ref = parseProblemRef(first);
  const notes = (ref ? rest.join('\n') : text).trim();
  return { ...(ref && { address: first.trim(), ref }), notes: notes ? `${notes}\n` : undefined };
}

const joined = (notes = '', more = '') => (notes.includes(more.trim()) ? notes : [notes.trimEnd(), more.trim()].filter(Boolean).join('\n\n'));

const unmarked = ({ sample: _, ...test }: TestCase) => test;
const parse = <T>(text: string | undefined): T | undefined => {
  try {
    return text === undefined ? undefined : (JSON.parse(text) as T);
  } catch {
    return undefined;
  }
};
const read = (path: string) => readFile(path, 'utf8').catch(() => undefined);

/**
 * Everything about problems, in the solutions folder:
 *
 *     2301/C.py                      the solution
 *     2301/C.problem                 the question: its address and the user's notes
 *     .codeforces/cache/2301/C.html  the statement
 *     .codeforces/cache/2301/C.json  name, limits and samples
 *     .codeforces/tests/2301/C.json  the user's own tests, and which file is the solution
 *
 * The cache can be deleted at any time. What is missing is downloaded again.
 */
export class Store {
  private readonly problems = new Map<string, Problem>();
  private readonly folder: string;
  /** Where the folder really is, when `root` goes through a link. */
  private realRoot: string;
  /** Counts the changes to each problem made here, so a reload never undoes one. */
  private readonly changes = new Map<string, number>();
  /** What the files last held, so that saving a test does not write all the rest again. */
  private readonly written = new Map<string, string>();
  private writing: Promise<void> = Promise.resolve();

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
    await this.migrate();
    const refs = new Map((await Promise.all([this.list('cache'), this.list('tests')])).flat().map(ref => [problemId(ref), ref]));
    for (const id of this.problems.keys()) if (!refs.has(id) && untouched(id)) this.problems.delete(id);
    await Promise.all([...refs].map(([id, ref]) => this.readProblem(ref, () => untouched(id))));
  }

  private async list(kind: 'cache' | 'tests'): Promise<ProblemRef[]> {
    const contests = (await readdir(join(this.folder, kind)).catch(() => [] as string[])).filter(name => /^\d+$/.test(name));
    const found = contests.map(async contest => {
      const names = await readdir(join(this.folder, kind, contest)).catch(() => [] as string[]);
      return names.flatMap(name => {
        const index = NAME.exec(name)?.[1];
        return index ? { contestId: Number(contest), index } : [];
      });
    });
    return (await Promise.all(found)).flat();
  }

  private path(kind: 'cache' | 'tests', { contestId, index }: ProblemRef, type = 'json') {
    return join(this.folder, kind, String(contestId), `${index}.${type}`);
  }

  /** Reads one problem from disk, where another window may have put it. */
  async readProblem(ref: ProblemRef, wanted = () => true): Promise<Problem | undefined> {
    const { contestId, index } = ref;
    const paths = [this.path('cache', ref), this.path('tests', ref)];
    const texts = await Promise.all(paths.map(read));
    const downloaded = parse<Downloaded>(texts[0]);
    const own = parse<Own>(texts[1]);
    // A damaged file counts as a missing one.
    if (!downloaded && !own) return undefined;
    const id = problemId(ref);
    const { samples = [], ...facts } = downloaded ?? {};
    const problem: Problem = {
      ...facts,
      contestId,
      index,
      id,
      name: downloaded?.name ?? own?.name ?? id,
      ...(own?.source && { source: own.source }),
      ...(own?.openedAt && { openedAt: own.openedAt }),
      ...(own?.notes && { notes: own.notes }),
      tests: [...samples.map(test => ({ ...test, sample: true })), ...(own?.tests ?? []).map(test => ({ ...test, sample: false }))],
    };
    if (problem.source) problem.notes = await this.readNotes(problem);
    if (!wanted()) return undefined;
    paths.forEach((path, i) => (texts[i] === undefined ? this.written.delete(path) : this.written.set(path, texts[i])));
    return this.keep(problem);
  }

  /** Up to 0.8, there were two files for each problem right in `.codeforces`. */
  private async migrate() {
    const names = (await readdir(this.folder).catch(() => [] as string[])).filter(name => /^\d+[A-Z0-9]*\.json$/.test(name));
    for (const name of names) {
      const file = join(this.folder, name);
      const page = file.replace(/json$/, 'html');
      const old = parse<Problem>(await read(file));
      // Left alone, in case someone can still make something of it.
      if (!old?.id || !old.contestId || !old.index || !Array.isArray(old.tests)) continue;
      // Another window with the old version may have written the old file after this one moved it.
      const moved = await this.readProblem(old);
      const more = moved?.tests.filter(test => !test.sample && !old.tests.some(({ id }) => id === test.id)) ?? [];
      const problem = this.keep({ ...old, tests: [...old.tests, ...more] });
      const statement = await read(page);
      if (statement) await this.saveStatement(problem, statement);
      if (problem.source) {
        // Notes had a file of their own, and before 0.5 they were in here.
        const own = join(this.root, ...`${stem(problem.source)}.md`.split('/'));
        const notes = await read(own);
        problem.notes = joined(notes, problem.notes);
        await this.start(problem, problem.source);
        if (notes !== undefined) await rm(own);
      } else {
        await this.save(problem);
      }
      await Promise.all([file, page].map(path => rm(path, { force: true })));
    }
  }

  /**
   * Gives a problem its solution file, and puts the question beside it. Notes that
   * are there already stay, and those taken before join them.
   */
  async start(problem: Problem, source: string) {
    const before = problem.notes;
    problem.source = source;
    await this.saveNotes(problem, joined(await this.readNotes(problem), before));
    await this.save(problem);
  }

  questionPath(problem: Problem) {
    return problem.source && join(this.root, ...`${stem(problem.source)}${QUESTION}`.split('/'));
  }

  /** Recognises a solution by the question beside it, after `.codeforces` was deleted or the folder was moved. */
  async recover(file: string): Promise<Problem | undefined> {
    const path = this.relative(file);
    if (path === undefined || this.findByFile(file)) return undefined;
    const { ref } = parseQuestion((await read(join(this.root, ...`${stem(path)}${QUESTION}`.split('/')))) ?? '');
    if (!ref) return undefined;
    const id = problemId(ref);
    const known = this.problems.get(id);
    // A copy of a solution does not take over from the first one.
    if (known?.source && (await stat(this.sourcePath(known)!).catch(() => undefined))) return undefined;
    const problem = this.keep(known ?? { ...ref, id, name: id, tests: [] });
    await this.start(problem, path);
    return problem;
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

  /** The problem a file belongs to: its solution in any language, the question, or a helper such as a generator. */
  findByFile(file: string): Problem | undefined {
    const path = this.relative(file);
    if (path === undefined) return undefined;
    const named = (name: string | undefined) => this.all().find(problem => problem.source && stem(problem.source) === name);
    return named(stem(path)) ?? named(parseHelper(path)?.stem);
  }

  /** What a file does for its problem, unless it is the solution or the question. */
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

  async readNotes(problem: Problem): Promise<string | undefined> {
    const path = this.questionPath(problem);
    return path && parseQuestion((await read(path)) ?? '').notes;
  }

  /** Writes the question and the notes below it. */
  saveNotes(problem: Problem, text = problem.notes ?? ''): Promise<void> {
    const path = this.questionPath(problem);
    if (!path) return Promise.resolve();
    problem.notes = text.trim() ? `${text.trim()}\n` : undefined;
    return this.inTurn(async () => {
      const old = await read(path);
      const address = parseQuestion(old ?? '').address ?? problemUrl(problem);
      const content = `${address}\n${problem.notes ? `\n${problem.notes}` : ''}`;
      if (content !== old) await this.replace(path, content);
    });
  }

  async save(problem: Problem) {
    this.touch(problem.id);
    this.keep(problem);
    const { source, openedAt, notes, tests, ...facts } = problem;
    const samples = tests.filter(test => test.sample).map(unmarked);
    const own: Own = { name: problem.name, source, openedAt, notes: source ? undefined : notes, tests: tests.filter(test => !test.sample).map(unmarked) };
    const downloaded: Downloaded = { ...facts, samples };
    const isUsed = Boolean(source || openedAt || own.notes || own.tests.length);
    await this.write(this.path('cache', problem), downloaded);
    const path = this.path('tests', problem);
    if (isUsed) await this.write(path, own);
    else {
      await this.writing;
      if (this.written.delete(path)) await rm(path, { force: true });
    }
  }

  private write(path: string, content: Downloaded | Own): Promise<void> {
    const text = `${JSON.stringify(content, null, 2)}\n`;
    return this.inTurn(async () => {
      if (this.written.get(path) === text) return;
      await this.replace(path, text);
      this.written.set(path, text);
    });
  }

  /** Writes one after the other, so that the last change is also the one that stays. */
  private inTurn(work: () => Promise<void>): Promise<void> {
    const writing = this.writing.then(work);
    this.writing = writing.catch(() => {});
    return writing;
  }

  /** Writes a file in one go, so that nobody ever finds half of one. */
  private async replace(path: string, text: string) {
    await mkdir(dirname(path), { recursive: true });
    const draft = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(draft, text);
      await rename(draft, path);
    } catch (error) {
      await rm(draft, { force: true });
      throw error;
    }
  }

  private async saveStatement(ref: ProblemRef, html: string) {
    await this.replace(this.path('cache', ref, 'html'), html);
    // Statements belong to Codeforces, and there is no need to keep what can be downloaded.
    await writeFile(join(this.folder, 'cache', '.gitignore'), '*\n', { flag: 'wx' }).catch(() => {});
  }

  private touch(id: string) {
    this.changes.set(id, (this.changes.get(id) ?? 0) + 1);
  }

  /** Forgets a problem, its tests and its statement. The solution and notes are left alone. */
  async remove(id: string) {
    this.touch(id);
    const problem = this.problems.get(id);
    if (!problem) return;
    this.problems.delete(id);
    const files = [this.path('cache', problem), this.path('cache', problem, 'html'), this.path('tests', problem)];
    for (const file of files) this.written.delete(file);
    await Promise.all(files.map(file => rm(file, { force: true })));
    // Only goes if it is empty now.
    for (const folder of new Set(files.map(dirname))) await rmdir(folder).catch(() => {});
  }

  async statement(id: string): Promise<string | undefined> {
    const problem = this.problems.get(id);
    return problem && read(this.path('cache', problem, 'html'));
  }

  /** Takes over a problem from another store, statement and all. */
  async adopt(problem: Problem, from: Store): Promise<Problem> {
    const statement = await from.statement(problem.id);
    const own = this.keep(structuredClone(problem));
    await this.save(own);
    if (statement) await this.saveStatement(own, statement);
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
    // It may be here because someone deleted the files.
    for (const kind of ['cache', 'tests'] as const) this.written.delete(this.path(kind, problem));
    await this.save(problem);
    if (imported.statement) await this.saveStatement(problem, imported.statement);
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
