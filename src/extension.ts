import type { ExtensionContext } from 'vscode';
import { Studio } from './studio';

export async function activate(context: ExtensionContext) {
  const studio = new Studio(context);
  context.subscriptions.push(studio);
  await studio.start();
}
