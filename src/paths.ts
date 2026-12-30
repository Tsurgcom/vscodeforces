import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FOLDER } from './store';

export type FolderKind = 'missing' | 'empty' | 'codeforces' | 'other';

/** Tells a folder for solutions from one that is used for something else. */
export async function inspectFolder(path: string): Promise<FolderKind> {
  const names = await readdir(path).catch(() => undefined);
  if (!names) return 'missing';
  if (!names.length) return 'empty';
  return names.includes(FOLDER) ? 'codeforces' : 'other';
}

/** Full paths stay. `~/x` and plain `x` are both in the home folder, never wherever VS Code was started. */
export const expandHome = (path: string) => (/^~(?=$|[\\/])/.test(path) ? join(homedir(), path.slice(1)) : resolve(homedir(), path));

export function shorten(path: string): string {
  const inside = relative(homedir(), path);
  if (!inside) return '~';
  return isAbsolute(inside) || /^\.\.([\\/]|$)/.test(inside) ? path : `~${sep}${inside}`;
}
