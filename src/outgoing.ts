import { basename, extname } from 'node:path';
import * as vscode from 'vscode';
import { checkSize, compileAlone, merge } from './bundle';
import type { Merged } from './includes';
import type { Language } from './languages';
import { loadedFile, mayNeedOthers } from './others';

const SCHEME = 'codeforces-submit';

/** Shows the code that goes to Codeforces, and makes sure that it can stand on its own. */
export class Outgoing implements vscode.Disposable {
  private readonly shown = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  private readonly provider = vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
    onDidChange: this.changed.event,
    provideTextDocumentContent: uri => this.shown.get(uri.path) ?? '',
  });

  constructor(private readonly open: (document: vscode.TextDocument, options: { preview: boolean }) => Promise<unknown>) {}

  dispose() {
    this.provider.dispose();
    this.changed.dispose();
  }

  async show(file: string, code: string) {
    const extension = extname(file);
    const uri = vscode.Uri.from({ scheme: SCHEME, path: `/${basename(file, extension)} (to submit)${extension}` });
    this.shown.set(uri.path, code);
    this.changed.fire(uri);
    await this.open(await vscode.workspace.openTextDocument(uri), { preview: true });
  }

  async showMerged(file: string, language: Language) {
    const { source, code } = await merge(file, language);
    if (code !== source) await this.show(file, code);
    else void vscode.window.showInformationMessage(`${basename(file)} is submitted as it is.`);
  }

  /** Whether to go ahead. Asks if the code will not work without files that stay behind. */
  async check(file: string, language: Language, { source, code }: Merged, checking: () => void): Promise<boolean> {
    const trouble = await this.trouble(file, language, { source, code }, checking);
    return !trouble || this.ask(trouble.text, trouble.output, trouble.output !== undefined && code !== source ? () => this.show(file, code) : undefined);
  }

  /** Why the code will not work without files that stay behind, if so. */
  async trouble(file: string, language: Language, { source, code }: Merged, checking = () => {}): Promise<{ text: string; output?: string } | undefined> {
    checkSize(code);
    const name = basename(file);
    const loaded = loadedFile(file, code);
    if (loaded) return { text: `${name} loads ${loaded}, which is not submitted with it.` };
    const merged = code !== source;
    if (!merged && !(await mayNeedOthers(file, source))) return undefined;
    checking();
    const output = await compileAlone(file, language, code);
    if (output === undefined) return undefined;
    return { text: merged ? `${name} doesn't compile with your files merged into it.` : `${name} doesn't compile without your other files.`, output };
  }

  private async ask(text: string, problem = '', show?: () => Promise<void>): Promise<boolean> {
    const submit = 'Submit Anyway';
    const look = 'Show Code';
    const lines = problem.split('\n');
    const detail = lines.slice(0, 8).join('\n') + (lines.length > 8 ? '\n…' : '');
    const choice = await vscode.window.showWarningMessage(text, { modal: true, detail }, submit, ...(show ? [look] : []));
    if (choice === look) await show?.();
    return choice === submit;
  }
}
