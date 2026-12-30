import * as vscode from 'vscode';
import { sane } from './values';

/** The settings of this extension. A value of the wrong type counts as not set. */
export function settings(): vscode.WorkspaceConfiguration {
  const configuration = vscode.workspace.getConfiguration('codeforces');
  const get = (name: string, standard?: unknown) => sane(configuration.get(name, standard), configuration.inspect(name)?.defaultValue ?? standard);
  return { ...configuration, get: get as vscode.WorkspaceConfiguration['get'] };
}

/** Changes a setting where it counts. One that a project has for itself would hide another in the user settings. */
export function changeSetting(name: string, value: unknown) {
  const inProject = settings().inspect(name)?.workspaceValue !== undefined;
  return settings().update(name, value, inProject ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
}
