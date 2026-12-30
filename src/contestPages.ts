import * as vscode from 'vscode';
import { CONTEST_EDITOR, allGroups, allTabs, isContest, isPage, titlesOutside, until } from './editors';
import type { ContestMessage, ContestState } from './messages';
import { settings } from './settings';
import { isSingle } from './statement';
import { CONTEST_TITLE, contestTitle } from './titles';
import { setUpWebview } from './webview';

const OPEN_CONTESTS = 'openContests';

interface Host {
  readonly extensionUri: vscode.Uri;
  readonly memento: vscode.Memento;
  state(contestId: number): ContestState;
  /** Someone is looking at a contest. */
  load(contestId: number): void;
  onMessage(message: ContestMessage, contestId: number): void;
  hasSolutions(): boolean;
}

interface Page {
  contestId: number;
  /** Whether it is ready for its state. */
  ready: boolean;
}

/** Tabs that show all problems of a contest and what the user has done of them. There is only one if there is one for the question. */
export class ContestPages {
  private readonly pages = new Map<vscode.WebviewPanel, Page>();
  /** Contests of tabs from before a restart. VS Code only hands them over when someone looks at them. */
  private readonly asleep: Set<number>;
  /** Contests that the user closed, which only the user opens again. */
  private readonly dismissed = new Set<number>();
  /** Set while we close pages ourselves. */
  private closing = false;

  constructor(private readonly host: Host) {
    this.asleep = new Set(allTabs().some(isContest) ? host.memento.get<number[]>(OPEN_CONTESTS, []) : []);
  }

  private titleOf(contestId: number) {
    return contestTitle(settings().get('contestTitle', CONTEST_TITLE), contestId, this.host.state(contestId).name);
  }

  /** The tabs that no page here belongs to yet. */
  private sleeping() {
    if (!this.asleep.size) return [];
    const tabs = allTabs().filter(tab => isContest(tab) && isPage(tab));
    for (const panel of this.pages.keys()) {
      const index = tabs.findIndex(({ label }) => label === panel.title);
      if (index >= 0) tabs.splice(index, 1);
    }
    return tabs;
  }

  private remember() {
    void this.host.memento.update(OPEN_CONTESTS, [...new Set([...this.asleep, ...[...this.pages.values()].map(({ contestId }) => contestId)])]);
  }

  private find(contestId: number) {
    return [...this.pages].find(([, page]) => isSingle() || page.contestId === contestId);
  }

  private retarget([panel, page]: [vscode.WebviewPanel, Page], contestId: number) {
    if (page.contestId === contestId) return;
    page.contestId = contestId;
    this.remember();
    this.update();
    if (panel.visible) this.host.load(contestId);
  }

  /** Changes to another contest along with the question, if there is one tab for all. */
  follow(contestId: number) {
    const open = isSingle() && this.find(contestId);
    if (open) this.retarget(open, contestId);
  }

  /** Opens a contest that belongs to a question, unless the user closed it. Returns whether it covers the question now. */
  accompany(contestId: number, viewColumn: vscode.ViewColumn): boolean {
    const old = this.sleeping();
    if (this.asleep.has(contestId)) {
      if (old.length) return false;
      // It was closed without ever being looked at.
      this.asleep.delete(contestId);
      this.dismissed.add(contestId);
    }
    if (this.dismissed.has(contestId)) return false;
    const open = this.find(contestId);
    if (open) {
      this.retarget(open, contestId);
      return false;
    }
    this.create(contestId, viewColumn);
    if (isSingle()) this.drop(old);
    return true;
  }

  get isOpen() {
    return this.pages.size > 0 || this.isAsleep;
  }

  get isAsleep() {
    return this.sleeping().length > 0;
  }

  /** Whether the tab still shows another contest from before a restart. */
  isStale(contestId: number) {
    return isSingle() && !this.asleep.has(contestId) && this.sleeping().length > 0;
  }

  /** Puts pages in the place of those from before a restart. */
  wake(contests = [...this.asleep]): boolean {
    const old = this.sleeping();
    if (old.length) for (const contestId of contests) this.create(contestId, old[0].group.viewColumn);
    this.drop(old);
    return old.length > 0;
  }

