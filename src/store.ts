import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readdir, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ApiProblem } from './api';
import { create, move, putAside, readIfThere } from './files';
import { type Role, parseHelper, stem } from './helpers';
import {
  type ImportedProblem,
  type Problem,
  type ProblemRef,
  type TestCase,
  contestUrl,
  cut,
  fileName,
  parseContestId,
  problemId,
  problemUrl,
  slugify,
} from './model';
import { findPictures, loadPictures } from './pictures';
import { type QuestionFile, describe, isWithoutText, parseQuestion, questionText } from './question';

export { parseQuestion };
export const FOLDER = '.codeforces';
/** Stands for the question beside its solution. Opening it shows the statement. See `question.ts` for what is in it. */
export const QUESTION = '.problem';
/** Stands for a whole contest. Opening it shows what is solved. Holds the address. */
const CONTEST = '.contest';
const NAME = /^([A-Z0-9]+)\.json$/;

let counter = 0;
export const newTestId = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;

/** What comes from Codeforces. All of it can be downloaded again. */
interface Downloaded extends Omit<Problem, 'tests' | 'source' | 'notes' | 'openedAt' | 'abandoned' | 'again' | 'namelessFile'> {
  samples: Omit<TestCase, 'sample'>[];
}

/** What only the user has. */
interface Own extends Pick<Problem, 'name' | 'source' | 'openedAt' | 'abandoned' | 'again' | 'notes' | 'namelessFile'> {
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
  /** Question files get the text of the question. */
  withText?: boolean;
}

const DEFAULT_NAMES: FileNames = { question: '${index}. ${name}', contest: '' };

interface Question extends QuestionFile {
  path: string;
  /** Why it could not be read. */
  error?: unknown;
}

const json = (content: Downloaded | Own) => `${JSON.stringify(content, null, 2)}\n`;
const tidy = (notes: string) => (notes.trim() ? `${notes.trim()}\n` : undefined);

/** Changes the notes in the file of a question that belongs to no solution we know. `base` is what they were made from. */
export async function writeNotes(file: string, ref: ProblemRef, notes: string, base?: string) {
  const old = parseQuestion((await readText(file)) ?? '');
  await replaceQuestion(file, questionText(old, old.address ?? problemUrl(ref), withChanges(notes, base, old.notes)));
}

/** Adds to notes what someone else has written into their file since `base`. */
function withChanges(notes: string, base: string | undefined, now = '') {
  if (base === undefined) return notes;
  const [before, after] = [base, now].map(text => text.replaceAll('\r\n', '\n').trim().split('\n'));
  let start = 0;
  while (start < after.length && after[start] === before[start]) start++;
  let end = 0;
  while (end < Math.min(before.length, after.length) - start && after.at(-1 - end) === before.at(-1 - end)) end++;
  return joined(notes, after.slice(start, after.length - end).join('\n'));
}

/** Notes in another encoding would not survive this, so the file that has them stays. */
async function replaceQuestion(path: string, text: string) {
  const old = await readIfThere(path);
  if (old && !isUtf8(old)) await putAside(path);
  await replaceFile(path, text);
}

