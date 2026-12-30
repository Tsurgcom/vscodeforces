import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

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