  private drop(tabs: vscode.Tab[]) {
    this.asleep.clear();
    this.remember();
    if (tabs.length) void vscode.window.tabGroups.close(tabs, true);
  }

  /** Brings the page of a contest to the front, or opens one where `place` says. */
  async show(contestId: number, place: (create: (column: vscode.ViewColumn) => void) => Promise<void>) {
    this.dismissed.delete(contestId);
    if (this.isAsleep) this.wake(isSingle() ? [contestId] : undefined);
    if (!this.find(contestId)) {
      await place(column => this.create(contestId, column));
      await until(() => this.find(contestId)?.[0].visible ?? true);
    }
    const open = this.find(contestId);
    if (!open) return;
    this.retarget(open, contestId);
    open[0].reveal();
  }

  private create(contestId: number, viewColumn: vscode.ViewColumn) {
    // It must not depend on being looked at to know after a restart which contest it shows. With the find
    // widget as well, VS Code would move the keyboard into it whenever it gets covered.
    const options = { retainContextWhenHidden: true };
    this.open(contestId, vscode.window.createWebviewPanel(CONTEST_EDITOR, this.titleOf(contestId), { viewColumn, preserveFocus: true }, options));
  }

  /** Takes over the panel that VS Code kept from before a restart. */
  restore(contestId: number, panel: vscode.WebviewPanel) {
    this.asleep.delete(contestId);
    const open = this.find(contestId);
    if (!open) return this.open(contestId, panel);
    panel.dispose();
    open[0].reveal(undefined, true);
  }

  /** Fills a tab with a contest. */
  open(contestId: number, panel: vscode.WebviewPanel) {
    const page = { contestId, ready: false };
    this.pages.set(panel, page);
    this.remember();
    panel.iconPath = vscode.Uri.joinPath(this.host.extensionUri, 'media', 'tab.svg');
    panel.onDidDispose(() => {
      this.pages.delete(panel);
      this.remember();
      if (this.closing) return;
      // Closed along with everything else, it is welcome again next time.
      const { contestId } = page;
      setTimeout(() => this.host.hasSolutions() && this.dismissed.add(contestId), 100);
    });
    panel.onDidChangeViewState(() => panel.visible && page.ready && this.host.load(page.contestId));
    panel.webview.onDidReceiveMessage((message: ContestMessage) => {
      if (message.type !== 'ready') return this.host.onMessage(message, page.contestId);
      page.ready = true;
      this.update();
      if (panel.visible) this.host.load(page.contestId);
    });
    setUpWebview(panel.webview, this.host.extensionUri, 'contest');
  }

  update() {
    for (const [panel, { contestId, ready }] of this.pages) {
      const title = this.titleOf(contestId);
      if (panel.title !== title) panel.title = title;
      if (ready) void panel.webview.postMessage(this.host.state(contestId));
    }
  }

  /** Closes all contests. */
  async close() {
    const old = this.sleeping();
    const count = allTabs().length - this.pages.size;
    this.dispose([...this.pages.keys()]);
    await until(() => allTabs().length <= count);
    this.asleep.clear();
    this.remember();
    if (old.length) await vscode.window.tabGroups.close(old, true);
  }

  private dispose(panels: vscode.WebviewPanel[]) {
    this.closing = true;
    for (const panel of panels) panel.dispose();
    this.closing = false;
  }

  /** Takes the pins off. Only the active tab can lose its pin, so new tabs take over instead. */
  unpin() {
    this.wake();
    for (const { tabs, viewColumn } of allGroups()) {
      const contests = tabs.filter(isContest);
      if (contests.some(({ isPinned }) => isPinned)) this.renew(contests.map(({ label }) => label), viewColumn);
    }
  }

  /** Moves the contests to the group of the questions. Returns whether any were elsewhere. */
  gather(column: number): boolean {
    return this.renew(titlesOutside(column, isContest), column);
  }

  /** Replaces pages by new ones in a certain group. */
  private renew(titles: string[], viewColumn: vscode.ViewColumn): boolean {
    const old = [...this.pages].filter(([panel]) => titles.includes(panel.title));
    for (const [, { contestId }] of old) this.create(contestId, viewColumn);
    this.dispose(old.map(([panel]) => panel));
    return old.length > 0;
  }
}
