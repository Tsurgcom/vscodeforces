import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, resolve } from 'node:path';

/*
 * Codeforces takes one file. This puts the user's own headers into it, the way the
 * preprocessor would, and leaves everything else exactly as it was written.
 */

/** Something about the code to submit that the user has to put right. */
export class MergeError extends Error {}

export interface Merged {
  /** The file as it is on disk. */
  source: string;
  /** What to send. The same as `source` if there was nothing to merge. */
  code: string;
}

/** The text of all pieces together is the source again. */
type Piece =
  | { kind: 'text'; text: string }
  | { kind: 'include'; text: string; name: string; angled: boolean }
  | { kind: 'directive'; text: string; name: string; rest: string };

/** Comments, raw strings, strings, characters, words, numbers such as 1'000, continued lines, and the rest one by one. */
const TOKEN =
  /(\/\/(?:\\\r?\n|[^\n])*|\/\*[^]*?(?:\*\/|$))|(?:u8|[uUL])?R"([^()\\\s]{0,16})\([^]*?\)\2"|"(?:\\(?:\r\n|[^])|[^"\\\n])*"?|'(?:\\(?:\r\n|[^])|[^'\\\n])*'?|[A-Za-z_$][\w$]*|\.?\d(?:'\w|[eEpP][+-]|[\w.])*|(\\\r?\n)|[^]/y;
const INCLUDE = /#[ \t]*include[ \t]*(?:"([^"\n]+)"|<([^>\n]+)>)/y;

/** Finds the directives. A `#` in a string or a comment is not one. */
export function scan(source: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  let textFrom = 0;
  let lineStart = true;
  const next = () => {
    TOKEN.lastIndex = at;
    const match = TOKEN.exec(source)!;
    at += match[0].length;
    return match;
  };
  const add = (from: number, piece: Piece) => {
    if (from > textFrom) pieces.push({ kind: 'text', text: source.slice(textFrom, from) });
    pieces.push(piece);
    textFrom = at;
  };
  while (at < source.length) {
    const from = at;
    if (lineStart && source[at] === '#') {
      lineStart = false;
      INCLUDE.lastIndex = at;
      const include = INCLUDE.exec(source);
      if (include) {
        at += include[0].length;
        add(from, { kind: 'include', text: include[0], name: include[1] ?? include[2], angled: include[2] !== undefined });
        continue;
      }
      let line = '';
      while (at < source.length && source[at] !== '\n') {
        const [token, comment, continued] = next();
        line += comment ? ' ' : continued ? '' : token;
      }
      const [, name, rest] = /^#\s*(\w*)([^]*)/.exec(line)!;
      add(from, { kind: 'directive', text: source.slice(from, at), name, rest: rest.trim() });
      continue;
    }
    const [token, comment, continued] = next();
    if (token === '\n') lineStart = true;
    else if (!comment && !continued && !/\s/.test(token)) lineStart = false;
  }
  if (textFrom < source.length) pieces.push({ kind: 'text', text: source.slice(textFrom) });
  return pieces;
}

/** Undefined means that only the compiler can tell. */
type Truth = boolean | undefined;

const not = (a: Truth): Truth => (a === undefined ? undefined : !a);
const and = (a: Truth, b: Truth): Truth => (a === false || b === false ? false : a && b);
const or = (a: Truth, b: Truth): Truth => not(and(not(a), not(b)));

/** Works out simple conditions: `0`, `defined(X)`, names, and these joined with `!`, `&&` and `||`. */
export function evaluate(condition: string, defined: (name: string) => Truth, value: (name: string) => Truth): Truth {
  const tokens = condition.match(/\w+|&&|\|\||!=|\S/g) ?? [];
  let at = 0;
  let clear = true;
  const unary = (): Truth => {
    const token = tokens[at++] ?? '';
    if (token === '!') return not(unary());
    if (token === '(') {
      const inner = either();
      if (tokens[at++] !== ')') clear = false;
      return inner;
    }
    if (token === 'defined') {
      const bracket = tokens[at] === '(';
      if (bracket) at++;
      const name = tokens[at++] ?? '';
      if (bracket && tokens[at++] !== ')') clear = false;
      return defined(name);
    }
    if (/^\d+$/.test(token)) return Number(token) !== 0;
    if (/^[A-Za-z_]/.test(token)) return value(token);
    clear = false;
    return undefined;
  };
  const both = (): Truth => {
    let result = unary();
    while (tokens[at] === '&&') {
      at++;
      result = and(result, unary());
    }
    return result;
  };
  const either = (): Truth => {
    let result = both();
    while (tokens[at] === '||') {
      at++;
      result = or(result, both());
    }
    return result;
  };
  const result = either();
  return clear && at === tokens.length ? result : undefined;
}

