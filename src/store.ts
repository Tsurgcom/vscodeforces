import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ApiProblem } from './api';
import { move } from './files';
import { type Role, parseHelper, stem } from './helpers';
import {
  type ImportedProblem,
  type Problem,
  type ProblemRef,
  type TestCase,
  contestUrl,
  fileName,
  parseContestId,
  parseProblemRef,
  problemId,
  problemUrl,
  slugify,
} from './model';

export const FOLDER = '.codeforces';
/** Stands for the question beside its solution. Opening it shows the statement. Holds the address, and the notes below it. */
export const QUESTION = '.problem';
/** Stands for a whole contest. Opening it shows what is solved. Holds the address. */
const CONTEST = '.contest';
const NAME = /^([A-Z0-9]+)\.json$/;

let counter = 0;
export const newTestId = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/** What comes from Codeforces. All of it can be downloaded again. */
interface Downloaded extends Omit<Problem, 'tests' | 'source' | 'notes' | 'openedAt' | 'namelessFile'> {
  samples: Omit<TestCase, 'sample'>[];
}

/** What only the user has. */
interface Own extends Pick<Problem, 'name' | 'source' | 'openedAt' | 'notes' | 'namelessFile'> {
  tests: Omit<TestCase, 'sample'>[];
}

export interface ContestRecord {
  name?: string;
  startTimeSeconds?: number;
  /** Nothing about it changes any more. */
  over: boolean;
  problems: ApiProblem[];
}

/** Patterns for the names of new files, without their extensions. Files that are there keep their names. */
export interface FileNames {
  question: string;
  contest: string;
}

const DEFAULT_NAMES: FileNames = { question: '${index}. ${name}', contest: '' };

interface Question {
  path: string;
  address?: string;
  ref?: ProblemRef;
  notes?: string;
}

/** Takes a `.problem` file apart. */
export function parseQuestion(text: string): { address?: string; ref?: ProblemRef; notes?: string } {
  const [first, ...rest] = text.trimStart().split('\n');
  const ref = parseProblemRef(first);
  const notes = (ref ? rest.join('\n') : text).trim();
  return { ...(ref && { address: first.trim(), ref }), notes: notes ? `${notes}\n` : undefined };
}

const json = (content: Downloaded | Own) => `${JSON.stringify(content, null, 2)}\n`;
const tidy = (notes: string) => (notes.trim() ? `${notes.trim()}\n` : undefined);
const questionText = (address: string, notes: string | undefined) => `${address}\n${notes ? `\n${notes}` : ''}`;

/** Changes the notes in the file of a question that belongs to no solution we know. */
export async function writeNotes(file: string, ref: ProblemRef, notes: string) {
  const { address } = parseQuestion((await read(file)) ?? '');
  await replaceFile(file, questionText(address ?? problemUrl(ref), tidy(notes)));
}

/** Writes a file in one go, so that nobody ever finds half of one. */
async function replaceFile(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  const draft = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(draft, text);
    await move(draft, path);
  } catch (error) {
    await rm(draft, { force: true });
    throw error;
  }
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
/** Only what has the shape we write. Someone else may have made the folder. */
const parseWith = <T>(list: keyof T, text: string | undefined): T | undefined => {
  const content = parse<T>(text);
  return Array.isArray(content?.[list]) ? content : undefined;
};
const read = (path: string) => readFile(path, 'utf8').catch(() => undefined);

