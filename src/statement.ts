import * as vscode from 'vscode';
import type { StatementContext, StatementMessage, StatementState } from './messages';
import type { Problem } from './model';
import type { Store } from './store';
import { setUpWebview } from './webview';

/** One reading panel that follows whichever problem is active. */
export class StatementPanel {
  private panel?: vscode.WebviewPanel;
  private problem?: Problem;
  private html = '';
  private ready = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly storeOf: (problem: Problem) => Store,
    private readonly context: (problem: Problem) => StatementContext,
    private readonly onMessage: (message: StatementMessage, problem: Problem) => void,
  ) {}

  /** Swaps the content if the panel is open, without opening it or moving focus. */
  async follow(problem: Problem | undefined) {
    if (!this.panel) return;
    if (problem) await this.load(problem);
    else this.panel.dispose();
  }

  async show(problem: Problem) {
    if (this.panel) {
      // Read on its own, the statement fills the first column. Make room once there is code to write.
      if (problem.source && this.panel.viewColumn === vscode.ViewColumn.One) this.panel.reveal(vscode.ViewColumn.Beside, true);
      else if (!this.panel.visible) this.panel.reveal(undefined, true);
      return this.load(problem);
    }
    this.ready = false;
    const panel = (this.panel = vscode.window.createWebviewPanel(
      'codeforces.statement',
      problem.name,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableFindWidget: true, retainContextWhenHidden: true },
    ));
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'tab.svg');
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.problem = undefined;
    });
    panel.webview.onDidReceiveMessage((message: StatementMessage) => {
      if (message.type === 'ready') {
        this.ready = true;
        this.update();
      } else if (this.problem) {
        this.onMessage(message, this.problem);
      }
    });
    setUpWebview(panel.webview, this.extensionUri, 'statement');
    await this.load(problem);
  }

  private async load(problem: Problem) {
    this.problem = problem;
    const html = (await this.storeOf(problem).statement(problem.id)) ?? '';
    if (this.problem !== problem) return;
    this.html = html;
    this.update();
  }

  /** Sends the latest state. The page only rebuilds what changed. */
  update() {
    const { panel, problem, html } = this;
    if (!panel || !problem || !this.ready) return;
    panel.title = `${problem.index}. ${problem.name}`;
    const state: StatementState = { problem, html, ...this.context(problem) };
    void panel.webview.postMessage(state);
  }

  dispose() {
    this.panel?.dispose();
  }
}
