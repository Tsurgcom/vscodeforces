import * as vscode from 'vscode';
import type { StatementContext, StatementMessage, StatementState } from './messages';
import { type Problem, problemHeading } from './model';
import type { Store } from './store';
import { setUpWebview } from './webview';

/** The type of the editor that opens `.problem` files. */
export const QUESTION_EDITOR = 'codeforces.question';
/** The type of the panel that follows the active problem. */
export const STATEMENT_PANEL = 'codeforces.statement';

interface Host {
  readonly extensionUri: vscode.Uri;
  storeOf(problem: Problem): Store;
  context(problem: Problem): StatementContext;
  onMessage(message: StatementMessage, problem: Problem, file?: string): void;
}

/** One page with a statement on it. */
class StatementView {
  problem?: Problem;
  private html = '';
  private ready = false;

  constructor(
    private readonly host: Host,
    readonly panel: vscode.WebviewPanel,
    /** The file this page was opened from, and the notes that were in it. */
    private readonly file?: { path: string; notes: string },
  ) {
    panel.webview.onDidReceiveMessage((message: StatementMessage) => {
      if (message.type === 'ready') {
        this.ready = true;
        this.update();
      } else if (this.problem) {
        if (message.type === 'notes' && file) file.notes = message.text;
        host.onMessage(message, this.problem, file?.path);
      }
    });
    panel.onDidDispose(() => (this.problem = undefined));
    setUpWebview(panel.webview, host.extensionUri, 'statement');
  }

  async load(problem: Problem) {
    this.problem = problem;
    const html = (await this.host.storeOf(problem).statement(problem.id)) ?? '';
    if (this.problem !== problem) return;
    this.html = html;
    this.update();
  }

  /** Sends the latest state. The page only rebuilds what changed. */
  update() {
    const { panel, problem, html } = this;
    if (!problem || !this.ready) return;
    panel.title = problemHeading(problem);
    // The file of a problem that has no solution here only has its own notes.
    const notes = problem.source ? (problem.notes ?? '') : this.file?.notes;
    const state: StatementState = { problem, html, notes, ...this.host.context(problem) };
    void panel.webview.postMessage(state);
  }
}

/** A panel that follows whichever problem is active, and the tabs of `.problem` files, which stay with theirs. */
export class Statements {
  private following?: StatementView;
  private readonly files = new Set<StatementView>();

  constructor(private readonly host: Host) {}

  /** Swaps the content if the panel is open, without opening it or moving focus. */
  async follow(problem: Problem | undefined) {
    if (problem) await Promise.all([this.following, ...this.filesOf(problem)].map(view => view?.load(problem)));
    else this.following?.panel.dispose();
  }

  private filesOf({ id }: Problem) {
    return [...this.files].filter(view => view.problem?.id === id);
  }

  async show(problem: Problem) {
    if (this.following) {
      const { panel } = this.following;
      // Read on its own, the statement fills the first column. Make room once there is code to write.
      if (problem.source && panel.viewColumn === vscode.ViewColumn.One) panel.reveal(vscode.ViewColumn.Beside, true);
      else if (!panel.visible) panel.reveal(undefined, true);
      return this.follow(problem);
    }
    // On screen already, beside the code.
    if (this.filesOf(problem).some(({ panel }) => panel.visible && (!problem.source || panel.viewColumn !== vscode.ViewColumn.One))) return this.follow(problem);
    const panel = vscode.window.createWebviewPanel(
      STATEMENT_PANEL,
      problemHeading(problem),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableFindWidget: true, retainContextWhenHidden: true },
    );
    await this.fill(panel, problem);
  }

  /** Takes over the panel that VS Code kept from before a restart. */
  async restore(problem: Problem, panel: vscode.WebviewPanel) {
    if (!this.following) return this.fill(panel, problem);
    // Another one was opened before this one was looked at.
    panel.dispose();
    this.following.panel.reveal(undefined, true);
    await this.follow(problem);
  }

  private async fill(panel: vscode.WebviewPanel, problem: Problem) {
    panel.iconPath = vscode.Uri.joinPath(this.host.extensionUri, 'media', 'tab.svg');
    const view = (this.following = new StatementView(this.host, panel));
    panel.onDidDispose(() => (this.following = undefined));
    await view.load(problem);
  }

  /** Fills the tab of a `.problem` file. If the problem is on show already, that will do. */
  async open(problem: Problem, panel: vscode.WebviewPanel, path: string, notes = '') {
    const { following } = this;
    if (following?.panel.visible && following.panel.viewColumn !== panel.viewColumn) {
      panel.dispose();
      return following.load(problem);
    }
    const view = new StatementView(this.host, panel, { path, notes });
    this.files.add(view);
    panel.onDidDispose(() => this.files.delete(view));
    await view.load(problem);
  }

  update() {
    this.following?.update();
    for (const view of this.files) view.update();
  }

  dispose() {
    this.following?.panel.dispose();
  }
}
