import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import { inspectFolder, shorten } from './paths';

/**
 * Asks where solutions go. A folder that holds other work is never offered,
 * and choosing one by hand needs a second yes.
 */
export async function chooseFolder(): Promise<string | undefined> {
  type Pick = vscode.QuickPickItem & { path?: string };
  const open = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath) ?? [];
  const picks: Pick[] = [];
  const offer = async (path: string) => {
    if (picks.some(pick => pick.path === path)) return;
    const kind = await inspectFolder(path);
    if (kind === 'other') return;
    const description = { codeforces: 'has your solutions', empty: 'empty', missing: 'new folder' }[kind];
    picks.push({ label: shorten(path), description, path });
  };
  for (const path of open) await offer(path);
  await offer(join(homedir(), 'codeforces'));
  picks.push({ label: 'Choose another folder…' });

  const pick = await vscode.window.showQuickPick(picks, {
    title: 'Where should your Codeforces solutions go?',
    placeHolder: 'Used in every window, so solutions never end up in another project',
  });
  if (!pick) return undefined;
  if (pick.path) return pick.path;

  for (;;) {
    const [chosen] = (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: 'Use Folder' })) ?? [];
    if (!chosen) return undefined;
    const { fsPath } = chosen;
    if ((await inspectFolder(fsPath)) !== 'other') return fsPath;
    const inside = join(fsPath, 'codeforces');
    // Only offered if it is not in use for something else as well.
    const useInside = (await inspectFolder(inside)) === 'other' ? [] : [`Use ${basename(fsPath)}/codeforces`];
    const anyway = 'Use Anyway';
    const answer = await vscode.window.showWarningMessage(
      `${shorten(fsPath)} already has other files in it.`,
      { modal: true, detail: 'Solutions would be mixed in with them.' },
      ...useInside,
      anyway,
    );
    if (answer === anyway) return fsPath;
    if (answer) return inside;
  }
}
