import * as vscode from 'vscode';
import { type EditorLayout, type Group, type Side, codeColumn, columnAfter, dragged, nextMove, opposite, places, questionColumn, sideOf } from './layout';
import { settings } from './settings';

/** The types of our tabs: the question and the contest, each as a page of its own and as the editor of a file. */
export const STATEMENT_PANEL = 'codeforces.statement';
export const QUESTION_EDITOR = 'codeforces.question';
export const CONTEST_EDITOR = 'codeforces.contest';

const OPEN_FILES = 'openFiles';
const COLUMNS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'];

const run = <T = unknown>(command: string, ...args: unknown[]) => vscode.commands.executeCommand<T>(command, ...args);
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** VS Code tells what it did a moment after it was asked to. */
export async function until(done: () => boolean, ms = 1_000) {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await pause(5);
}

const viewType = ({ input }: vscode.Tab) =>
  input instanceof vscode.TabInputWebview ? input.viewType.replace(/^mainThreadWebview-/, '') : input instanceof vscode.TabInputCustom ? input.viewType : undefined;
export const isQuestion = (tab: vscode.Tab) => [STATEMENT_PANEL, QUESTION_EDITOR].includes(viewType(tab) ?? '');
export const isContest = (tab: vscode.Tab) => viewType(tab) === CONTEST_EDITOR;
/** One of our own pages, and not the editor of a file. */
export const isPage = ({ input }: vscode.Tab) => input instanceof vscode.TabInputWebview;
const fileOf = ({ input }: vscode.Tab) => (input instanceof vscode.TabInputText && input.uri.scheme === 'file' ? input.uri.fsPath : undefined);
/** Whether a file is open as a tab of its own, and not only as one half of a comparison. */
export const isFileOpen = (uri: vscode.Uri) => allTabs().some(({ input }) => input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString());
const activeFile = () => vscode.window.activeTextEditor?.document.uri.fsPath;

/** All groups by column, which is not the order VS Code has them in. */
export const allGroups = () => [...vscode.window.tabGroups.all].sort((a, b) => a.viewColumn - b.viewColumn);
export const allTabs = () => allGroups().flatMap(({ tabs }) => tabs);
/** Titles of our pages outside of a group. The `viewColumn` of a page is of no use here: it stays the same when groups before it go. */
export const titlesOutside = (column: number, isOurs: (tab: vscode.Tab) => boolean) =>
  allGroups().flatMap(({ tabs, viewColumn }) => (viewColumn === column ? [] : tabs.filter(tab => isOurs(tab) && isPage(tab)).map(({ label }) => label)));

export const questionSide = (): Side => (settings().get('questionSide') === 'right' ? 'right' : 'left');

interface Host {
  isSolution(file: string): boolean;
  /** Another text editor is active, or a file was opened. */
  onEditor(): void;
  /** The user dragged a question to the other side of the code. */
  onDragged(side: Side): void;
  /** The last question or solution was closed. */
  onProblemsClosed(): void;
}

/** Keeps the questions on their side of the code. */
export class Editors implements vscode.Disposable {
  /** Set while tabs come and go through us, which says nothing about what the user wants. */
  busy = false;
  private queue: Promise<unknown> = Promise.resolve();
  /** How things were when the user could last have changed them. */
  private before: Group[] = [];
  private looking?: NodeJS.Timeout;
  private emptied?: NodeJS.Timeout;
  /** Files that are open, and those of them that were just opened. */
  private open: Set<string>;
  private readonly opened = new Set<string>();
  /** The preview that VS Code closed last, and whether that was to show one of our files in its place. */
  private preview?: { uri: vscode.Uri; at: number; replaced: boolean };
  private readonly disposables: vscode.Disposable[];

