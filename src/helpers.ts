import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Language } from './languages';

/**
 * Programs that help to test a solution. They stand beside it, named after it:
 * `2301/C.gen.py` makes tests for `2301/C.cpp`.
 */
export const ROLES = ['gen', 'brute', 'checker', 'judge'] as const;
export type Role = (typeof ROLES)[number];
export type Helpers = Partial<Record<Role, string>>;

const HELPER = new RegExp(`^(.+)\\.(${ROLES.join('|')})\\.[^/\\\\]+$`);

/** Reads `2301/C.gen.py` as the generator of `2301/C`. */
export function parseHelper(path: string): { stem: string; role: Role } | undefined {
  const match = HELPER.exec(path);
  return match ? { stem: match[1], role: match[2] as Role } : undefined;
}

/** `2301/C.cpp`, `2301/C.md` and `2301/C.gen.py` are all named after `2301/C`. */
export const stem = (path: string) => path.replace(/\.[^./\\]*$/, '');

export const helperPath = (source: string, role: Role, extension: string) => `${stem(source)}.${role}${extension}`;

/** The helpers of a solution. Of two in the same role, the one edited last is meant. */
export async function findHelpers(source: string, languages: Language[]): Promise<Helpers> {
  const folder = dirname(source);
  const own = stem(basename(source));
  const found: Helpers = {};
  const edited: Partial<Record<Role, number>> = {};
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    const helper = parseHelper(name);
    if (helper?.stem !== own || !languages.some(({ extension }) => name === helperPath(own, helper.role, extension))) continue;
    const file = join(folder, name);
    const time = (await stat(file).catch(() => undefined))?.mtimeMs ?? 0;
    if (time < (edited[helper.role] ?? 0)) continue;
    edited[helper.role] = time;
    found[helper.role] = file;
  }
  return found;
}

/** A helper that can't do its job. That says nothing about the solution. */
export class HelperError extends Error {
  constructor(
    message: string,
    readonly output: string,
    readonly input?: string,
    /** The file to look at. */
    readonly file?: string,
    /** What is wrong with it, as far as we can tell. */
    readonly advice?: string,
    /** The reason may be that there is no checker. */
    readonly wantsChecker = false,
  ) {
    super(message);
  }
}