/** Headers that every judge has. They stay as they are even if a copy is in one of the user's folders. */
const STANDARD = new Set(
  `algorithm any array atomic barrier bit bitset charconv chrono codecvt compare complex concepts condition_variable coroutine deque
  exception execution expected filesystem flat_map flat_set format forward_list fstream functional future generator initializer_list
  iomanip ios iosfwd iostream istream iterator latch limits list locale map mdspan memory memory_resource mutex new numbers numeric
  optional ostream print queue random ranges ratio regex scoped_allocator semaphore set shared_mutex source_location span spanstream
  sstream stack stacktrace stdexcept stdfloat stop_token streambuf string string_view strstream syncstream system_error thread tuple
  type_traits typeindex typeinfo unordered_map unordered_set utility valarray variant vector version
  cassert ccomplex cctype cerrno cfenv cfloat cinttypes ciso646 climits clocale cmath csetjmp csignal cstdalign cstdarg cstdbool
  cstddef cstdint cstdio cstdlib cstring ctgmath ctime cuchar cwchar cwctype
  assert.h complex.h ctype.h errno.h fenv.h float.h inttypes.h iso646.h limits.h locale.h malloc.h math.h memory.h setjmp.h signal.h
  stdalign.h stdarg.h stdatomic.h stdbit.h stdbool.h stdckdint.h stddef.h stdint.h stdio.h stdlib.h stdnoreturn.h string.h strings.h
  tgmath.h threads.h time.h uchar.h unistd.h wchar.h wctype.h windows.h conio.h
  immintrin.h x86intrin.h emmintrin.h xmmintrin.h nmmintrin.h pmmintrin.h smmintrin.h tmmintrin.h`.split(/\s+/),
);
const isStandard = (name: string) => STANDARD.has(name) || /^(bits|ext|tr1|tr2|sys|experimental)\//.test(name);

interface Folders {
  /** Searched for `"names"` only. */
  quoted: string[];
  all: string[];
}

/** Where the compiler looks for headers besides the folder of the file: `-I` and its relatives, and the environment. */
export function includeFolders(compile: string[] = [], cwd: string, env: NodeJS.ProcessEnv = process.env): Folders {
  const found: Record<string, string[]> = { I: [], iquote: [], isystem: [], idirafter: [] };
  for (let i = 0; i < compile.length; i++) {
    const [, option, joined] = /^-(I|iquote|isystem|idirafter)(.*)$/.exec(compile[i]) ?? [];
    const folder = option && (joined || compile[++i]);
    if (folder) found[option].push(resolve(cwd, folder));
  }
  const fromEnvironment = [env.CPATH, env.CPLUS_INCLUDE_PATH, env.C_INCLUDE_PATH].flatMap(list => list?.split(delimiter) ?? []);
  return {
    quoted: found.iquote,
    all: [...found.I, ...found.isystem, ...fromEnvironment.filter(Boolean).map(path => resolve(cwd, path)), ...found.idirafter],
  };
}

const isFile = (path: string) => stat(path).then(info => info.isFile(), () => false);

async function findInclude(name: string, angled: boolean, from: string, folders: Folders): Promise<string | undefined> {
  if (isAbsolute(name)) return (await isFile(name)) ? name : undefined;
  for (const folder of angled ? folders.all : [dirname(from), ...folders.quoted, ...folders.all]) {
    const path = resolve(folder, name);
    if (await isFile(path)) return path;
  }
  return undefined;
}