/** Writes a file in one go, so that nobody ever finds half of one. */
async function replaceFile(path: string, text: string | Buffer) {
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
/** The same for equal tests, in whatever order they were written down. */
const print = (test: Omit<TestCase, 'sample'>) => JSON.stringify(Object.entries(test).filter(([, value]) => value !== undefined).sort());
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
const readText = async (path: string) => (await readIfThere(path))?.toString('utf8');
const read = (path: string) => readText(path).catch(() => undefined);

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
 *     .codeforces/cache/pictures/2301/C/   the pictures in the statement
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
  /** Problems whose notes are on their way to the file. */
  private readonly noting = new Map<string, symbol>();
  /** Folders whose notes are about to be read. */
  private readonly refreshing = new Set<string>();
  /** Problems whose pictures are on their way. */
  private readonly picturing = new Map<string, Promise<void>>();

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
    await store.reload();
    return store;
  }

  /** Reads everything again. Known problems stay the same objects. Another window may have changed them. */
  async reload() {
    const before = new Map(this.changes);
    // A drive may only be there by now.
    this.realRoot = await realpath(this.root).catch(() => this.root);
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
    // A damaged file counts as a missing one.
    if (!downloaded && !own) return undefined;
    const id = problemId(ref);
    const { samples = [], source: _, namelessFile: __, editorial, ...facts }: Partial<Downloaded & Own> = downloaded ?? {};
    const source = own && this.sourceIn(own);
    const problem: Problem = {
      ...facts,
      contestId,
      index,
      id,
      name: downloaded?.name ?? own?.name ?? id,
      ...(source && { source }),
      ...(/^https?:\/\//.test(editorial ?? '') && { editorial }),
      ...(own?.openedAt && { openedAt: own.openedAt }),
      ...(own?.abandoned && { abandoned: true }),
      ...(own?.again && { again: true }),
      ...(own?.notes && { notes: own.notes }),
      ...(own?.namelessFile && { namelessFile: own.namelessFile }),
      tests: [...samples.map(test => ({ ...test, sample: true })), ...(own?.tests ?? []).map(test => ({ ...test, sample: false }))],
    };
    if (problem.source) problem.notes = (await this.findQuestion(problem, questionsIn).catch(() => this.problems.get(id)))?.notes;
    if (!wanted()) return undefined;
    paths.forEach((path, i) => ([downloaded, own][i] ? this.written.set(path, texts[i]!) : this.written.delete(path)));
    return this.keep(problem);
  }

  /** Files at this path get opened, run, submitted and removed, so it must not lead out of the folder. */
  private sourceIn({ source }: Own) {
    return typeof source === 'string' && this.relative(join(this.root, source)) !== undefined ? source : undefined;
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
    const questions = names.map(async (name): Promise<Question[]> => {
      const path = join(folder, name);
      try {
        const text = await readText(path);
        return text === undefined ? [] : [{ path, ...parseQuestion(text) }];
      } catch (error) {
        return [{ path, error }];
      }
    });
    return (await Promise.all(questions)).flat();
  }

  /** The file of a question. The address in it counts, so it may have any name. Fails if the file can't be read. */
  async findQuestion(problem: Problem, questionsIn = (folder: string) => this.questionsIn(folder)): Promise<Question | undefined> {
    if (!problem.source) return undefined;
    const all = await questionsIn(dirname(this.sourcePath(problem)!));
    const names = this.questionNames(problem);
    const named = ({ path }: Question) => names.includes(basename(path));
    // Copies that a sync service leaves behind have longer names.
    const own = all.filter(({ ref }) => ref?.contestId === problem.contestId && ref.index === problem.index).sort((a, b) => a.path.length - b.path.length);
    const found = own.find(named) ?? own[0] ?? all.find(question => !question.ref && named(question));
    if (found?.error) throw found.error;
    return found;
  }

  /** What the file of a question is called, and what if that name is taken. */
  private questionNames(problem: Problem) {
    const title = questionName(this.names().question, problem);
    return [`${title}${QUESTION}`, `${title} (${problem.id})${QUESTION}`];
  }

  /** Where the question goes, unless a file of that name is there already. */
  private async newQuestionPath(problem: Problem) {
    const folder = dirname(this.sourcePath(problem)!);
    const [path, other] = this.questionNames(problem).map(name => join(folder, name));
    const { ref } = parseQuestion((await readText(path)) ?? problemUrl(problem));
    return ref && problemId(ref) === problem.id ? path : other;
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
    // `C`, `C-big-xor`, `2301C`, `2301-C` and `big-xor` all fit, and so does `C/main`.
    const calls = stem(path).toLowerCase().split('/').slice(-2).reverse();
    const words = calls.map(call => call.split(/[^a-z0-9]+/));
    return (
      fits(ref => words.some(all => all.some((word, i) => [word, word + all[i + 1]].includes(problemId(ref).toLowerCase())))) ??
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
    const text = `${contestUrl(problem.contestId)}\n`;
    await create(path, text).catch(async error => {
      if (error.code !== 'EEXIST') throw error;
      if ((await read(path))?.trim() === '') await replaceFile(path, text);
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
    // A checkout in Git changes many files at once. Reading them once will do.
    if (this.refreshing.has(folder)) return Promise.resolve(false);
    this.refreshing.add(folder);
    let changed = false;
    const inside = this.folderOf(join(folder, 'any'));
    return this.inTurn(async () => {
      this.refreshing.delete(folder);
      const questions = await this.questionsIn(folder);
      for (const problem of this.all()) {
        // What is about to be written is newer than what the file says.
        if (!problem.source || this.noting.has(problem.id) || problem.source.split('/').slice(0, -1).join('/') !== inside) continue;
        const notes = (await this.findQuestion(problem, async () => questions).catch(() => problem))?.notes;
        if (notes === problem.notes || this.noting.has(problem.id)) continue;
        problem.notes = notes;
        changed = true;
      }
    }).then(() => changed);
  }

  /** Makes sure that the question is beside the solution. If it is, its notes count, and not those in memory. */
  async ensureQuestion(problem: Problem): Promise<void> {
    if (!problem.source || this.noting.has(problem.id)) return;
    // One that can't be read now is not missing.
    const found = await this.findQuestion(problem).catch(() => null);
    if (found === null) return;
    if (found) problem.notes = found.notes;
    if (!found?.address || this.isUnnamed(found, problem)) await this.saveNotes(problem);
    else await this.saveText(problem, await this.statement(problem.id));
  }

  /**
   * Puts the text of a question into its file, if the user wants that. One that is there only changes if this is a `newer`
   * one. The notes are read right before, and stay as they are. `file` is for a question without a solution.
   */
  async saveText(problem: Problem, html: string | undefined, newer = false, file?: string): Promise<void> {
    const question = html && this.names().withText ? describe(problem, html) : undefined;
    if (!question || (file && this.relative(file) === undefined)) return;
    await this.inTurn(async () => {
      const old = file ? { path: file, ...parseQuestion((await readText(file)) ?? '') } : await this.findQuestion(problem);
      if (old?.address && (newer || isWithoutText(old))) await this.writeQuestion(old.path, questionText(old, old.address, old.notes, question));
    });
  }

  private async writeQuestion(path: string, text: string) {
    if (text !== (await readText(path))?.replaceAll('\r\n', '\n')) await replaceQuestion(path, text);
  }

  /** The file was made before the name of the problem was known. */
  private isUnnamed({ path }: Question, problem: Problem) {
    return basename(path) === problem.namelessFile && problem.name !== problem.id;
  }

  /** Writes the question and the notes below it. `base` is what the notes were made from. */
  async saveNotes(problem: Problem, text = problem.notes ?? '', base?: string): Promise<void> {
    if (!problem.source) return;
    problem.notes = tidy(text);
    const turn = Symbol();
    this.noting.set(problem.id, turn);
    try {
      await this.inTurn(async () => {
        const old = await this.findQuestion(problem);
        if (old) problem.notes = tidy(withChanges(problem.notes ?? '', base, old.notes));
        const isNew = !old || this.isUnnamed(old, problem);
        const path = isNew ? await this.newQuestionPath(problem) : old.path;
        if (isNew) problem.namelessFile = problem.name === problem.id ? basename(path) : undefined;
        const html = this.names().withText ? await this.statement(problem.id) : undefined;
        await this.writeQuestion(path, questionText(old, old?.address ?? problemUrl(problem), problem.notes, html ? describe(problem, html) : undefined));
        if (old && path !== old.path) await rm(old.path, { force: true });
      });
    } finally {
      if (this.noting.get(problem.id) === turn) this.noting.delete(problem.id);
    }
  }

  async save(problem: Problem) {
    this.touch(problem.id);
    const kept = this.keep(problem);
    const path = this.path('tests', problem);
    // Both files in one turn, so whoever waits for it finds all of the change.
    return this.inTurn(async () => {
      await this.bringIn(kept, path);
      const { source, openedAt, abandoned, again, notes, namelessFile, tests, ...facts } = kept;
      const samples = tests.filter(test => test.sample).map(unmarked);
      const own: Own = { name: kept.name, source, openedAt, abandoned, again, notes: source ? undefined : notes, namelessFile, tests: tests.filter(test => !test.sample).map(unmarked) };
      const downloaded: Downloaded = { ...facts, samples };
      await this.write(this.path('cache', kept), json(downloaded));
      if (source || openedAt || own.notes || own.tests.length) await this.write(path, json(own));
      else if (this.written.delete(path)) await rm(path, { force: true });
    });
  }

  /** Takes over what another window, Git or a sync service has changed in the user's tests since they were last read. */
  private async bringIn(problem: Problem, path: string) {
    const text = await readText(path);
    const old = this.written.get(path);
    if (text === old) return;
    this.written.delete(path);
    if (!text?.trim()) return;
    const theirs = parseWith<Own>('tests', text);
    // Whatever is wrong with it, only the user has what is in there.
    if (!theirs) return putAside(path);
    this.written.set(path, text);
    const before = parseWith<Own>('tests', old);
    if (problem.source === before?.source) problem.source = this.sourceIn(theirs);
    if (problem.namelessFile === before?.namelessFile) problem.namelessFile = theirs.namelessFile;
    if (problem.abandoned === before?.abandoned) problem.abandoned = theirs.abandoned;
    if (problem.again === before?.again) problem.again = theirs.again;
    problem.openedAt = Math.max(problem.openedAt ?? 0, theirs.openedAt ?? 0) || undefined;

    const known = new Map(before?.tests.map(test => [test.id, print(test)]));
    const content = (test?: Omit<TestCase, 'sample'>) => test && JSON.stringify([test.input, test.expected]);
    const isUnchanged = (test: TestCase) => print(unmarked(test)) === known.get(test.id);
    const left = new Set(theirs.tests.map(({ id }) => id));
    const tests = problem.tests.filter(test => test.sample || left.has(test.id) || !isUnchanged(test));
    for (const test of theirs.tests) {
      if (print(test) === known.get(test.id)) continue;
      const ours = tests.find(({ id }) => id === test.id);
      const old = before?.tests.find(({ id }) => id === test.id);
      if (!ours) tests.push({ ...test, sample: false });
      else if (ours.sample || isUnchanged(ours)) {
        delete ours.name;
        Object.assign(ours, test, { sample: false });
      }
      // Changed in both places, so there are two tests now.
      else if (![content(ours), content(old)].includes(content(test)) && content(ours) !== content(old)) tests.push({ ...test, id: newTestId(), sample: false });
      else {
        // One has a new name and the other new text. Of two new names, the one given here stays.
        if (content(ours) === content(old)) Object.assign(ours, { input: test.input, expected: test.expected });
        if (ours.name === old?.name && ours.name !== test.name) ours.name = test.name;
      }
    }
    problem.tests = tests;

    // Moved there and not here.
    const both = (list: { id: string }[]) => list.map(({ id }) => id).filter(id => left.has(id) && known.has(id));
    const order = both(before?.tests ?? []).join();
    if (both(theirs.tests).join() === order || both(tests.filter(test => !test.sample)).join() !== order) return;
    const place = new Map(theirs.tests.map(({ id }, i) => [id, i]));
    const placeOf = (test: TestCase) => (test.sample ? -1 : (place.get(test.id) ?? Infinity));
    problem.tests = [...tests].sort((a, b) => (placeOf(a) === placeOf(b) ? 0 : placeOf(a) - placeOf(b)));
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

  /** Resolves when everything so far is written. */
  idle(): Promise<void> {
    return this.writing;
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
    const pictures = this.picturesOf(problem);
    await Promise.all([...files, pictures].map(file => rm(file, { recursive: true, force: true })));
    // Only goes if it is empty now.
    for (const folder of new Set([...files, pictures].map(dirname))) await rmdir(folder).catch(() => {});
  }

  async statement(id: string): Promise<string | undefined> {
    const problem = this.problems.get(id);
    return problem && read(this.path('cache', problem, 'html'));
  }

  /** Has the pictures of all statements and nothing else. */
  get pictures() {
    return join(this.folder, 'cache', 'pictures');
  }

  private picturesOf({ contestId, index }: ProblemRef) {
    return join(this.pictures, String(contestId), index);
  }

  /** The files of the pictures in a statement, by their address on the web. */
  findPictures(problem: ProblemRef, html: string): Promise<Map<string, string>> {
    return findPictures(this.picturesOf(problem), html);
  }

  /** Saves the pictures of a statement that are not here yet. Never fails: those that are missing stay on the web. */
  savePictures(id: string): Promise<void> {
    const saving = this.picturing.get(id) ?? this.savePicturesNow(id).catch(() => {}).finally(() => this.picturing.delete(id));
    this.picturing.set(id, saving);
    return saving;
  }

  private async savePicturesNow(id: string) {
    const problem = this.problems.get(id);
    const html = problem && (await this.statement(id));
    if (!html) return;
    for await (const { name, content } of loadPictures(html, await this.findPictures(problem, html))) {
      await this.inTurn(async () => {
        // It may be gone by now, or in another folder.
        if (this.problems.has(id)) await replaceFile(join(this.picturesOf(problem), name), content);
      });
    }
  }

  /** Takes over a problem from another store, statement and all. */
  async adopt(problem: Problem, from: Store): Promise<Problem> {
    const statement = await from.statement(problem.id);
    const own = this.keep(structuredClone(problem));
    await this.save(own);
    if (statement) await this.saveStatement(own, statement);
    await cp(from.picturesOf(problem), this.picturesOf(own), { recursive: true }).catch(() => {});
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
      name: imported.name.replace(/^([A-Z]\d{0,2}|\d{1,2})\.\s+/, '') || known?.name || id,
      contestName: imported.contestName ?? known?.contestName,
      timeLimitMs: imported.timeLimitMs ?? known?.timeLimitMs,
      memoryLimitMb: imported.memoryLimitMb ?? known?.memoryLimitMb,
      interactive: imported.interactive ?? known?.interactive,
      editorial: imported.editorial ?? known?.editorial,
      tests: [...samples, ...(known?.tests.filter(test => !test.sample) ?? [])],
    });
    // It may be here because someone deleted the files.
    this.written.delete(this.path('cache', problem));
    await this.save(problem);
    if (imported.statement) await this.saveStatement(problem, imported.statement);
    // The statement is here, whatever becomes of the file.
    if (problem.source) await this.saveText(problem, imported.statement, true).catch(() => {});
    return problem;
  }
}

/** Fills in the file pattern. The result always stays inside the solutions folder. */
export function sourceFor(pattern: string, problem: Problem, extension: string): string {
  const parts = fill(pattern, problem).split(/[\\/]+/).map(part => usable(cut(part))).filter(part => part && part !== '.' && part !== '..');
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
