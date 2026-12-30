import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { MergeError, type Merged, judgeCommand, mergeIncludes } from './includes';
import type { Language } from './languages';
import { SYNTAX_CHECK, isPython, mergeModules } from './modules';
import { CompileError, build, exec } from './runner';

/** Codeforces takes no more than 64 KB. */
const SIZE_LIMIT = 64 * 1024;

export const isC = (file: string) => /\.(c|cc|cpp|cxx|c\+\+)$/i.test(file);

/** Your solution with your own files in it, for languages where that can be done. */
export async function merge(file: string, language: Language): Promise<Merged> {
  if (isC(file)) return mergeIncludes(file, language.compile);
  if (isPython(file)) return mergeModules(file);
  const source = await readFile(file, 'utf8');
  return { source, code: source };
}

export function checkSize(code: string) {
  const size = Buffer.byteLength(code);
  if (size > SIZE_LIMIT) throw new MergeError(`The code to submit is ${Math.ceil(size / 1024)} KB. Codeforces takes at most 64 KB.`);
}

const withoutComments = (source: string) =>
  source.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[^]|[^`\\])*`)|\/\*[^]*?\*\/|\/\/[^\n]*/g, (_, text) => text ?? ' ');

/** A file of the user's that a script loads while it runs, which nothing but running it would tell. */
export function loadedFile(file: string, source: string): string | undefined {
  if (!/\.([cm]?[jt]s)$/i.test(file)) return undefined;
  const code = withoutComments(source);
  return /(?:\b(?:require|import)\s*\(\s*|\b(?:from|import)\s*)(["'`])(\.{1,2}\/[^"'`]*)\1/.exec(code)?.[2];
}

/** Whether a solution may need other files of the user's. Compiling it on its own then tells for sure. */
export async function mayNeedOthers(file: string, source: string): Promise<boolean> {
  const code = withoutComments(source);
  switch (extname(file).toLowerCase()) {
    case '.rs':
      return /\bmod\s+\w+\s*;|\binclude(_str|_bytes)?!/.test(code);
    case '.go':
      for (let folder = dirname(file); ; folder = dirname(folder)) {
        for (const name of ['go.mod', 'go.work']) if (await stat(join(folder, name)).catch(() => undefined)) return true;
        if (folder === dirname(folder)) return false;
      }
    case '.java': {
      if (/^\s*import\s+(?:static\s+)?(?!javax?\.)\w/m.test(code)) return true;
      const others = (await readdir(dirname(file))).filter(name => name.endsWith('.java') && name !== basename(file));
      return others.some(name => new RegExp(`\\b${basename(name, '.java').replace(/\W/g, '\\$&')}\\b`).test(code));
    }
    default:
      return false;
  }
}

/** Compiles code the way the judge would, away from the user's other files. Returns what is wrong with it, if anything. */
export async function compileAlone(file: string, language: Language, code: string): Promise<string | undefined> {
  const folder = await mkdtemp(join(tmpdir(), 'codeforces-studio-'));
  try {
    const source = join(folder, 'source');
    await mkdir(source);
    const copy = join(source, basename(file));
    await writeFile(copy, code);
    if (isPython(file)) {
      const check = join(folder, 'check.py');
      await writeFile(check, SYNTAX_CHECK);
      const command = language.run.slice(0, language.run.indexOf('${file}'));
      const result = await exec([...command, check, copy], { cwd: folder, timeoutMs: 10_000 });
      return result.ended === 'exit' && result.code === 1 ? result.stderr.trim() : undefined;
    }
    const compile = language.compile && isC(file) ? judgeCommand(language.compile, dirname(file)) : language.compile;
    await build({ ...language, compile }, copy, join(folder, 'build'));
    return undefined;
  } catch (error) {
    if (error instanceof CompileError) return error.message;
    // Without a compiler there is nothing to check with. That must not keep anyone from submitting.
    return undefined;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
