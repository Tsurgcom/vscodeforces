import { open, readFile, rename, rm, stat } from 'node:fs/promises';

/**
 * Moves a file or folder into place. Windows refuses while a virus scanner, a watcher or a program that
 * has only just ended holds it, which passes. `isDone` tells that someone else has done the same meanwhile.
 */
export async function move(from: string, to: string, isDone: () => Promise<boolean> = async () => false): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (await isDone()) return;
      const passing = process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '');
      if (!passing || attempt === 7) throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * 2 ** attempt));
    }
  }
}

/** Removes a folder of ours. One that is still in use is not worth failing for. */
export const discard = (folder: string): Promise<void> =>
  rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }).catch(() => {});

/**
 * Files are read in this many rows. Windows lets a program have some thousand files open at a time,
 * and a folder may hold more questions than that.
 */
const rows = Array.from({ length: 100 }, () => Promise.resolve<unknown>(undefined));
let turn = 0;

/** What is in a file, or nothing if there is none. Fails if it is there but can't be read. */
export async function readIfThere(path: string): Promise<Buffer | undefined> {
  const row = turn++ % rows.length;
  const reading = rows[row].then(() => readFile(path));
  rows[row] = reading.catch(() => {});
  try {
    return await reading;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw error;
  }
}

/** Makes a file, but never in place of another one. A full disk does not leave half of it. */
export async function create(path: string, text: string) {
  const file = await open(path, 'wx');
  try {
    await file.writeFile(text);
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  } finally {
    await file.close();
  }
}

/** Renames a file with something of the user's in it that we can't read. */
export async function putAside(path: string) {
  for (let count = 1; ; count++) {
    const aside = `${path}.damaged${count > 1 ? `-${count}` : ''}`;
    if (!(await stat(aside).catch(() => undefined))) return rename(path, aside);
  }
}