/** The source and every file of the user's that it may include, by path. */
export async function includedBy(file: string, compile?: string[]): Promise<Map<string, string>> {
  const folders = includeFolders(compile, dirname(file));
  const found = new Map<string, string>();
  const visit = async (path: string) => {
    if (found.has(path)) return;
    const source = await readFile(path, 'utf8');
    found.set(path, source);
    for (const [, quoted, angled] of source.matchAll(/^[ \t]*#[ \t]*include[ \t]*(?:"([^"\n]+)"|<([^>\n]+)>)/gm)) {
      const next = await findInclude(quoted ?? angled, !quoted, path, folders);
      if (next) await visit(next).catch(() => {});
    }
  };
  await visit(file);
  return found;
}

/** The texts of all these files, to notice a change in any of them. */
export const sourcesOf = async (file: string, compile?: string[]) => [...(await includedBy(file, compile)).values()];

/** The macros a compile command sets with `-D`. The judge does not have them. */
function localMacros(compile: string[] = []): string[] {
  return compile.flatMap((arg, i) => {
    const macro = arg === '-D' ? compile[i + 1] : arg.startsWith('-D') ? arg.slice(2) : undefined;
    return macro ? [macro.replace(/[=(].*/, '')] : [];
  });
}

/** The compile command as the judge would have it: without your own macros, and from any folder. It only has to compile, not be fast. */
export function judgeCommand(compile: string[], cwd: string): string[] {
  const result: string[] = [];
  for (let i = 0; i < compile.length; i++) {
    const arg = compile[i];
    const folder = /^-(I|iquote|isystem|idirafter)(.*)$/.exec(arg);
    if (arg === '-D') i++;
    else if (folder) result.push(`-${folder[1]}`, resolve(cwd, folder[2] || compile[++i] || '.'));
    else if (!/^-(D|O|Werror)/.test(arg)) result.push(arg);
  }
  return [...result, '-DONLINE_JUDGE'];
}

/** The macro of an include guard around the whole file. */
function guardOf(pieces: Piece[]): string | undefined {
  const blank = (piece: Piece) => piece.kind === 'text' && !piece.text.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, '').trim();
  const code = pieces.filter(piece => !blank(piece) && !(piece.kind === 'directive' && piece.name === 'pragma'));
  const [first, second] = code;
  if (first?.kind !== 'directive' || second?.kind !== 'directive' || second.name !== 'define') return undefined;
  const macro =
    first.name === 'ifndef' ? /^\w+$/.exec(first.rest)?.[0] : first.name === 'if' ? /^!\s*defined\s*\(?\s*(\w+)\s*\)?$/.exec(first.rest)?.[1] : undefined;
  if (!macro || /^\w+/.exec(second.rest)?.[0] !== macro) return undefined;
  let depth = 0;
  for (const [i, piece] of code.entries()) {
    if (piece.kind !== 'directive') continue;
    if (/^if/.test(piece.name)) depth++;
    else if (/^el/.test(piece.name) && depth === 1) return undefined;
    else if (piece.name === 'endif' && --depth === 0) return i === code.length - 1 ? macro : undefined;
  }
  return undefined;
}

/** A branch of the source that only the compiler can decide on. */
type Context = number[];

const DEPTH = 200;

class Merger {
  private readonly folders: Folders;
  /** What is known of each macro: how it started, and in which contexts it was defined since. */
  private readonly macros = new Map<string, { start: Truth; value?: Truth; contexts: Context[] }>();
  /** Files with `#pragma once`, by the contexts they are in already. */
  private readonly once = new Map<string, { macro: string; contexts: Context[] }>();
  private branches = 0;
  private newline = '\n';

  constructor(file: string, compile?: string[]) {
    this.folders = includeFolders(compile, dirname(file));
    for (const macro of localMacros(compile)) this.macros.set(macro, { start: false, contexts: [] });
    this.macros.set('ONLINE_JUDGE', { start: true, value: true, contexts: [] });
  }

  async merge(file: string): Promise<Merged> {
    const source = await readFile(file, 'utf8');
    if (source.includes('\r\n')) this.newline = '\r\n';
    return { source, code: await this.expand(file, source, [], 0) };
  }

  /** Whether something that happened in some contexts has surely happened in this one. */
  private reached(contexts: Context[], here: Context): Truth {
    if (contexts.some(context => context.every((branch, i) => here[i] === branch))) return true;
    return contexts.length ? undefined : false;
  }

  private defined(name: string, here: Context): Truth {
    const macro = this.macros.get(name);
    return macro && or(macro.start, this.reached(macro.contexts, here));
  }

  private value(name: string, here: Context): Truth {
    if (this.defined(name, here) === false) return false;
    const macro = this.macros.get(name);
    return macro?.contexts.length ? undefined : macro?.value;
  }

  private async expand(file: string, source: string, outer: Context, depth: number): Promise<string> {
    if (depth > DEPTH) throw new MergeError(`${basename(file)} keeps including itself.`);
    const pieces = scan(source);
    const guard = guardOf(pieces);
    // Nobody has defined it before, so the first time around the guard lets the file through.
    if (depth > 0 && guard && !this.macros.has(guard)) this.macros.set(guard, { start: false, contexts: [] });

    const levels: { id: number; truth: Truth; earlier: Truth }[] = [];
    const here = () => [...outer, ...levels.filter(level => level.truth === undefined).map(level => level.id)];
    const live = () => levels.every(level => level.truth !== false);
    const test = ({ name, rest }: { name: string; rest: string }): Truth => {
      const macro = /^\w*/.exec(rest)![0];
      if (/^(el)?ifdef$/.test(name)) return this.defined(macro, here());
      if (/^(el)?ifndef$/.test(name)) return not(this.defined(macro, here()));
      return evaluate(rest, other => this.defined(other, here()), other => this.value(other, here()));
    };

    let result = '';
    for (const [i, piece] of pieces.entries()) {
      if (piece.kind === 'text') {
        result += piece.text;
      } else if (piece.kind === 'include') {
        const body = live() ? await this.include(piece.name, piece.angled, file, here(), depth) : undefined;
        if (body === undefined) {
          result += piece.text;
          continue;
        }
        const next = pieces[i + 1];
        const ends = !next || /^[ \t]*(\r?\n|$)/.test(next.text);
        result += body.replace(/\r?\n$/, '') + (ends || !body ? '' : this.newline);
      } else {
        const { name, rest } = piece;
        if (/^if(n?def)?$/.test(name)) {
          const truth = live() && test(piece);
          levels.push({ id: ++this.branches, truth, earlier: truth });
        } else if (/^el(se|if(n?def)?)$/.test(name) && levels.length) {
          const { earlier } = levels.pop()!;
          const truth = name === 'else' ? true : live() && test(piece);
          levels.push({ id: ++this.branches, truth: and(not(earlier), truth), earlier: or(earlier, truth) });
        } else if (name === 'endif') {
          levels.pop();
        } else if ((name === 'define' || name === 'undef') && live()) {
          const macro = /^\w*/.exec(rest)![0];
          const known = this.macros.get(macro);
          const context = here();
          if (name === 'define') this.macros.set(macro, { start: known?.start, contexts: [...(known?.contexts ?? []), context] });
          else this.macros.set(macro, { start: context.length ? undefined : false, contexts: [] });
        } else if (depth > 0 && name === 'pragma' && /^once\b/.test(rest)) {
          continue;
        }
        result += piece.text;
      }
    }
    return result;
  }

  /** What to put in place of an include, or nothing to leave it alone. */
  private async include(name: string, angled: boolean, from: string, here: Context, depth: number): Promise<string | undefined> {
    const path = await findInclude(name, angled, from, this.folders);
    if (isStandard(name) && (angled || path !== resolve(dirname(from), name))) return undefined;
    if (!path) {
      // The compiler knows where its own headers are, and whether this one is needed at all.
      if (angled || here.length) return undefined;
      throw new MergeError(`${basename(from)} includes "${name}", but that file was not found.`);
    }
    const file = await realpath(path);
    const source = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '').replace(/\r?\n/g, this.newline);
    if (!scan(source).some(piece => piece.kind === 'directive' && piece.name === 'pragma' && /^once\b/.test(piece.rest))) {
      const guard = guardOf(scan(source));
      if (guard && this.defined(guard, here)) return '';
      return this.expand(file, source, here, depth + 1);
    }

    const seen = this.once.get(file) ?? { macro: `INCLUDED_${this.once.size + 1}`, contexts: [] };
    this.once.set(file, seen);
    const before = this.reached(seen.contexts, here);
    if (before) return '';
    seen.contexts.push(here);
    const body = await this.expand(file, source, here, depth + 1);
    if (before === false && !here.length) return body;
    // It may be there already or it may not, depending on the branch. The compiler has to sort that out.
    const { macro } = seen;
    return [`#ifndef ${macro}`, `#define ${macro}`, body.replace(/\r?\n$/, ''), '#endif', ''].join(this.newline);
  }
}

export const mergeIncludes = (file: string, compile?: string[]): Promise<Merged> => new Merger(file, compile).merge(file);
