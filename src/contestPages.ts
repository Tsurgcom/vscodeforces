import * as vscode from 'vscode';
import { CONTEST_EDITOR, type Companion, allGroups, allTabs, closePages, isContest, pinActive, sleepingTabs, titlesOutside, until } from './editors';
import type { ContestMessage, ContestState } from './messages';
import { settings } from './settings';
import { isSingle } from './statement';
import { CONTEST_TITLE, contestTitle } from './titles';
import { setUpWebview } from './webview';

const isPinWanted = () => settings().get('pinContest', true);

const OPEN_CONTESTS = 'openContests';

interface Host {
  readonly extensionUri: vscode.Uri;
  readonly memento: vscode.Memento;
  state(contestId: number): ContestState;
  /** Someone is looking at a contest. */
  load(contestId: number): void;
  onMessage(message: ContestMessage, contestId: number): void;
  hasProblems(): boolean;
  /** Whether tabs come and go through us at the moment. */
  isBusy(): boolean;
}

interface Page {
  contestId: number;
  /** Whether it is ready for its state. */
  ready: boolean;
  /** Whether it has been pinned, whatever the user made of that. */
  pinned: boolean;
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

  private sleeping() {
    return this.asleep.size ? sleepingTabs(isContest, this.pages.keys()) : [];
  }

  private remember() {
    void this.host.memento.update(OPEN_CONTESTS, [...new Set([...this.asleep, ...[...this.pages.values()].map(({ contestId }) => contestId)])]);
  }

  private find(contestId: number) {
    return [...this.pages].find(([, page]) => isSingle() || page.contestId === contestId);
  }

  /** Changes to another contest along with the question, if there is one tab for all. */
  follow(contestId: number) {
    for (const [panel, page] of isSingle() ? this.pages : []) {
      if (page.contestId === contestId) continue;
      page.contestId = contestId;
      this.remember();
      this.update();
      if (panel.visible) this.host.load(contestId);
    }
  }

  /** Whether a contest is not open, but not because the user closed it. */
  isMissing(contestId: number) {
    const { isAsleep } = this;
    if (this.asleep.has(contestId) && !isAsleep) {
      // It was closed without ever being looked at.
      this.asleep.delete(contestId);
      this.dismissed.add(contestId);
    }
    const isOpen = this.find(contestId) || (isAsleep && (isSingle() || this.asleep.has(contestId)));
    return !isOpen && !this.dismissed.has(contestId);
  }

  /** The contest that goes behind a new question, unless it is there already. */
  behind(contestId: number): Companion | undefined {
    const open = this.find(contestId);
    // It was opened on its own, or where it could not be pinned. A new one can.
    const isLoose = open !== undefined && isPinWanted() && !open[1].pinned;
    if (!isLoose && !this.isMissing(contestId)) return undefined;
    let page: Page | undefined;
    return {
      pin: isPinWanted(),
      create: column => (page = this.create(contestId, column)),
      done: pinned => {
        if (page) page.pinned = pinned;
        if (isLoose) void this.dispose([open[0]]);
      },
    };
  }

  /** Pins a page that is on top of the active group, if it goes with a problem. */
  private async pin([panel, page]: [vscode.WebviewPanel, Page]) {
    if (page.pinned || !panel.active || !isPinWanted() || !this.host.hasProblems()) return;
    page.pinned = true;
    await pinActive();
  }

  get isOpen() {
    return this.pages.size > 0 || this.isAsleep;
  }

  get isAsleep() {
    return this.sleeping().length > 0;
  }

  /** Whether the tab still has the title of another contest from before a restart. */
  isStale(contestId: number) {
    return isSingle() && this.sleeping().some(({ label }) => label !== this.titleOf(contestId));
  }

  /** Puts pages in the place of those from before a restart. */
  wake(contests = [...this.asleep]) {
    const old = this.sleeping();
    if (old.length) for (const contestId of contests) this.create(contestId, old[0].group.viewColumn);
    this.asleep.clear();
    this.remember();
    void closePages([], old);
  }

