import type { ExtensionContext } from 'vscode';
import { Studio } from './studio';

let studio: Studio | undefined;

export async function activate(context: ExtensionContext) {
  studio = new Studio(context);
  context.subscriptions.push(studio);
  await studio.start();
}

/** VS Code waits for this before it closes. */
export const deactivate = () => studio?.finish();
