import * as vscode from 'vscode';
import type { ContestMessage, ContestState } from './messages';
import { setUpWebview } from './webview';

/** The type of the editor that opens `.contest` files, and of the same page without a file. */
export const CONTEST_EDITOR = 'codeforces.contest';

interface Host {
  readonly extensionUri: vscode.Uri;
  state(contestId: number): ContestState;
  onMessage(message: ContestMessage, contestId: number): void;
}

/** Tabs that show all problems of a contest and what the user has done of them. */
export class ContestPages {
  /** The pages that are open, and whether each is ready for its state. */
  private readonly pages = new Map<vscode.WebviewPanel, { contestId: number; ready: boolean }>();

  constructor(private readonly host: Host) {}

  /** Brings the page of a contest to the front, or opens one. */
  show(contestId: number) {
    const open = [...this.pages].find(([, page]) => page.contestId === contestId);
    if (open) return open[0].reveal();
    const column = vscode.window.tabGroups.activeTabGroup.viewColumn;
    this.open(contestId, vscode.window.createWebviewPanel(CONTEST_EDITOR, `Contest ${contestId}`, column, { enableFindWidget: true }));
  }

  /** Fills a tab with a contest. */
  open(contestId: number, panel: vscode.WebviewPanel) {
    const page = { contestId, ready: false };
    this.pages.set(panel, page);
    panel.iconPath = vscode.Uri.joinPath(this.host.extensionUri, 'media', 'tab.svg');
    panel.onDidDispose(() => this.pages.delete(panel));
    panel.webview.onDidReceiveMessage((message: ContestMessage) => {
      if (message.type !== 'ready') return this.host.onMessage(message, contestId);
      page.ready = true;
      this.update();
    });
    setUpWebview(panel.webview, this.host.extensionUri, 'contest');
  }

  update() {
    for (const [panel, { contestId, ready }] of this.pages) {
      if (!ready) continue;
      const state = this.host.state(contestId);
      panel.title = state.name;
      void panel.webview.postMessage(state);
    }
  }
}
