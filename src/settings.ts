import * as vscode from 'vscode';
import { sane } from './values';

/** The settings of this extension. A value of the wrong type counts as not set. */
export function settings(): vscode.WorkspaceConfiguration {
  const configuration = vscode.workspace.getConfiguration('codeforces');
  const get = (name: string, standard?: unknown) => sane(configuration.get(name, standard), configuration.inspect(name)?.defaultValue ?? standard);
  return { ...configuration, get: get as vscode.WorkspaceConfiguration['get'] };
}