  constructor(
    private readonly memento: vscode.Memento,
    private readonly host: Host,
  ) {
    const now = this.files();
    // A file that VS Code was started with is open by now, but was not when it was closed.
    this.open = new Set(memento.get<string[]>(OPEN_FILES, now));
    for (const file of now) if (!this.open.has(file)) this.opened.add(file);
    this.remember(now);
    this.disposables = [
      vscode.window.tabGroups.onDidChangeTabs(event => this.onTabs(event)),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.look()),
    ];
    void this.groups().then(groups => (this.before = groups));
  }

  dispose() {
    clearTimeout(this.looking);
    clearTimeout(this.emptied);
    for (const disposable of this.disposables) disposable.dispose();
  }

  private files() {
    return allTabs().flatMap(tab => fileOf(tab) ?? []);
  }

  private remember(files: string[]) {
    this.open = new Set(files);
    void this.memento.update(OPEN_FILES, files);
  }

  private onTabs({ opened, closed }: vscode.TabChangeEvent) {
    const news = opened.flatMap(tab => fileOf(tab) ?? []).filter(file => !this.open.has(file));
    for (const file of news) this.opened.add(file);
    for (const { isPreview, input } of closed) if (isPreview && input instanceof vscode.TabInputText) this.preview = { uri: input.uri, at: Date.now(), replaced: false };
    if (this.preview && opened.some(({ input }) => input instanceof vscode.TabInputCustom)) this.preview.replaced = Date.now() - this.preview.at < 100;
    if (opened.length || closed.length) this.remember(this.files());
    if (closed.some(tab => this.isProblem(tab)) && !this.hasProblems()) this.onEmptied();
    // The last group stays when it is empty. If it was locked for our sake, code would open beside it.
    if (closed.some(isPage) && !allTabs().length) void this.arrange(async () => allTabs().length || run('workbench.action.unlockEditorGroup'));
    this.look();
    if (!this.busy && news.includes(activeFile() ?? '')) this.host.onEditor();
  }

  /** Whether a file has been opened since this was last asked about it. */
  isNew(file: string) {
    return this.opened.delete(file) && this.open.has(file);
  }

  private isProblem(tab: vscode.Tab) {
    const file = fileOf(tab);
    return isQuestion(tab) || (file !== undefined && this.host.isSolution(file));
  }

  /** Whether any question or solution is open, not counting one file. */
  hasProblems(except?: vscode.Uri) {
    const isOther = ({ input }: vscode.Tab) => !(input instanceof vscode.TabInputCustom) || input.uri.toString() !== except?.toString();
    return allTabs().some(tab => this.isProblem(tab) && isOther(tab));
  }

  hasSolutions() {
    return allTabs().some(tab => !isQuestion(tab) && this.isProblem(tab));
  }

  /** The next problem may be on its way already. */
  private onEmptied() {
    clearTimeout(this.emptied);
    this.emptied = setTimeout(() => void this.arrange(async () => this.hasProblems() || this.host.onProblemsClosed()), 400);
  }

  /** Notices when the user drags a question to the other side. */
  private look() {
    clearTimeout(this.looking);
    this.looking = setTimeout(async () => {
      const groups = await this.groups();
      if (this.busy) return;
      const { side, halfway } = dragged(this.before, groups);
      if (!halfway) this.before = groups;
      if (side && side !== questionSide()) this.host.onDragged(side);
    }, 150);
  }

  private async layout() {
    const all = places(await run<EditorLayout>('vscode.getEditorLayout'));
    return all.length === vscode.window.tabGroups.all.length ? all : [];
  }

  private async groups(): Promise<Group[]> {
    const all = await this.layout();
    return allGroups().map(({ tabs, isActive }, i) => {
      const files = tabs.flatMap(tab => fileOf(tab) ?? []);
      return {
        active: isActive,
        questions: tabs.filter(isQuestion).map(({ label }) => label),
        contests: tabs.filter(isContest).length,
        files,
        solutions: files.filter(file => this.host.isSolution(file)),
        tabs: tabs.length,
        place: all[i],
      };
    });
  }

  /** Opens and moves tabs, one job after the other. Jobs must not wait for each other or for Codeforces. */
  arrange<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const file = activeFile();
      this.busy = true;
      try {
        return await work();
      } finally {
        this.before = await this.groups();
        this.busy = false;
        const now = activeFile();
        if (now && (now !== file || this.opened.has(now))) this.host.onEditor();
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }

  /** Opens a document where the code is, and never over a question. */
  showCode(document: vscode.TextDocument, options: Omit<vscode.TextDocumentShowOptions, 'viewColumn'>): Promise<vscode.TextEditor> {
    return this.arrange(async () => {
      const groups = await this.groups();
      const column = codeColumn(groups, document.uri.fsPath);
      const editor = await vscode.window.showTextDocument(document, { ...options, viewColumn: column ?? groups.length + 1 });
      const question = questionColumn(groups);
      if (!column && question) await this.moveBeside(groups.length + 1, question, opposite(questionSide()), true);
      return editor;
    });
  }

  /** Brings up the solution of a problem if it is open somewhere. */
  async reveal(belongs: (file: string) => boolean) {
    for (const { tabs, viewColumn } of allGroups()) {
      const tab = tabs.find(tab => belongs(fileOf(tab) ?? ''));
      if (!tab) continue;
      if (!tab.isActive) await vscode.window.showTextDocument((tab.input as vscode.TabInputText).uri, { viewColumn, preserveFocus: true });
      return;
    }
  }

  // What follows is for use inside `arrange`.

  /** Moves a group to a side of another one, and returns its new column. It is the active group from then on. */
  private async moveBeside(moving: number, other: number, side: Side, isNew = false): Promise<number> {
    // Every step gets it past one group.
    for (let steps = 2 * vscode.window.tabGroups.all.length; steps > 0; steps--) {
      const step = nextMove(await this.layout(), moving, other, side, isNew);
      await this.activate(moving);
      if (!step || vscode.window.tabGroups.activeTabGroup.viewColumn !== moving) break;
      await run(`workbench.action.moveActiveEditorGroup${step === 'left' ? 'Left' : 'Right'}`);
      const now = vscode.window.tabGroups.activeTabGroup.viewColumn;
      other = columnAfter(other, moving, now);
      moving = now;
    }
    return moving;
  }

  /**
   * Makes a group the active one. The keyboard stays where it is, because the user may be typing or
   * looking through files, as long as the group shows something that can be opened by its address.
   */
  private async activate(column: number) {
    const group = allGroups()[column - 1];
    if (!group || group.isActive) return;
    const input = group.activeTab?.input;
    const options = { viewColumn: column, preserveFocus: true };
    if (input instanceof vscode.TabInputText) await run('vscode.open', input.uri, options);
    else if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook) {
      await run('vscode.openWith', input.uri, input instanceof vscode.TabInputCustom ? input.viewType : input.notebookType, options);
    } else if (COLUMNS[column - 1]) await run(`workbench.action.focus${COLUMNS[column - 1]}EditorGroup`);
  }

  /** Returns the keyboard after a question had it for being covered: to the list of files if one of them is only previewed, or else to the code. */
  async refocus(isUncovered: () => boolean) {
    const group = allGroups().find(({ activeTab }) => activeTab && !isQuestion(activeTab) && this.isProblem(activeTab));
    const column = (group ?? vscode.window.tabGroups.activeTabGroup).viewColumn;
    await pause(20);
    await until(isUncovered);
    // VS Code only looks now and then whether a page has the keyboard, and then makes its group the active one.
    for (const wait of [0, 60, 60, 180]) {
      await until(() => vscode.window.tabGroups.activeTabGroup.viewColumn !== column, wait);
      await this.activate(column);
      const { activeTab } = vscode.window.tabGroups.activeTabGroup;
      await run(activeTab?.isPreview ? 'workbench.files.action.focusFilesExplorer' : 'workbench.action.focusActiveEditorGroup');
    }
  }

  /** Gets the active solution to its side of the question. VS Code opens it with or to the right of a question that is on its own. */
  async separate() {
    const { tabs, activeTab, viewColumn } = vscode.window.tabGroups.activeTabGroup;
    if (!activeTab || !this.host.isSolution(fileOf(activeTab) ?? '')) return;
    if (!tabs.some(isQuestion)) {
      const question = questionColumn(await this.groups());
      if (question && tabs.length === 1) await this.moveBeside(viewColumn, question, opposite(questionSide()));
      return;
    }
    await run('moveActiveEditor', { to: opposite(questionSide()), by: 'group' });
    await until(() => !vscode.window.tabGroups.activeTabGroup.tabs.some(isQuestion));
  }

  /**
   * Opens a question with `create`, on its side of the code. Only the active tab can be pinned and only the
   * active group can be moved, so that group is made active first by opening a file in it that is open anyway.
   * Returns whether there was a chance to pin it.
   */
  async addQuestion(create: (column: vscode.ViewColumn) => void, pin: boolean): Promise<boolean> {
    const groups = await this.groups();
    const stay = groups.findIndex(({ active }) => active) + 1;
    const code = codeColumn(groups);
    const isEmpty = code !== undefined && !groups[code - 1].tabs;
    const column = questionColumn(groups) ?? (isEmpty ? code : undefined);
    let count = 0;
    const add = (column: vscode.ViewColumn) => {
      count = allTabs().length;
      create(column);
    };
    const isShown = () => {
      const { activeTab } = vscode.window.tabGroups.activeTabGroup;
      return allTabs().length > count && activeTab !== undefined && (pin ? isQuestion(activeTab) : isPage(activeTab));
    };
    const settle = async () => {
      await until(isShown);
      if (!isShown()) return false;
      if (pin) await run('workbench.action.pinEditor');
      if (column === undefined || isEmpty) await this.lock();
      return true;
    };
    if (column === stay) {
      add(column);
      return settle();
    }
    if (column && !pin) {
      add(column);
      return true;
    }
    const files = [...(code ? allGroups()[code - 1].tabs : []), ...allTabs()].map(({ input }) => input);
    const input = files.find(input => input instanceof vscode.TabInputText && input.uri.scheme === 'file') as vscode.TabInputText | undefined;
    if (!input) {
      add(column ?? groups.length + 1);
      await until(() => allTabs().length > count);
      if (column || !code) return false;
      // The new group can't be moved, but the one with the code can.
      await this.moveBeside(code, groups.length + 1, opposite(questionSide()));
      return false;
    }
    await run('vscode.open', input.uri, { viewColumn: column ?? groups.length + 1, preserveFocus: true });
    const viewColumn = column ?? (await this.moveBeside(groups.length + 1, code!, questionSide(), true));
    add(viewColumn);
    const settled = await settle();
    const extra = allGroups()[viewColumn - 1]?.tabs.filter(tab => fileOf(tab) === input.uri.fsPath) ?? [];
    if (this.files().filter(file => file === input.uri.fsPath).length > extra.length) await vscode.window.tabGroups.close(extra, true);
    await this.activate(column ? stay : columnAfter(stay, groups.length + 1, viewColumn));
    return settled;
  }

  /** Opens a contest with `create`: with the questions, or beside the code. With neither of them open, right here. */
  async addContest(create: (column: vscode.ViewColumn) => void) {
    if (this.hasProblems()) await this.addQuestion(create, false);
    else create(vscode.window.tabGroups.activeTabGroup.viewColumn);
  }

  /** Keeps other files out of the group, unless the user has turned that off. */
  private async lock() {
    const locks = vscode.workspace.getConfiguration('workbench.editor').get<Record<string, boolean>>('autoLockGroups');
    if (locks?.[`mainThreadWebview-${STATEMENT_PANEL}`] !== false) await run('workbench.action.lockEditorGroup');
  }

  /** The group of the questions. */
  async questions() {
    return questionColumn(await this.groups());
  }

  /** Moves the questions to the side they belong on. Returns the column that all of them go to. */
  async changeSide(): Promise<number | undefined> {
    const groups = await this.groups();
    const code = codeColumn(groups);
    const isDone = ({ questions, place }: Group) => questions.length > 0 && code !== undefined && sideOf(place, groups[code - 1].place) === questionSide();
    const done = groups.findIndex(isDone) + 1;
    const question = questionColumn(groups);
    if (done || !question || !code || question === code) return done || undefined;
    const stay = groups.findIndex(({ active }) => active) + 1;
    // The code can be made active without a trace, and the question only if it is that already.
    const [moving, other, side] = stay === question ? [question, code, questionSide()] : [code, question, opposite(questionSide())];
    const now = await this.moveBeside(moving, other, side);
    if (stay !== moving) await this.activate(columnAfter(stay, moving, now));
    return columnAfter(question, moving, now);
  }

  /** Closes the tab that VS Code opened for a file, and brings back the preview that had to go for it. */
  async withdraw(uri: vscode.Uri, panel: vscode.WebviewPanel) {
    const isIt = ({ input }: vscode.Tab) => input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString();
    const viewColumn = allGroups().find(({ activeTab }) => activeTab && isIt(activeTab))?.viewColumn;
    const { preview } = this;
    if (viewColumn && preview?.replaced) {
      preview.replaced = false;
      // First, because the group may close with its last tab.
      await vscode.window.showTextDocument(preview.uri, { viewColumn, preserveFocus: true, preview: true });
      await until(() => this.open.has(preview.uri.fsPath));
      // It was open all along, as far as the user can tell.
      this.opened.delete(preview.uri.fsPath);
    }
    panel.dispose();
    await until(() => !allTabs().some(isIt));
  }
}
