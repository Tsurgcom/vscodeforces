import { rename, rm } from 'node:fs/promises';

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
