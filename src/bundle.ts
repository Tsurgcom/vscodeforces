import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { discard } from './files';
import { MergeError, type Merged, includedBy, judgeCommand, mergeIncludes } from './includes';
import type { Language } from './languages';
import { SYNTAX_CHECK, isPython, mergeModules, modulesOf } from './modules';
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

/** The solution and the user's own files that go into it. */
export async function filesOf(file: string, language: Language): Promise<string[]> {
  if (isC(file)) return [...(await includedBy(file, language.compile)).keys()];
  return isPython(file) ? [file, ...(await modulesOf(file))] : [file];
}

export function checkSize(code: string) {
  const size = Buffer.byteLength(code);
  if (size > SIZE_LIMIT) throw new MergeError(`The code to submit is ${Math.ceil(size / 1024)} KB. Codeforces takes at most 64 KB.`);
}

/** Compiles code the way the judge would, away from the user's other files. Returns what is wrong with it, if anything. */
export async function compileAlone(file: string, language: Language, code: string): Promise<string | undefined> {
  const folder = await mkdtemp(join(tmpdir(), 'vscodeforces-'));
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
    await discard(folder);
  }
}