/**
 * Everything about problems, in the solutions folder:
 *
 *     2301 Codeforces Round 1053/
 *       C.py                         the solution
 *       C. Big XOR.problem           the question: its address and the user's notes
 *       .contest                     the contest: its address
 *     .codeforces/cache/2301/C.html  the statement
 *     .codeforces/cache/2301/C.json  name, limits and samples
 *     .codeforces/cache/2301/contest.json  the list of its problems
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
  /** Files with the user's tests that could not be read. */
  private readonly damaged = new Set<string>();
  /** Problems whose notes are on their way to the file. */
  private readonly noting = new Map<string, symbol>();

  private constructor(
    readonly root: string,
    private readonly names: () => FileNames,
  ) {
    this.folder = join(root, FOLDER);
    this.realRoot = root;
  }

  /** `names` is asked whenever a file is made. */
  static async open(root: string, names = () => DEFAULT_NAMES): Promise<Store> {
    const store = new Store(root, names);
    store.realRoot = await realpath(root).catch(() => root);
    await store.reload();
    return store;
  }

  /** Reads everything again. Known problems stay the same objects. Another window may have changed them. */
  async reload() {
    const before = new Map(this.changes);
    await this.writing;
    const untouched = (id: string) => this.changes.get(id) === before.get(id);
    const refs = new Map((await Promise.all([this.list('cache'), this.list('tests')])).flat().map(ref => [problemId(ref), ref]));
    for (const id of this.problems.keys()) if (!refs.has(id) && untouched(id)) this.problems.delete(id);
    const folders = new Map<string, Promise<Question[]>>();
    const questionsIn = (folder: string) => {
      if (!folders.has(folder)) folders.set(folder, this.questionsIn(folder));
      return folders.get(folder)!;
    };
    await Promise.all([...refs].map(([id, ref]) => this.readProblem(ref, () => untouched(id) && !this.noting.has(id), questionsIn)));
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
  async readProblem(ref: ProblemRef, wanted = () => true, questionsIn?: (folder: string) => Promise<Question[]>): Promise<Problem | undefined> {
    const { contestId, index } = ref;
    const paths = [this.path('cache', ref), this.path('tests', ref)];
    const texts = await Promise.all(paths.map(read));
    const downloaded = parseWith<Downloaded>('samples', texts[0]);
    const own = parseWith<Own>('tests', texts[1]);
    // Whatever is wrong with it, only the user has what is in there.
    if (!own && (await stat(paths[1]).catch(() => undefined))) this.damaged.add(paths[1]);
    else this.damaged.delete(paths[1]);
    // A damaged file counts as a missing one.
    if (!downloaded && !own) return undefined;
    const id = problemId(ref);
    const { samples = [], source: _, namelessFile: __, editorial, ...facts }: Partial<Downloaded & Own> = downloaded ?? {};
    // Files at this path get opened, run, submitted and removed, so it must not lead out of the folder.
    const source = typeof own?.source === 'string' && this.relative(join(this.root, own.source)) !== undefined ? own.source : undefined;
    const problem: Problem = {
      ...facts,
      contestId,
      index,
      id,
      name: downloaded?.name ?? own?.name ?? id,
      ...(source && { source }),
      ...(/^https?:\/\//.test(editorial ?? '') && { editorial }),
      ...(own?.openedAt && { openedAt: own.openedAt }),
      ...(own?.notes && { notes: own.notes }),
      ...(own?.namelessFile && { namelessFile: own.namelessFile }),
      tests: [...samples.map(test => ({ ...test, sample: true })), ...(own?.tests ?? []).map(test => ({ ...test, sample: false }))],
    };
    if (problem.source) problem.notes = (await this.findQuestion(problem, questionsIn))?.notes;
    if (!wanted()) return undefined;
    paths.forEach((path, i) => (texts[i] === undefined ? this.written.delete(path) : this.written.set(path, texts[i])));
    return this.keep(problem);
  }

  /**
   * Gives a problem its solution file, and puts the question beside it. Notes that
   * are there already stay, and those taken before join them.
   */
  async start(problem: Problem, source: string) {
    const before = problem.notes;
    problem.source = source;
    await this.saveNotes(problem, joined((await this.findQuestion(problem))?.notes, before));
    await this.save(problem);
  }

  private async questionsIn(folder: string): Promise<Question[]> {
    const names = (await readdir(folder).catch(() => [] as string[])).filter(name => name.endsWith(QUESTION));
    return Promise.all(names.map(async name => ({ path: join(folder, name), ...parseQuestion((await read(join(folder, name))) ?? '') })));
  }

  /** The file of a question. The address in it counts, so it may have any name. */
  async findQuestion(problem: Problem, questionsIn = (folder: string) => this.questionsIn(folder)): Promise<Question | undefined> {
    if (!problem.source) return undefined;
    const all = await questionsIn(dirname(this.sourcePath(problem)!));
    const named = `${questionName(this.names().question, problem)}${QUESTION}`;
    return all.find(({ ref }) => ref && problemId(ref) === problem.id) ?? all.find(({ ref, path }) => !ref && basename(path) === named);
  }

  /** Where the question goes, unless a file of that name is there already. */
  private async newQuestionPath(problem: Problem) {
    const folder = dirname(this.sourcePath(problem)!);
    const title = questionName(this.names().question, problem);
    const path = join(folder, `${title}${QUESTION}`);
    const { ref } = parseQuestion((await read(path)) ?? problemUrl(problem));
    return ref && problemId(ref) === problem.id ? path : join(folder, `${title} (${problem.id})${QUESTION}`);
  }

  /**
   * Finds out which problem a file solves from the questions beside it. `nameOf` knows
   * the names of problems, for solutions called after them.
   */
  private async identify(file: string, nameOf: (id: string) => string | undefined): Promise<ProblemRef | undefined> {
    const path = this.relative(file);
    if (path === undefined || parseHelper(path)) return undefined;
    const refs = (await this.questionsIn(dirname(file))).flatMap(({ ref }) => ref ?? []);
    const fits = (test: (ref: ProblemRef) => boolean) => {
      const found = refs.filter(test);
      return found.length === 1 ? found[0] : undefined;
    };
    // `C`, `C-big-xor`, `2301C` and `big-xor` all fit, and so does `C/main`.
    const calls = stem(path).toLowerCase().split('/').slice(-2).reverse();
    const words = calls.map(call => call.split(/[^a-z0-9]+/));
    return (
      fits(ref => words.some(all => all.includes(problemId(ref).toLowerCase()))) ??
      fits(ref => words[0][0] === ref.index.toLowerCase()) ??
      fits(ref => calls.includes(slugify(nameOf(problemId(ref)) ?? '-'))) ??
      fits(ref => calls[1] === ref.index.toLowerCase())
    );
  }

  /** Recognises a solution after `.codeforces` was deleted or the folder was moved. */
  async recover(file: string, nameOf: (id: string) => string | undefined = () => undefined): Promise<Problem | undefined> {
    const ref = this.findByFile(file) ? undefined : await this.identify(file, nameOf);
    if (!ref) return undefined;
    const id = problemId(ref);
    const known = this.problems.get(id);
    // A copy of a solution does not take over from the first one.
    if (known && (await this.hasSolution(known))) return undefined;
    const problem = this.keep(known ?? { ...ref, id, name: id, tests: [] });
    await this.start(problem, this.relative(file)!);
    return problem;
  }

  async hasSolution(problem: Problem): Promise<boolean> {
    return problem.source !== undefined && Boolean(await stat(this.sourcePath(problem)!).catch(() => undefined));
  }

  /** Looks through all folders for the file of a question, which the user may have moved. */
  async searchQuestion(id: string): Promise<string | undefined> {
    const folders = [this.root];
    for (const folder of folders) {
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
      const found = entries.some(entry => entry.name.endsWith(QUESTION)) && (await this.questionsIn(folder)).find(({ ref }) => ref && problemId(ref) === id);
      if (found) return found.path;
      for (const entry of entries) if (entry.isDirectory() && !/^\.|^node_modules$/.test(entry.name)) folders.push(join(folder, entry.name));
    }
    return undefined;
  }

  /** Puts a file for the whole contest beside its solutions, unless there is one. */
  async saveContest(problem: Problem, contestName = problem.contestName) {
    const name = contestFileName(this.names().contest, { ...problem, contestName });
    const path = join(dirname(this.sourcePath(problem)!), `${name}${CONTEST}`);
    if (await this.findContest(problem.contestId)) return;
    await writeFile(path, `${contestUrl(problem.contestId)}\n`, { flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
  }

  /** The file of a contest, under whatever name. */
  async findContest(contestId: number): Promise<string | undefined> {
    const folders = new Set(this.round(contestId).flatMap(problem => (problem.source ? dirname(this.sourcePath(problem)!) : [])));
    for (const folder of folders) {
      for (const name of await readdir(folder).catch(() => [] as string[])) {
        if (name.endsWith(CONTEST) && parseContestId((await read(join(folder, name))) ?? '') === contestId) return join(folder, name);
      }
    }
    return undefined;
  }

  /** The problems of a contest, as Codeforces last listed them. */
  async readContest(contestId: number): Promise<ContestRecord | undefined> {
    return parse<ContestRecord>(await read(this.contestPath(contestId)));
  }

  writeContest(contestId: number, record: ContestRecord): Promise<void> {
    return this.inTurn(() => replaceFile(this.contestPath(contestId), `${JSON.stringify(record, null, 2)}\n`));
  }

  private contestPath(contestId: number) {
    return join(this.folder, 'cache', String(contestId), 'contest.json');
  }

  /**
   * Where a new solution goes: where its question is already, or into the folder its contest
   * has, even if the user renamed that, or else where the pattern says.
   */
  async newSource(pattern: string, problem: Problem, extension: string, nameOf: (id: string) => string | undefined = () => undefined): Promise<string> {
    const source = sourceFor(pattern, problem, extension);
    const question = await this.searchQuestion(problem.id);
    const folder = question ? this.folderOf(question) : isByContest(pattern) ? await this.contestFolder(problem.contestId) : undefined;
    const path = this.freeSource(folder === undefined ? source : [...folder.split('/').filter(Boolean), source.split('/').at(-1)].join('/'), problem.id);
    // There may be a solution of another problem that is not known at the moment.
    const owner = (await stat(join(this.root, path)).catch(() => undefined)) && (await this.identify(join(this.root, path), nameOf));
    return owner && problemId(owner) !== problem.id ? path.replace(/(\.[^./]*)$/, `-${problem.id}$1`) : path;
  }

  /** The folder that has the solutions of one contest and of no other. */
  private async contestFolder(contestId: number): Promise<string | undefined> {
    const folderOf = ({ source }: Problem) => source?.split('/').slice(0, -1).join('/');
    for (const problem of this.round(contestId)) {
      const folder = folderOf(problem);
      if (!folder || this.all().some(other => other.contestId !== contestId && folderOf(other) === folder)) continue;
      if (await this.hasSolution(problem)) return folder;
    }
    return undefined;
  }

  /** The folder of a file, relative to the root and with forward slashes. */
  private folderOf(file: string) {
    return this.relative(file)?.split('/').slice(0, -1).join('/');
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

  /** The problem a file belongs to: its solution in any language, or a helper such as a generator. */
  findByFile(file: string): Problem | undefined {
    const path = this.relative(file);
    if (path === undefined) return undefined;
    const named = (name: string | undefined) => this.all().find(problem => problem.source && stem(problem.source) === name);
    return named(stem(path)) ?? named(parseHelper(path)?.stem);
  }

  /** What a file does for its problem, unless it is the solution. */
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

  /** Brings in notes that changed in the files of a folder. Returns whether any did. */
  refreshNotes(folder: string): Promise<boolean> {
    let changed = false;
    const inside = this.folderOf(join(folder, 'any'));
    return this.inTurn(async () => {
      const questions = await this.questionsIn(folder);
      for (const problem of this.all()) {
        // What is about to be written is newer than what the file says.
        if (!problem.source || this.noting.has(problem.id) || problem.source.split('/').slice(0, -1).join('/') !== inside) continue;
        const notes = (await this.findQuestion(problem, async () => questions))?.notes;
        if (notes === problem.notes || this.noting.has(problem.id)) continue;
        problem.notes = notes;
        changed = true;
      }
    }).then(() => changed);
  }

  /** Makes sure that the question is beside the solution. If it is, its notes count, and not those in memory. */
  async ensureQuestion(problem: Problem): Promise<void> {
    if (!problem.source || this.noting.has(problem.id)) return;
    const found = await this.findQuestion(problem);
    if (found) problem.notes = found.notes;
    if (!found?.address || this.isUnnamed(found, problem)) await this.saveNotes(problem);
  }

  /** The file was made before the name of the problem was known. */
  private isUnnamed({ path }: Question, problem: Problem) {
    return basename(path) === problem.namelessFile && problem.name !== problem.id;
  }

  /** Writes the question and the notes below it. */
  async saveNotes(problem: Problem, text = problem.notes ?? ''): Promise<void> {
    if (!problem.source) return;
    problem.notes = tidy(text);
    const turn = Symbol();
    this.noting.set(problem.id, turn);
    try {
      await this.inTurn(async () => {
        const old = await this.findQuestion(problem);
        const isNew = !old || this.isUnnamed(old, problem);
        const path = isNew ? await this.newQuestionPath(problem) : old.path;
        if (isNew) problem.namelessFile = problem.name === problem.id ? basename(path) : undefined;
        const content = questionText(old?.address ?? problemUrl(problem), problem.notes);
        if (path !== old?.path || content !== (await read(path))) await replaceFile(path, content);
        if (old && path !== old.path) await rm(old.path, { force: true });
      });
    } finally {
      if (this.noting.get(problem.id) === turn) this.noting.delete(problem.id);
    }
  }

  async save(problem: Problem) {
    this.touch(problem.id);
    this.keep(problem);
    const { source, openedAt, notes, namelessFile, tests, ...facts } = problem;
    const samples = tests.filter(test => test.sample).map(unmarked);
    const own: Own = { name: problem.name, source, openedAt, notes: source ? undefined : notes, namelessFile, tests: tests.filter(test => !test.sample).map(unmarked) };
    const downloaded: Downloaded = { ...facts, samples };
    const isUsed = Boolean(source || openedAt || own.notes || own.tests.length);
    const path = this.path('tests', problem);
    const drafts = [json(downloaded), json(own)];
    // Both files in one turn, so whoever waits for it finds all of the change.
    return this.inTurn(async () => {
      await this.write(this.path('cache', problem), drafts[0]);
      if (this.damaged.delete(path)) await rename(path, `${path}.damaged`);
      if (isUsed) await this.write(path, drafts[1]);
      else if (this.written.delete(path)) await rm(path, { force: true });
    });
  }

  private async write(path: string, text: string) {
    if (this.written.get(path) === text) return;
    await replaceFile(path, text);
    this.written.set(path, text);
  }

  /** Writes one after the other, so that the last change is also the one that stays. */
  private inTurn(work: () => Promise<void>): Promise<void> {
    const writing = this.writing.then(work);
    this.writing = writing.catch(() => {});
    return writing;
  }

  private async saveStatement(ref: ProblemRef, html: string) {
    await replaceFile(this.path('cache', ref, 'html'), html);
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
    await this.writing;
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
  const parts = fill(pattern, problem).split(/[\\/]+/).map(usable).filter(part => part && part !== '.' && part !== '..');
  return (parts.length ? parts.join('/') : problem.id) + extension;
}

/** The name of a question file. While the problem's name is unknown, only the rest of the pattern is left. */
export const questionName = (pattern: string, problem: Problem) => usable(fileName(fill(pattern, problem))) || fileName(fill(DEFAULT_NAMES.question, problem));

/** The name of a contest file. It may be empty, for a file called `.contest`. */
export const contestFileName = (pattern: string, problem: Problem) => usable(fileName(fill(pattern, problem)));

function fill(pattern: string, problem: Problem) {
  const values: Record<string, string> = {
    contest: String(problem.contestId),
    contestName: fileName(problem.contestName ?? ''),
    index: problem.index,
    name: problem.name === problem.id ? '' : fileName(problem.name),
    slug: slugify(problem.name) || problem.index.toLowerCase(),
    rating: String(problem.rating ?? 'unrated'),
    solution: stem(problem.source ?? '').split('/').at(-1)!,
  };
  return pattern.replace(/\$\{(\w+)\}/g, (all, name) => values[name] ?? all);
}

/** Windows keeps some names for devices, whatever comes after the dot. */
const usable = (part: string) => part.trim().replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '$1_');

/** Whether a file pattern gives every contest a folder of its own. */
export const isByContest = (pattern: string) => /\$\{contest(Name)?\}.*[\\/]/.test(pattern) && !/\$\{(index|slug|rating)\}.*[\\/]/.test(pattern);