  /** Brings the page of a contest to the front, or opens one where `place` says. */
  async show(contestId: number, place: (create: (column: vscode.ViewColumn) => void) => Promise<void>) {
    this.dismissed.delete(contestId);
    if (this.isAsleep) this.wake(isSingle() ? [contestId] : undefined);
    if (!this.find(contestId)) {
      await place(column => this.create(contestId, column));
      await until(() => this.find(contestId)?.[0].visible ?? true);
    }
    this.follow(contestId);
    const open = this.find(contestId);
    if (!open) return;
    open[0].reveal();
    if (open[1].pinned) return;
    await until(() => open[0].active);
    await this.pin(open);
  }

  private create(contestId: number, viewColumn: vscode.ViewColumn) {
    // It must not depend on being looked at to know after a restart which contest it shows. With the find
    // widget as well, VS Code would move the keyboard into it whenever it gets covered.
    const options = { retainContextWhenHidden: true };
    return this.open(contestId, vscode.window.createWebviewPanel(CONTEST_EDITOR, this.titleOf(contestId), { viewColumn, preserveFocus: true }, options), false);
  }

  /** Takes over the panel that VS Code kept from before a restart. */
  restore(contestId: number, panel: vscode.WebviewPanel) {
    this.asleep.delete(contestId);
    const open = this.find(contestId);
    if (!open) return void this.open(contestId, panel);
    panel.dispose();
    open[0].reveal(undefined, true);
  }

  /** Fills a tab with a contest. One that we did not open is `pinned` or not as the user likes. */
  open(contestId: number, panel: vscode.WebviewPanel, pinned = true): Page {
    const page: Page = { contestId, ready: false, pinned };
    this.pages.set(panel, page);
    this.remember();
    panel.iconPath = vscode.Uri.joinPath(this.host.extensionUri, 'media', 'tab.svg');
    panel.onDidDispose(() => {
      this.pages.delete(panel);
      this.remember();
      if (this.closing) return;
      // Closed along with everything else, it is welcome again next time.
      const { contestId } = page;
      setTimeout(() => this.host.hasProblems() && this.dismissed.add(contestId), 100);
    });
    panel.onDidChangeViewState(() => {
      if (panel.visible && page.ready) this.host.load(page.contestId);
      if (!this.host.isBusy()) void this.pin([panel, page]);
    });
    panel.webview.onDidReceiveMessage((message: ContestMessage) => {
      if (message.type !== 'ready') return this.host.onMessage(message, page.contestId);
      page.ready = true;
      this.update();
      if (panel.visible) this.host.load(page.contestId);
    });
    setUpWebview(panel.webview, this.host.extensionUri, 'contest');
    return page;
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
    await this.dispose([...this.pages.keys()], this.sleeping());
    this.asleep.clear();
    this.remember();
  }

  private async dispose(panels: vscode.WebviewPanel[], asleep: vscode.Tab[] = []) {
    this.closing = true;
    const closed = closePages(panels, asleep);
    this.closing = false;
    await closed;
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
  async gather(column: number): Promise<boolean> {
    if (!this.renew(titlesOutside(column, isContest), column)) return false;
    const isNew = ([panel, page]: [vscode.WebviewPanel, Page]) => panel.active && !page.pinned;
    await until(() => [...this.pages].some(isNew), 300);
    const open = [...this.pages].find(isNew);
    if (open) await this.pin(open);
    return true;
  }

  /** Replaces pages by new ones in a certain group. */
  private renew(titles: string[], viewColumn: vscode.ViewColumn): boolean {
    const old = [...this.pages].filter(([panel]) => titles.includes(panel.title));
    for (const [, { contestId }] of old) this.create(contestId, viewColumn);
    void this.dispose(old.map(([panel]) => panel));
    return old.length > 0;
  }
}
